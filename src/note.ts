// `remotra note`: a request to keep something for later becomes a project item, one file per
// note in `<dossier>/notes/<id>.md`, written on this machine with no login and no network. The person's words, the
// title, the origin and the tags stay in the file; the facts carry only the state and the «when» (see `noteFact`).
// The forms and the refusals follow the graph engine's own `note` command.
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs"; // prettier-ignore
import { basename, join, posix, relative, sep } from "node:path";
import { inventory, pause, readConfig, readProfiles, readStill, throwIfMoved, type Try } from "./graph/facts.ts"; // prettier-ignore
import { normalizeText, splitFrontmatter } from "./graph/markdown.ts";
import { findProjectRoot } from "./hooks/state.ts";
import { alive } from "./hooks/sync-batch.ts";
import { currentStage } from "./stage.ts";
import type { MessageKey } from "./messages.ts";
import { isNotePath, mayHoldNote, newWhenForm, NOTE_ADDRESS_RE, NOTE_ID_RE, NOTE_MILESTONE_RE, NOTES_FOLDER, NOTE_STAGES, NOTE_STATES, noteReading, noteValues, type NoteState, whenForm } from "./note-form.ts"; // prettier-ignore

const TITLE_MAX = 120;
const NOTES_DIR = NOTES_FOLDER;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TAG_RE = NOTE_MILESTONE_RE;
const ADDRESS_RE = NOTE_ADDRESS_RE;
const ID_RE = NOTE_ID_RE;
/** What the command itself leaves beside a note while it works, or after a crash: never a note. */
const LEFTOVER_RE = /\.(?:claim|[0-9a-f]{12}\.tmp)$/;
const FLOW_NOTE_RE = /^ {2}note: (?=\{)/;
const STAGES = NOTE_STAGES;

export interface NoteOutcome {
  readonly exitCode: number;
  readonly key: MessageKey;
  readonly params?: Record<string, string | number>;
  readonly data?: Record<string, unknown>;
  readonly result: string;
  readonly lines?: readonly {
    readonly key: MessageKey;
    readonly params: Record<string, string | number>;
  }[];
}

class NoteRefusal extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly params: Record<string, string>;
  constructor(code: string, exitCode: number, params: Record<string, string> = {}) {
    super(code);
    this.code = code;
    this.exitCode = exitCode;
    this.params = params;
  }
}

/** The options each form takes, besides `--json`; any other is refused, so none is dropped without a word. */
const OPTIONS = {
  write: new Set(["--when", "--title", "--about", "--origin", "--tag"]),
  done: new Set(["--by"]),
  drop: new Set(["--reason"]),
  list: new Set(["--open", "--due", "--when"]),
};

/** The options that take a value; `--about` and `--tag` repeat. */
const VALUED = new Set(["--when", "--title", "--about", "--origin", "--tag", "--by", "--reason"]);

function parse(args: readonly string[]): {
  positional: string[];
  values: Map<string, string[]>;
  flags: Set<string>;
} {
  const positional: string[] = [];
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let n = 0; n < args.length; n++) {
    const arg = args[n]!;
    if (VALUED.has(arg)) values.set(arg, [...(values.get(arg) ?? []), args[++n] ?? ""]);
    else if (arg.startsWith("--")) flags.add(arg);
    else positional.push(arg);
  }
  return { positional, values, flags };
}

/** A control character, a line separator or a character that turns the direction of the line, never sent to a terminal. */
// oxlint-disable-next-line no-control-regex -- the control characters are what is looked for
const UNPRINTABLE_RE = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;
export const printable = (value: string): string => value.replace(UNPRINTABLE_RE, "?");
const printableParams = <T extends string | number>(params: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? (printable(v) as T) : v]),
  );

const one = (values: Map<string, string[]>, key: string): string | undefined =>
  values.get(key)?.at(-1);

/** The dossier root by `graph/project.json` (`roots.dossier`), `dossier` without it. */
function dossierRoot(root: string): string {
  try {
    const config = JSON.parse(readFileSync(join(root, "graph", "project.json"), "utf8")) as { roots?: { dossier?: unknown } }; // prettier-ignore
    const value = config.roots?.dossier;
    if (typeof value === "string" && value.replace(/^\/+|\/+$/g, "") !== "") return value.replace(/^\/+|\/+$/g, ""); // prettier-ignore
  } catch {
    // no configuration: the anatomy's default
  }
  return "dossier";
}

/**
 * The notes folder, refused when its path leaves the root as written (before looking at the disk, so nothing is ever
 * created outside), when any part of it is a symbolic link or when it resolves outside the root.
 */
function notesDir(root: string): { abs: string; rel: string } {
  const written = dossierRoot(root);
  const rel = posix.join(written, NOTES_DIR);
  if (written.includes("\\") || rel.startsWith("../"))
    throw new NoteRefusal("note_outside_project", 2, { path: rel });
  let path = root;
  for (const part of rel.split("/")) {
    path = join(path, part);
    if (isSymlink(path)) throw new NoteRefusal("note_outside_project", 2, { path: rel });
  }
  const realRoot = realpathSync(root);
  if (isThere(path)) {
    const real = realpathSync(path);
    if (real !== realRoot && !real.startsWith(`${realRoot}/`) && !real.startsWith(`${realRoot}\\`))
      throw new NoteRefusal("note_outside_project", 2, { path: rel });
  }
  return { abs: path, rel };
}

/** Whether something is at the path; a folder in the way that cannot be opened is an error, never «nothing there». */
function isThere(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Every name in the folder and below it, so an archived note keeps its id. A folder below that is closed, or that another
 * command removes while this one looks (the claim of a note), hides only its own names, never those of the others.
 */
function namesIn(folder: string): string[] {
  const names: string[] = [];
  for (const child of readdirSync(folder, { withFileTypes: true })) {
    names.push(child.name);
    if (!child.isDirectory()) continue;
    try {
      names.push(...namesIn(join(folder, child.name)));
    } catch {
      // closed or gone: its own name is counted, and the others go on
    }
  }
  return names;
}

/** The first free `note-<YYYYMMDD>-<n>` of the day in the folder, past the numbers already found `taken`. */
export function nextNoteId(folder: string, day: string, found: readonly number[] = []): string {
  const stamp = day.replaceAll("-", "");
  const taken = new Set<number>(found);
  if (isThere(folder))
    for (const name of namesIn(folder)) {
      const match = LEFTOVER_RE.test(name) ? null : /note-(\d{8})-(\d+)/.exec(name);
      if (match && match[1] === stamp) taken.add(Number(match[2]));
    }
  let n = 1;
  while (taken.has(n)) n++;
  return `note-${stamp}-${n}`;
}

function targetOf(address: string): Record<string, unknown> {
  const [artifact, key] = address.split("#", 2) as [string, string | undefined];
  const target: Record<string, unknown> = { artifact: { id: artifact } };
  if (key) {
    const kind = /^AC-\d+$/.test(key) ? "criterion" : /^T-\d+$/.test(key) ? "task" : "anchor";
    target["selector"] = { kind, value: key };
  }
  return target;
}

function relationKey(address: string, used: Set<string>): string {
  let base = `about-${
    address
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "target"
  }`;
  base = base.slice(0, 110).replace(/-+$/, "");
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}-${n}`;
  used.add(key);
  return key;
}

/** What JSON leaves as it is and YAML reads as a line break, as unprintable or as a byte order mark: written escaped. */
const YAML_UNSAFE_RE = /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g;
const quoted = (value: unknown): string =>
  JSON.stringify(value).replace(
    YAML_UNSAFE_RE,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

const RESERVED = new Set(["true", "false", "null", "yes", "no", "on", "off", "y", "n"]);

/** A YAML flow value: a plain scalar when safe, JSON otherwise (a JSON scalar is valid YAML). */
function flow(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(flow).join(", ")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value).map(([k, v]) => `${k}: ${flow(v)}`).join(", ")}}`; // prettier-ignore
  if (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._#-]*$/.test(value) &&
    !RESERVED.has(value.toLowerCase()) &&
    !looksNumeric(value)
  )
    return value;
  return quoted(value);
}

const looksNumeric = (value: string) => DATE_RE.test(value) || (value.trim() !== "" && !Number.isNaN(Number(value))); // prettier-ignore

function render(
  id: string,
  note: Record<string, unknown>,
  relations: Record<string, unknown>[],
  title: string,
  what: string,
): string {
  // prettier-ignore
  const lines = ["---", "graph:", "  schema_version: 1", `  id: ${id}`, "  kind: note", "  authority: descriptive", "  lifecycle: active", `  note: ${flow(note)}`]; // prettier-ignore
  if (relations.length) lines.push("  relations:", ...relations.map((r) => `    - ${flow(r)}`));
  return `${lines.join("\n")}\n---\n# ${title}\n\n${what.endsWith("\n") ? what : `${what}\n`}`;
}

const besides = (path: string) => `${path}.${randomBytes(6).toString("hex")}.tmp`;

/** Writes the whole text and sends it to the disk, in a file that does not exist yet. */
function writeNew(path: string, text: string): void {
  const fd = openSync(path, "wx");
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } catch (error) {
    // the file is this process's own (the exclusive create), and half of it is worth nothing
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
}

const codeOf = (error: unknown) => (error as { code?: string }).code;

/**
 * Creates a file with its whole text and never replaces one: `false` when the path is already taken. The text goes to a
 * temporary file and the final name is a link to it, which the system refuses when the name exists, so of two processes
 * only one takes it and nobody sees half a note. Where the folder has no hard links, the exclusive create does it: a
 * crash there may leave half a note, which the list says it cannot read and whose id is never used again.
 */
function createWhole(path: string, text: string, seams: Seams): boolean {
  const temp = besides(path);
  try {
    writeNew(temp, text);
    seams.beforeCreate?.(path);
    try {
      (seams.link ?? linkSync)(temp, path);
      return true;
    } catch (error) {
      if (codeOf(error) === "EEXIST") return false;
    }
    try {
      writeNew(path, text);
      return true;
    } catch (error) {
      if (codeOf(error) === "EEXIST") return false;
      throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

const CLAIM_WAIT_MS = 5_000;

const quietly = (work: () => void): void => {
  try {
    work();
  } catch {
    // someone else already did it, or it stays for the next command to clean
  }
};

/** What is in the claim of a note: the names of its holders, `""` for a plain file, `null` when there is no claim. */
function holdersOf(claim: string): string[] | null {
  // a link in the place of the claim is a thing of its own: what it leads to holds nothing here
  if (isSymlink(claim)) return [""];
  try {
    return readdirSync(claim);
  } catch (error) {
    return codeOf(error) === "ENOTDIR" ? [""] : null;
  }
}

const isDead = (holder: string): boolean => {
  const pid = /^(\d+)-[0-9a-f]+$/.exec(holder)?.[1];
  return pid !== undefined && !alive(Number(pid));
};

interface Claim {
  /** Puts the text in the place of the note; `false`, changing nothing, when the claim was taken over meanwhile. */
  replace(text: string): boolean;
  release(): void;
}

/**
 * Claims a note for this process, so that two commands that close it do it one after the other. The claim is a folder
 * beside the note (`<note>.claim`) with one file, named after the process, and that same file becomes the new note: taking a
 * claim over removes the file, so of the old holder and the new one only one can ever write, however slow the old one was.
 * That is why a claim can always be taken over: at once when its process died, and after the wait when it did not move
 * (an empty one, one of another machine, a number that is another program's today).
 */
function takeClaim(path: string, rel: string, seams: Seams): Claim {
  const claim = `${path}.claim`;
  const holder = `${process.pid}-${randomBytes(6).toString("hex")}`;
  const mine = join(claim, holder);
  const staged = besides(claim);
  const wait = seams.waitMs ?? CLAIM_WAIT_MS;
  const start = performance.now();
  let seen = "";
  let since = start;
  mkdirSync(staged);
  try {
    writeFileSync(join(staged, holder), "", { flag: "wx" });
    for (;;) {
      try {
        // refused while the claim has a file in it
        renameSync(staged, claim);
        break;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "ENOTDIR", "EPERM", "EACCES"].includes(codeOf(error) ?? "")) throw error; // prettier-ignore
      }
      const now = performance.now();
      if (now - start >= 3 * wait + 1_000) throw new NoteRefusal("note_busy", 3, { path: rel });
      // released between the two calls: nobody holds it any more, and the next turn takes it
      const holders = holdersOf(claim) ?? [];
      const state = holders.join("/") || "empty";
      if (state !== seen) [seen, since] = [state, now];
      const still = now - since >= wait;
      if (still || (holders.length > 0 && holders.every(isDead))) {
        for (const name of holders)
          quietly(() => unlinkSync(name === "" ? claim : join(claim, name)));
        quietly(() => rmdirSync(claim));
      } else pause(20);
    }
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
  return {
    replace(text) {
      try {
        // never created here: the file is gone when the claim was taken over
        const fd = openSync(mine, "r+");
        try {
          writeFileSync(fd, text);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(mine, path);
        return true;
      } catch (error) {
        if (codeOf(error) === "ENOENT") return false;
        throw error;
      }
    },
    release() {
      quietly(() => unlinkSync(mine));
      quietly(() => rmdirSync(claim));
    },
  };
}

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Test seams of the writes: the instant between the check and the write, the hard link and the wait for a claim. */
interface Seams {
  readonly beforeCreate?: (path: string) => void;
  readonly beforeReplace?: (path: string) => void;
  readonly link?: (existing: string, path: string) => void;
  readonly waitMs?: number;
}

interface NoteContext extends Seams {
  readonly cwd: string;
  readonly now: number;
}

/** Refuses an option this form of the command does not take. */
function refuseUnknown(
  sub: string | undefined,
  values: Map<string, string[]>,
  flags: Set<string>,
): void {
  const known = sub === "list" || sub === "done" || sub === "drop" ? OPTIONS[sub] : OPTIONS.write;
  const option = [...values.keys(), ...flags].find((o) => o !== "--json" && !known.has(o));
  if (option !== undefined) throw new NoteRefusal("note_option_unknown", 2, { option });
}

/** `remotra note "<what>" --when … --title …`, `note done <id>`, `note drop <id> --reason …`, `note list`. */
export function noteCommand(args: readonly string[], context: NoteContext): NoteOutcome {
  const { positional, values, flags } = parse(args.slice(args.indexOf("note") + 1));
  const root = findProjectRoot(context.cwd);
  if (root === null) return { exitCode: 2, key: "note_no_project", result: "no_project" };
  try {
    const sub = positional[0];
    refuseUnknown(sub, values, flags);
    if (sub === "list" && positional.length === 1) return list(root, values, flags, context.now);
    if ((sub === "done" || sub === "drop") && positional.length === 2)
      return close(root, positional[1]!, sub === "done" ? "done" : "dropped", values, context);
    if (positional.length === 1 && sub !== "list" && sub !== "done" && sub !== "drop")
      return write(root, positional[0]!, values, context);
    return { exitCode: 2, key: "note_usage", result: "usage" };
  } catch (error) {
    if (!(error instanceof NoteRefusal)) return folderRefusal(root, error);
    return { exitCode: error.exitCode, key: error.code as MessageKey, params: printableParams(error.params), result: error.code, data: { code: error.code } }; // prettier-ignore
  }
}

/**
 * The system refused a folder or a file (no permission, a file in the place of a folder, a full disk): said in one line, with
 * the path inside the project and the system's code, never as the raw error. Any other error is a defect, and goes up.
 */
function folderRefusal(root: string, error: unknown): NoteOutcome {
  const { code, syscall, path } = error as NodeJS.ErrnoException;
  if (typeof code !== "string" || typeof syscall !== "string") throw error;
  const inside = typeof path === "string" ? relative(root, path).split(sep).join("/") : "";
  const shown = (inside === "" || inside.startsWith("..") ? posix.join(dossierRoot(root), NOTES_DIR) : inside).replace(/(?:\.claim|\.[0-9a-f]{12}\.tmp)(?:$|[./].*$)/, ""); // prettier-ignore
  return { exitCode: 2, key: "note_folder_refused", params: printableParams({ path: shown, code }), result: "note_folder_refused", data: { code: "note_folder_refused", path: shown, system_code: code } }; // prettier-ignore
}

/** The checked input of a new note; a refusal writes nothing. */
function validated(what: string, values: Map<string, string[]>) {
  const when = one(values, "--when") ?? "";
  const form = newWhenForm(when);
  if (form === null) throw new NoteRefusal("note_when_invalid", 1, { when });
  const title = (one(values, "--title") ?? "").trim();
  if (title === "" || /[\n\r\v\f\u0085\u2028\u2029]/.test(title) || title.length > TITLE_MAX) throw new NoteRefusal("note_title_missing", 1); // prettier-ignore
  if (what.trim() === "") throw new NoteRefusal("note_text_missing", 1);
  const tags = values.get("--tag") ?? [];
  for (const tag of tags)
    if (!TAG_RE.test(tag)) throw new NoteRefusal("note_tag_invalid", 1, { tag });
  const about = values.get("--about") ?? [];
  for (const address of about) if (!ADDRESS_RE.test(address)) throw new NoteRefusal("note_about_invalid", 1, { address }); // prettier-ignore
  return { when, form, title, tags, about };
}

function write(
  root: string,
  what: string,
  values: Map<string, string[]>,
  context: NoteContext,
): NoteOutcome {
  const { when, form, title, tags, about } = validated(what, values);
  const { abs, rel } = notesDir(root);
  const day = today(context.now);
  const note: Record<string, unknown> = { state: "open", when, origin: one(values, "--origin") || `conversation ${day}` }; // prettier-ignore
  if (tags.length) note["tags"] = [...tags];
  const used = new Set<string>();
  const relations = about.map((a) => ({ key: relationKey(a, used), type: "references", target: targetOf(a) })); // prettier-ignore
  mkdirSync(abs, { recursive: true });
  // the folder may have been created just now: check again that it stays inside the root
  notesDir(root);
  // the name may be taken by another process after it is chosen: then the next one is tried, and nothing is replaced
  const found: number[] = [];
  for (;;) {
    const id = nextNoteId(abs, day, found);
    if (createWhole(join(abs, `${id}.md`), render(id, note, relations, title, what), context))
      return { exitCode: 0, key: "note_written", params: { id, path: printable(`${rel}/${id}.md`), when }, result: "written", data: { id, path: `${rel}/${id}.md`, state: "open", when, when_form: form } }; // prettier-ignore
    found.push(Number(ID_RE.exec(id)![2]));
  }
}

/** The file of a note by its id, whatever the file is called, or by its path as the list shows it. */
function noteFile(root: string, id: string): { abs: string; rel: string } {
  const folder = notesDir(root);
  if (ID_RE.test(id)) {
    const abs = join(folder.abs, `${id}.md`);
    const rel = `${folder.rel}/${id}.md`;
    if (isSymlink(abs)) throw new NoteRefusal("note_outside_project", 2, { path: rel });
    const read = isThere(abs) && lstatSync(abs).isFile() ? readNote(root, rel) : null;
    // closed already, or not readable: a copy with the same id may be the open one the list shows
    if (read !== null && (typeof read !== "object" || read.state === "open")) return { abs, rel };
  }
  const named = scan(root).notes.filter((n) => n.path === id || n.id === id);
  const found = named.find((n) => n.state === "open") ?? named[0];
  if (!found) throw new NoteRefusal("note_not_found", 1, { id });
  return { abs: join(root, found.path), rel: found.path };
}

/**
 * The one-line `graph.note` of a note file: its index among the lines, the parsed value and what follows it on the line (a
 * comment, the `\r` of a Windows line ending), kept as it is; `null` for any other form.
 */
function flowNote(
  lines: readonly string[],
): { index: number; note: Record<string, unknown>; rest: string } | null {
  const bare = lines.map((line) => line.replace(/\r$/, ""));
  if (bare[0] !== "---") return null;
  const end = bare.indexOf("---", 1);
  if (end < 0) return null;
  const index = bare.findIndex((line, i) => i > 0 && i < end && FLOW_NOTE_RE.test(line));
  if (index < 0) return null;
  const text = lines[index]!.slice("  note: ".length);
  // the `}` that closes the map: the last one after which only a comment is left, and before which the map reads whole
  for (let at = text.lastIndexOf("}"); at > 0; at = text.lastIndexOf("}", at - 1)) {
    const rest = text.slice(at + 1);
    const note = /^(?:\s+#.*|\s*)$/.test(rest) ? parseFlowMap(text.slice(0, at + 1)) : null;
    if (note) return { index, note, rest };
  }
  return null;
}

/** A one-line YAML flow mapping of scalars and scalar lists, as `render` writes it; `null` for anything else. */
export function parseFlowMap(text: string): Record<string, unknown> | null {
  let pos = 0;
  const skip = () => {
    while (text[pos] === " ") pos++;
  };
  const scalar = (stops: string): unknown => {
    skip();
    if (text[pos] === '"') {
      let end = pos + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const raw = text.slice(pos, end + 1);
      pos = end + 1;
      return JSON.parse(raw) as unknown;
    }
    if (text[pos] === "'") {
      const end = text.indexOf("'", pos + 1);
      const raw = text.slice(pos + 1, end);
      pos = end + 1;
      return raw;
    }
    let end = pos;
    while (end < text.length && !stops.includes(text[end]!)) end++;
    const raw = text.slice(pos, end).trim();
    pos = end;
    return raw;
  };
  const value = (): unknown => {
    skip();
    if (text[pos] !== "[") return scalar(",}");
    pos++;
    const items: unknown[] = [];
    skip();
    if (text[pos] === "]") {
      pos++;
      return items;
    }
    for (;;) {
      items.push(scalar(",]"));
      skip();
      if (text[pos] === ",") pos++;
      else if (text[pos] === "]") {
        pos++;
        return items;
      } else throw new Error("list");
    }
  };
  try {
    skip();
    if (text[pos] !== "{") return null;
    pos++;
    const out: Record<string, unknown> = {};
    skip();
    if (text[pos] === "}") return out;
    for (;;) {
      skip();
      const colon = text.indexOf(":", pos);
      if (colon < 0) return null;
      const key = text.slice(pos, colon).trim();
      if (!/^[a-z_]+$/.test(key)) return null;
      pos = colon + 1;
      out[key] = value();
      skip();
      if (text[pos] === ",") pos++;
      else if (text[pos] === "}") {
        pos++;
        skip();
        return pos === text.length ? out : null;
      } else return null;
    }
  } catch {
    return null;
  }
}

function close(
  root: string,
  id: string,
  state: "done" | "dropped",
  values: Map<string, string[]>,
  context: NoteContext,
): NoteOutcome {
  // prettier-ignore
  const { abs, rel } = noteFile(root, id);
  for (;;) {
    const claim = takeClaim(abs, rel, context);
    try {
      const { outcome, text } = closedNote(abs, rel, id, state, values, context.now);
      if (text === null) return outcome;
      context.beforeReplace?.(abs);
      if (claim.replace(text)) return outcome;
      // another command took the claim over: start again from what the note says now
    } finally {
      claim.release();
    }
  }
}

/** What closing a note answers, and the note's new text (`null` when it was closed already). */
function closedNote(
  abs: string,
  rel: string,
  id: string,
  state: "done" | "dropped",
  values: Map<string, string[]>,
  now: number,
): { outcome: NoteOutcome; text: string | null } {
  const lines = readFileSync(abs, "utf8").split("\n");
  const found = flowNote(lines);
  if (!found || !(NOTE_STATES as readonly unknown[]).includes(found.note["state"]))
    throw new NoteRefusal("note_write_unsupported", 1, { path: rel });
  const current = found.note["state"] as NoteState;
  if (current !== "open")
    return { outcome: { exitCode: 0, key: "note_unchanged", params: { id, state: current }, result: "unchanged", data: { id, path: rel, state: current } }, text: null }; // prettier-ignore
  const by = one(values, "--by");
  const reason = (one(values, "--reason") ?? "").trim();
  if (state === "done" && by !== undefined && !ADDRESS_RE.test(by)) throw new NoteRefusal("note_about_invalid", 1, { address: by }); // prettier-ignore
  if (state === "dropped" && reason === "") throw new NoteRefusal("note_reason_missing", 1);
  const rest = Object.fromEntries(Object.entries(found.note).filter(([k]) => !["state", "closed_at", "closed_by", "reason"].includes(k))); // prettier-ignore
  const day = today(now);
  const updated: Record<string, unknown> = { state, ...rest, closed_at: day };
  if (state === "done" && by) updated["closed_by"] = by;
  if (state === "dropped") updated["reason"] = reason;
  lines[found.index] = `  note: ${flow(updated)}${found.rest}`;
  return { outcome: { exitCode: 0, key: "note_closed", params: { id, state }, result: "closed", data: { id, path: rel, state, closed_at: day } }, text: lines.join("\n") }; // prettier-ignore
}

interface ListedNote {
  readonly id: string;
  readonly state: string;
  readonly when: string;
  readonly title: string;
  readonly path: string;
  readonly due: boolean;
  readonly group: number;
  readonly order: string;
}

/** The place of the project's current stage in the method's order, or -1 (no stage is due) when it is not known. */
const stageIndex = (root: string): number => STAGES.findIndex((s) => s === currentStage(root));

const idOrder = (id: string) => {
  const match = ID_RE.exec(id);
  return match ? `${match[1]}-${match[2]!.padStart(6, "0")}` : "99999999-000000";
};

/**
 * Group 0 (due: a date up to today, a stage up to the current one), 1 (a milestone, or an id or address, which only the
 * index relates to an active spec) and 2 (a future date or stage), as the engine orders them; closed ones last.
 */
function classify(
  note: { id: string; when: string; state: string },
  stage: number,
  day: string,
): { group: number; order: string } {
  // prettier-ignore
  if (note.state !== "open") return { group: 3, order: idOrder(note.id) };
  const form = whenForm(note.when);
  if (form === "date") return { group: note.when <= day ? 0 : 2, order: `0|${note.when}|${idOrder(note.id)}` }; // prettier-ignore
  if (form === "stage") {
    const rank = (STAGES as readonly string[]).indexOf(note.when);
    return { group: rank <= stage ? 0 : 2, order: `1|${rank}|${idOrder(note.id)}` };
  }
  return { group: 1, order: idOrder(note.id) };
}

interface ReadNote {
  readonly id: string | null;
  readonly state: string;
  readonly when: string;
  readonly title: string;
}

/**
 * A file that may be a note, as the facts read it (the same YAML reader and the same rule for the state and the «when»):
 * the note with its title; `other`, when a whole header says it is something else; `part`, a part of a note; or
 * `unreadable`: a link, a folder, no permission, another encoding, another kind of file, a header that is missing or broken.
 */
function readNote(root: string, path: string): ReadNote | "other" | "part" | "unreadable" {
  try {
    const abs = join(root, path);
    if (!/\.(?:md|markdown)$/i.test(path) || !lstatSync(abs).isFile()) return "unreadable";
    const bytes = readFileSync(abs);
    const text = normalizeText(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)); // prettier-ignore
    const [frontmatter, body] = splitFrontmatter(text, abs);
    const reading = noteReading(frontmatter);
    if (
      reading === "other" &&
      typeof frontmatter!["parent"] === "string" &&
      !("id" in frontmatter!)
    ) {
      const parent = posix.join(posix.dirname(path), frontmatter!["parent"]);
      if (!parent.startsWith("../") && parent !== path && typeof readNote(root, parent) === "object") return "part"; // prettier-ignore
    }
    if (reading !== "note") return reading;
    const { id } = frontmatter!["graph"] as Record<string, unknown>;
    const { state, when } = noteValues(frontmatter);
    const heading = text.split("\n").slice(body).find((line) => line.startsWith("# ")); // prettier-ignore
    return { id: typeof id === "string" ? id : null, state, when: when ?? "", title: heading?.slice(2).trim() ?? "" }; // prettier-ignore
  } catch {
    return "unreadable";
  }
}

/** The files of the notes folder and below it that may be a note, and the folders below it that cannot be opened. */
function filesOf(abs: string, rel: string, found: string[], closed: string[]): void {
  for (const child of readdirSync(abs, { withFileTypes: true })) {
    if (LEFTOVER_RE.test(child.name)) continue;
    const path = `${rel}/${child.name}`;
    const below = join(abs, child.name);
    if (mayHoldNote(child.name)) found.push(path);
    // a link to a folder is not followed, and what is behind it may be a note
    else if (child.isSymbolicLink() && isFolder(below)) closed.push(path);
    if (!child.isDirectory()) continue;
    try {
      filesOf(below, path, found, closed);
    } catch {
      closed.push(path);
    }
  }
}

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Outside the notes folder: the Markdown files the facts read that are a note by their name or say so in the header, and what
 * the dossier has that cannot be opened, because it may be one.
 */
const elsewhere = (root: string, folder: string) => readStill((attempt) => elsewhereOnce(root, folder, attempt)); // prettier-ignore

function elsewhereOnce(
  root: string,
  folder: string,
  attempt: Try,
): { files: string[]; closed: string[] } {
  // prettier-ignore
  const config = readConfig(root);
  const closed: string[] = [];
  const files: string[] = [];
  const all = inventory(root, config, readProfiles(root, config, []), closed, attempt);
  for (const [path, { excluded }] of all) {
    if (excluded !== null || !/\.(?:md|markdown)$/i.test(path) || path.startsWith(`${folder}/`)) continue; // prettier-ignore
    try {
      if (isNotePath(path, config.roots.dossier) || saysNote(readFileSync(join(root, path), "utf8"))) files.push(path); // prettier-ignore
    } catch (error) {
      throwIfMoved(error, attempt);
      closed.push(path);
    }
  }
  // the rest of the project has folders that no note is kept in, and the notes folder is read on its own
  const dossier = folder.slice(0, -NOTES_DIR.length);
  return { files, closed: closed.filter((path) => path.startsWith(dossier) && !`${path}/`.startsWith(`${folder}/`)) }; // prettier-ignore
}

/** Whether a header has `kind: note`, even when the rest of it cannot be read. */
function saysNote(text: string): boolean {
  const header = /^\ufeff?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\r?(?:\n|$)/.exec(text)?.[1] ?? "";
  return /\bkind["']?\s*:\s*["']?note\b/.test(header);
}

interface Scan {
  readonly notes: (ReadNote & { id: string; path: string })[];
  readonly unreadable: string[];
  /** The files that are there, or are named like a note, and are something else. */
  readonly notNotes: string[];
}

/** Every note of the project, whatever its file is called and wherever it is, with what cannot be read as one. */
function scan(root: string): Scan {
  const { abs, rel: written } = notesDir(root);
  // the name the disk gives it, which is the one the facts read (`Notes/`, on a disk that does not tell capitals apart)
  const rel = isThere(abs) ? posix.join(posix.dirname(written), basename(realpathSync.native(abs))) : written; // prettier-ignore
  const found: string[] = [];
  const unreadable: string[] = [];
  if (isThere(abs)) filesOf(abs, rel, found, unreadable);
  const notes: Scan["notes"] = [];
  const notNotes: string[] = [];
  const outside = elsewhere(root, rel);
  unreadable.push(...outside.closed);
  for (const path of [...found, ...outside.files].toSorted()) {
    const read = readNote(root, path);
    // never skipped in silence: it may be an open one
    if (read === "unreadable") unreadable.push(path);
    else if (read === "other") notNotes.push(path);
    else if (read !== "part") {
      const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.(?:md|markdown)$/i, "");
      notes.push({ ...read, id: ID_RE.test(name) ? name : (read.id ?? name), path });
    }
  }
  return { notes, unreadable: unreadable.toSorted(), notNotes };
}

function list(
  root: string,
  values: Map<string, string[]>,
  flags: Set<string>,
  now: number,
): NoteOutcome {
  const day = today(now);
  const stage = stageIndex(root);
  const wanted = one(values, "--when");
  const { notes: read, unreadable, notNotes } = scan(root);
  const notes: ListedNote[] = read.map((n) => {
    const { group, order } = classify(n, stage, day);
    return { ...n, due: group === 0, group, order };
  });
  const shown = notes
    .filter((n) => !flags.has("--open") || n.state === "open")
    .filter((n) => !flags.has("--due") || n.due)
    .filter((n) => wanted === undefined || n.when === wanted)
    .toSorted((a, b) => a.group - b.group || (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  const items = shown.map(({ id, state, when, title, path, due }) => ({
    id,
    state,
    when,
    title,
    path,
    due,
  }));
  const openTotal = notes.filter((n) => n.state === "open").length;
  const data = { open_total: openTotal, items, unreadable, not_notes: notNotes };
  const lines = [
    ...items.map((n) => ({ key: n.due ? "note_list_item_due" as const : "note_list_item" as const, params: printableParams({ id: n.id, state: n.state, when: n.when, title: n.title, path: n.path }) })), // prettier-ignore
    ...unreadable.map((path) => ({ key: "note_list_unreadable" as const, params: printableParams({ path }) })), // prettier-ignore
    ...notNotes.map((path) => ({ key: "note_not_a_note" as const, params: printableParams({ path }) })), // prettier-ignore
  ];
  // «no notes» only when every file was read
  if (!lines.length) return { exitCode: 0, key: "note_list_empty", result: "listed", data };
  return { exitCode: 0, key: "note_list_total", params: { open: openTotal }, result: "listed", data, lines }; // prettier-ignore
}
