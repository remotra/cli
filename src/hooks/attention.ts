// The «before this, this is pending» summary (`attention`), on the CLI side: the
// items the CLI knows without the network (the facts not sent, the stale sync, the hooks inactive on this machine, the
// folder without Git), joined with the last summary the server sent; the digest; the short text (up to 5 lines and
// 600 bytes, at most 3 addresses per code); and the repetition rule.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse as parsePath, type posix, relative, resolve, sep } from "node:path";
import { type Locale, type MessageKey, format } from "../messages.ts";
import { programPath } from "../program.ts";
import { PACKAGE } from "../install-check.ts";
import { CLI_VERSION } from "../version.ts";
import { gitFiles, outdatedAgentFiles, readText, recordHere, tracked } from "./files.ts";
import { HOOK_MARK } from "./loader.ts";
import {
  type AttentionItem,
  type HookMarks,
  INSTALL_FILE,
  readInstall,
  readLaunch,
  readMarks,
} from "./state.ts";

/** The codes only the CLI shows (the MCP never does): the two channels share no item. */
export const CLI_CODES = ["facts_unsent", "sync_stale", "sync_auto_failed", "hooks_inactive", "hooks_undecided", "hooks_outdated", "no_git_repository", "git_missing"] as const; // prettier-ignore
const ORDER = ["no_git_repository", "git_missing", "hooks_inactive", "hooks_undecided", "hooks_outdated", "facts_unsent", "sync_auto_failed", "sync_stale", "task_proven_unmarked", "approved_document_due", "awaiting_author", "reviews_due", "decision_unattested", "facts_errors", "index_failed"]; // prettier-ignore

/**
 * What depends on the person, and the sentence that says it: the only place that decides it. Three
 * wait for a yes; `awaiting_author`, for an answer, and only when the question stopped the work (`stops`, which the server counts). Everything else is the agent's
 * work: the reviews, the facts to send, the errors of the graph. `hooks_undecided` never gets here: a hook that runs is
 * installed.
 */
const PERSON_SENTENCES: Readonly<Record<string, (count: number) => MessageKey>> = {
  no_git_repository: () => "person_no_git_repository",
  git_missing: () => "person_git_missing",
  hooks_inactive: () => "person_hooks_inactive",
  hooks_outdated: () => "person_hooks_outdated",
  awaiting_author: (count) => (count === 1 ? "person_awaiting_one" : "person_awaiting_many"),
};

/**
 * The items that depend on the person. With edits not sent yet, what the server said is from before them (the answer may
 * have just been written), so only what this machine sees counts.
 */
export const personItems = (items: readonly AttentionItem[], unsent: boolean): AttentionItem[] =>
  items.flatMap((i) => {
    if (!Object.hasOwn(PERSON_SENTENCES, i.code)) return [];
    if (i.code !== "awaiting_author") return [i];
    return !unsent && i.stops ? [{ ...i, count: i.stops }] : [];
  });

/** The line to the person at the end of a turn, one sentence for each item. */
export const personLine = (items: readonly AttentionItem[], locale: Locale): string =>
  `Remotra: ${items.map((i) => format(locale, PERSON_SENTENCES[i.code]!(i.count), { count: i.count })).join(" ")}`; // prettier-ignore

export const MAX_LINES = 5;
export const MAX_BYTES = 600;
export const MAX_ADDRESSES = 3;
/** The bounded repetition: the same summary again after 15 deliveries or 30 minutes. */
export const REPEAT_AFTER = 15;
export const REPEAT_AFTER_MS = 30 * 60 * 1000;
/** A stored summary older than this, with edits after it, is `sync_stale`. */
export const STALE_MS = 24 * 60 * 60 * 1000;
/** Hooks count as active while a lifecycle hook delivered within this window. */
export const ACTIVE_MS = 24 * 60 * 60 * 1000;

export const digestOf = (items: readonly AttentionItem[]): string =>
  createHash("sha256")
    .update(items.map((i) => `${i.code}\u0000${i.addresses.join("\u0000")}`).join("\u0001"))
    .digest("hex");

export type GitState = "repository" | "no_git_repository" | "git_missing";

/** The Git state of the project, cheap and without the network: a `.git` (folder or worktree file) above the root, and
 * the `git` executable on the `PATH`. */
export function gitState(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): GitState {
  // prettier-ignore
  let folder = root;
  for (;;) {
    try {
      lstatSync(join(folder, ".git"));
      return "repository";
    } catch {
      // not here
    }
    const up = dirname(folder);
    if (up === folder) break;
    folder = up;
  }
  return programPath("git", { env, platform, cwd: root }) ? "no_git_repository" : "git_missing";
}

const realOf = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

const lineOf = (path: string, form: RegExp): string | null => {
  try {
    return form.exec(readFileSync(path, "utf8"))?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
};

/**
 * Whether the repository a `.git` file names has this folder as its own: a worktree, listed in the repository, whose
 * entry points back here, or a submodule, whose configuration names this folder. The `.git` file alone is only what the
 * folder says of itself.
 */
function pointsBack(folder: string, own: string, common: string): boolean {
  const here = realOf(folder);
  const shared = realOf(common);
  if (here === null || shared === null) return false;
  const same = (path: string | null) => path !== null && realOf(resolve(own, path)) === here;
  if (shared === own) return same(lineOf(join(own, "config"), /^\s*worktree\s*=\s*(.+)$/m));
  if (dirname(own) !== realOf(join(shared, "worktrees"))) return false;
  const back = lineOf(join(own, "gitdir"), /^(.+)$/m);
  return back !== null && same(dirname(back));
}

/** The Git hooks folder of the repository, without running `git`: `.git/hooks`, or the worktree's common folder. */
export const gitHooksFolder = (root: string): string | null => gitHooks(root)?.folder ?? null;

/** The Git hooks folder, and whether the repository really is this project's (`pointsBack`). */
export function gitHooks(root: string): { folder: string; own: boolean } | null {
  let folder = root;
  for (;;) {
    const dotGit = join(folder, ".git");
    try {
      const stat = lstatSync(dotGit);
      if (stat.isDirectory()) return { folder: join(dotGit, "hooks"), own: true };
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      if (!pointer) return null;
      const written = resolve(folder, pointer);
      // Git reads a relative path of its own files from where they really are, not from a link that leads to them
      const gitDir = realOf(written) ?? written;
      const common = existsSync(join(gitDir, "commondir"))
        ? resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim())
        : gitDir;
      return { folder: join(common, "hooks"), own: pointsBack(folder, gitDir, common) };
    } catch {
      const up = dirname(folder);
      if (up === folder) return null;
      folder = up;
    }
  }
}

export { HOOK_MARK };

/** What tells a folder from another, however each one is written: its number on the disk. */
const folderId = (path: string): string => {
  const at = statSync(path, { bigint: true });
  return at.ino ? `${at.dev}:${at.ino}` : realpathSync.native(path);
};

function above(path: string): string[] {
  const out = [path];
  for (let up = dirname(path); up !== out.at(-1); up = dirname(up)) out.push(up);
  return out;
}

/** Whether a file is in the project, or in another project or repository the project is in: what the loader refuses as
 * the CLI. The person's own folder does not count as a repository, for the CLI is installed there. */
export function insideProject(root: string, path: string): boolean {
  try {
    const holds = new Set(above(realpathSync.native(path)).map(folderId));
    const home = new Set(above(realOf(homedir()) ?? homedir()).filter((f) => existsSync(f)).map(folderId)); // prettier-ignore
    return [...above(root), ...above(realpathSync.native(root))].some((folder) => holds.has(folderId(folder)) && (existsSync(join(folder, "remotra.json")) || (existsSync(join(folder, ".git")) && !home.has(folderId(folder))))); // prettier-ignore
  } catch {
    return false; // one of the two does not exist
  }
}

/** Whether a file is this CLI, for the loader: the real address of a file of a package with its name. The one of a network
 * share is refused before anything asks for it: on Windows, asking already sends the person's sign-in to that server. */
export function isThisCli(
  path: string,
  { parse, sep: slash }: Pick<typeof posix, "parse" | "sep"> = { parse: parsePath, sep },
): boolean {
  try {
    if (parse(path).root.length !== (slash === "/" ? 1 : 3)) return false; // the root is `/` or `C:\`
    const { name } = JSON.parse(readFileSync(join(dirname(dirname(path)), "package.json"), "utf8")) as { name?: unknown }; // prettier-ignore
    return name === PACKAGE && realpathSync.native(path) === path;
  } catch {
    return false;
  }
}

/** Whether this machine has what the adapters need: `launch.json` with an existing CLI not refused by the server as
 * below its minimum version, and, when the person consented to the `git` group here, the marked Git hooks. Without the local install record, the hooks are
 * inactive (a new clone). The hooks ask this at every turn, and so take the record as it is; who reports it elsewhere gives
 * the one made on this machine (`recordHere`), which costs a question to Git. */
export function hooksActiveHere(root: string, record = readInstall(root)): boolean {
  const launch = readLaunch(root);
  if (!launch || !isThisCli(launch.cli_path) || insideProject(root, launch.cli_path)) return false;
  // the server refused this CLI as below its minimum version: its hooks do not count (behaviour 13)
  if (readMarks(root).cli_below_minimum?.version === CLI_VERSION) return false;
  if (!record || record.agents.length === 0) return false;
  const wantsGit = record.agents.some((a) => a.groups.includes("git"));
  if (!wantsGit) return true;
  const hooks = gitHooksFolder(root);
  if (hooks === null) return true;
  try {
    return readFileSync(join(hooks, "pre-commit"), "utf8").includes(HOOK_MARK);
  } catch {
    return false;
  }
}

/** What `remotra sync` reports in `FactsBatch.hooks_state`: `active` only with the
 * hooks' parts on this machine and a lifecycle hook delivered within the last 24 hours; then the server leaves the
 * summary out of this copy's MCP responses. */
export function hooksStateHere(root: string, now: number): "active" | "inactive" {
  const delivered = Date.parse(readMarks(root).delivered_at ?? "");
  const recent = !Number.isNaN(delivered) && now - delivered < ACTIVE_MS;
  return recent && hooksActiveHere(root, recordHere(root)) ? "active" : "inactive";
}

const AGENT_FILES = [".claude/settings.json", ".codex/hooks.json", ".agents/hooks.json", ".opencode/plugins/remotra.js"]; // prettier-ignore

/** The two Git hooks the Remotra writes, as paths from the project. */
export function gitHookFiles(root: string): string[] {
  const hooks = gitHooksFolder(root);
  return hooks === null ? [] : ["pre-commit", "pre-push"].map((name) => relative(root, join(hooks, name)).split("\\").join("/")); // prettier-ignore
}

/** Whether the adapters of the commit name the hooks at all (a project that never installed them stays silent). */
export const adaptersPresent = (root: string): boolean =>
  AGENT_FILES.some((file) => readText(join(root, file))?.includes(HOOK_MARK) ?? false);

/** The files whose hook came from another version of the CLI (`files.ts` says how that is known). They are the
 * project's: updating the CLI does not change them, so what a version corrected in them only arrives when they are
 * installed again. */
export function hooksOutdated(root: string): string[] {
  const record = readInstall(root);
  let here: boolean | undefined; // asked at most once: this also runs inside the hooks
  const madeHere = () => (here ??= !tracked(root, INSTALL_FILE));
  const git = gitFiles(root, gitHookFiles(root), record, madeHere).filter((f) => f.state === "outdated"); // prettier-ignore
  return [...outdatedAgentFiles(root, record, madeHere), ...git.map((f) => f.file)];
}

/** Whether the person has not decided on the hooks yet: no adapter in the commit, none installed here and no `no`
 * recorded (`--consent none`). */
export function hooksUndecided(root: string): boolean {
  if (adaptersPresent(root)) return false;
  const record = readInstall(root);
  return !record || (record.agents.length === 0 && !record.declined_at);
}

interface LocalInputs {
  readonly root: string;
  readonly marks: HookMarks;
  readonly now: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  /** The hooks state to report: `hooks_inactive` only when adapters exist and this machine lacks their parts. */
  readonly hooksInactive: boolean;
  /** Called by an agent's hook: the hooks are installed there, so they are never `hooks_undecided`. */
  readonly inHook?: boolean;
}

/** The items only the CLI knows, in the fixed order. */
export function localItems(inputs: LocalInputs): AttentionItem[] {
  const out: AttentionItem[] = [];
  const git = gitState(inputs.root, inputs.env, inputs.platform);
  if (git !== "repository") out.push({ code: git, count: 1, addresses: [] });
  if (inputs.hooksInactive) out.push({ code: "hooks_inactive", count: 1, addresses: [] });
  else if (!inputs.inHook && hooksUndecided(inputs.root)) out.push({ code: "hooks_undecided", count: 1, addresses: [] }); // prettier-ignore
  else if (hooksOutdated(inputs.root).length) out.push({ code: "hooks_outdated", count: 1, addresses: [] }); // prettier-ignore
  if (inputs.marks.dirty_since) {
    out.push({ code: "facts_unsent", count: 1, addresses: [] });
    const received = Date.parse(inputs.marks.attention?.received_at ?? "");
    if (!Number.isNaN(received) && inputs.now - received > STALE_MS)
      out.push({ code: "sync_stale", count: 1, addresses: [] });
  }
  return out;
}

const rank = (code: string) => (ORDER.includes(code) ? ORDER.indexOf(code) : ORDER.length);

/** The stored summary's items and the local ones, in the fixed order, with at most 3 addresses per code. */
export function combine(
  local: readonly AttentionItem[],
  stored: readonly AttentionItem[],
): AttentionItem[] {
  const byCode = new Map<string, AttentionItem>();
  for (const item of [...local, ...stored])
    if (!byCode.has(item.code))
      byCode.set(item.code, { code: item.code, count: item.count, addresses: item.addresses.slice(0, MAX_ADDRESSES), ...(item.stops ? { stops: item.stops } : {}) }); // prettier-ignore
  return [...byCode.values()].toSorted(
    (a, b) => rank(a.code) - rank(b.code) || (a.code < b.code ? -1 : 1),
  );
}

const SAY: Record<string, string> = {
  no_git_repository: "this folder is not a Git repository: propose `git init` to the person before the first round and run it only with their yes",
  git_missing: "Git is not installed: propose installing Git to the person (like Node, in the user folder and without admin rights when possible)",
  hooks_inactive: "the Remotra hooks are not active on this machine: show the person `remotra hooks plan` and install only with their yes",
  hooks_undecided: "the person has not decided on the Remotra hooks: show `remotra hooks plan --agent <id>` and ask (with a no: `remotra hooks install --agent <id> --consent none`)",
  hooks_outdated: "the Remotra hooks of this project came from an older version of the CLI: show the person `remotra hooks plan --agent <id>` and install again only with their yes",
  facts_unsent: "edits are not sent yet: run `remotra sync`",
  sync_auto_failed: "the automatic sync after the edits did not complete: run `remotra sync` yourself and tell the person if it fails",
  sync_stale: "the last sync is more than a day old",
  task_proven_unmarked: "proven tasks without the checkbox",
  approved_document_due: "approved documents with relation reviews due: review them one by one, or tell the person the approval no longer holds",
  awaiting_author: "records waiting for the person: tell them, with the question",
  reviews_due: "relation reviews due",
  decision_unattested: "decisions whose effect nobody reviewed yet",
  facts_errors: "fact errors in the index",
  index_failed: "the index failed",
}; // prettier-ignore

/** The summary text: up to 5 lines and 600 bytes, the last pointing to the MCP `status`. */
export function render(items: readonly AttentionItem[]): string {
  const head = "Remotra: before this, this is pending:";
  const tail = "Ask the Remotra MCP for `status` to see everything.";
  const room = MAX_LINES - 2;
  const lines = items.slice(0, room).map((item) => {
    const where = item.addresses.length ? ` (${item.addresses.join(", ")})` : "";
    const count = item.count > 1 ? ` ${item.count}` : "";
    return `- ${item.code}${count}: ${SAY[item.code] ?? item.code}${where}`;
  });
  const more = items.length > room ? ` (+${items.length - room} more)` : "";
  let text = [head, ...lines, `${tail}${more}`].join("\n");
  while (Buffer.byteLength(text) > MAX_BYTES && lines.length > 1) {
    lines.pop();
    text = [head, ...lines, `${tail} (+${items.length - lines.length} more)`].join("\n");
  }
  if (Buffer.byteLength(text) <= MAX_BYTES) return text;
  // one line still too long (a long address): that line is cut, by whole characters, so the status line stays
  const last = `${tail}${lines.length < items.length ? ` (+${items.length - lines.length} more)` : more}`;
  const space = MAX_BYTES - Buffer.byteLength(`${head}\n\n${last}`) - Buffer.byteLength("…");
  let cut = "";
  for (const char of lines[0] ?? "") {
    if (Buffer.byteLength(cut + char) > space) break;
    cut += char;
  }
  return [head, `${cut}…`, last].join("\n");
}

/** Whether a summary with this digest is due for an audience: it changed, or the bounded repetition came. */
export function isDue(
  digest: string,
  mark: { last_shown_digest: string | null; last_shown_at: string | null; shown_count_since: number } | undefined, // prettier-ignore
  now: number,
  repeat: boolean,
): boolean {
  if (!mark || mark.last_shown_digest !== digest) return true;
  if (!repeat) return false;
  const at = Date.parse(mark.last_shown_at ?? "");
  return mark.shown_count_since >= REPEAT_AFTER || Number.isNaN(at) || now - at >= REPEAT_AFTER_MS;
}

/** The stages the project has, from the `dossier/` folders (cheap: one directory read). */
export function stagesOf(root: string): string[] {
  try {
    const names = readdirSync(join(root, "dossier"));
    const out: string[] = [];
    if (names.some((n) => n.endsWith("-docs"))) out.push("docs");
    if (names.some((n) => n.startsWith("design-system-"))) out.push("design");
    if (names.some((n) => n.endsWith("-dev"))) out.push("dev");
    return out;
  } catch {
    return [];
  }
}
