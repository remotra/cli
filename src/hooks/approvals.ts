// The guard of the person's approval: before the agent writes a change that marks an item of the design system's inventory
// as `verified`, a surface of its `ds.config.json` as `approved`, or takes a document of the Docs to or from `approved`,
// the person confirms. It only ever asks. It compares the file as it is with the file as the call would leave it, in
// memory: the text of the change is never stored nor shown. A shell command that writes the file is out of its reach.
import { readFileSync } from "node:fs";

/** One step of a change: the whole new text, or a passage that takes the place of another. */
export type EditStep =
  | { readonly whole: string }
  | { readonly from: string; readonly to: string; readonly all?: boolean };

/** What a call would do to a file; `steps` is `null` when the call does not say it in a form known here. */
export interface FileEdit {
  readonly path: string;
  readonly steps: readonly EditStep[] | null;
}

const lines = (text: string): string => text.replace(/\r\n?/g, "\n");

/** The passages of a patch body (unified, or Codex's own): each hunk's lines before and after the change. */
export function patchSteps(body: string): EditStep[] {
  const steps: { from: string[]; to: string[] }[] = [];
  let hunk: { from: string[]; to: string[] } | null = null;
  for (const line of lines(body).split("\n")) {
    if (line.startsWith("@@")) steps.push((hunk = { from: [], to: [] }));
    else if (hunk === null || line.startsWith("\\")) continue;
    else if (line.startsWith("-")) hunk.from.push(line.slice(1));
    else if (line.startsWith("+")) hunk.to.push(line.slice(1));
    // the last, empty piece of the split is no line of the patch
    else if (line.startsWith(" ")) [hunk.from, hunk.to].forEach((side) => side.push(line.slice(1)));
  }
  return steps.map(({ from, to }) => ({ from: from.join("\n"), to: to.join("\n") }));
}

/** The file after the change, or `null` when a passage to replace is not in it. */
function after(before: string, steps: readonly EditStep[]): string | null {
  let text = before;
  for (const step of steps) {
    if ("whole" in step) text = lines(step.whole);
    else {
      const from = lines(step.from);
      const to = lines(step.to);
      if (from === "") {
        if (text !== "") return null;
        text = to;
      } else if (!text.includes(from)) return null;
      else if (step.all) text = text.replaceAll(from, () => to);
      else text = text.replace(from, () => to);
    }
  }
  return text;
}

/** What the file says is approved, by a key of its own; a file it cannot read throws. */
type Approved = (text: string) => ReadonlySet<string>;

const STATUS_WORDS = new Set(["planned", "in-progress", "built", "awaiting-visual-check", "verified", "deprecated", "removed"]); // prettier-ignore
/** The `verified` rows of the inventory's tables: the state is the cell that is one of its words. */
const inventory: Approved = (text) => {
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.trimStart().startsWith("|")) continue;
    const cells = line.split("|").slice(1).map((cell) => cell.trim().replace(/^`(.*)`$/, "$1")); // prettier-ignore
    // the first two cells name the item (a component and its group, a kit and its screen); the state is after the name
    if (cells.slice(1).find((cell) => STATUS_WORDS.has(cell)) === "verified")
      out.add(cells.slice(0, 2).join("\u0000"));
  }
  return out;
};

const surfaces: Approved = (text) => {
  const config = JSON.parse(text.trim() === "" ? "{}" : text) as { surfaces?: unknown };
  const list = Array.isArray(config.surfaces) ? (config.surfaces as { id?: unknown; status?: unknown }[]) : []; // prettier-ignore
  return new Set(list.filter((s) => s.status === "approved").map((s) => String(s.id)));
};

/** The `status` of the document's frontmatter, and only there. */
const document: Approved = (text) => {
  const head = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1] ?? "";
  const status = /^status:[ \t]*(["']?)([\w-]+)\1[ \t]*(?:#.*)?$/m.exec(head)?.[2];
  return new Set(status === "approved" ? ["status"] : []);
};

interface Watched {
  readonly approved: Approved;
  /** Whether taking the approval away asks too. */
  readonly bothWays: boolean;
}

/** What is watched in a file, by its names from the root of the project; `null` when nothing is. */
export function watched(parts: readonly string[] | null): Watched | null {
  if (parts === null || parts[0] !== "dossier" || parts.length < 3) return null;
  const folder = parts[1]!;
  if (folder.startsWith("design-system-")) {
    if (parts.length !== 3) return null;
    if (parts[2] === "inventory.md") return { approved: inventory, bothWays: false };
    return parts[2] === "ds.config.json" ? { approved: surfaces, bothWays: false } : null;
  }
  return folder.endsWith("-docs") && /\.md$/i.test(parts.at(-1)!) ? { approved: document, bothWays: true } : null; // prettier-ignore
}

/** The same, for an input nobody could read: only the raw text is left. */
export const rawNamesWatched = (text: string): boolean =>
  /design-system-[^"]*(?:inventory\.md|ds\.config\.json)|dossier[\\/]+[^"\\/]+-docs[\\/][^"]*\.md/i.test(text); // prettier-ignore

function textOf(path: string): string {
  try {
    return lines(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return "";
    throw error;
  }
}

/**
 * Whether the change would approve something, or, in a document of the Docs, take the approval back. A change that cannot
 * be read, or a file that would no longer be readable, asks too: the person decides, nothing is denied.
 */
export function changesApproval(path: string, what: Watched, edit: FileEdit | undefined): boolean {
  if (!edit?.steps) return true;
  try {
    const before = textOf(path);
    const next = after(before, edit.steps);
    if (next === null) return true;
    const was = what.approved(before);
    const will = what.approved(next);
    if ([...will].some((key) => !was.has(key))) return true;
    return what.bothWays && [...was].some((key) => !will.has(key));
  } catch {
    return true;
  }
}
