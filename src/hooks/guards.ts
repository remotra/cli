// The guards of `before_tool`: `graph/` only through the CLI, no `.env` read by the agent, `legal/` only with the
// person's yes (in Antigravity, denied unless the person opened it for a while). First the cheap classification, from
// the input alone (no disk, no state): only a call that touches a protected target fails closed. Then the decision, with the path resolved (symbolic links
// followed, case folded where the file system folds it). The shell recognition is by pattern, a declared limit: the
// shell can reach a file without naming it.
import { existsSync, realpathSync } from "node:fs";
import nodePath from "node:path";

type PlatformPath = typeof nodePath;
import type { Agent, HookEvent, HookResult } from "./codecs.ts";
import { changesApproval, watched } from "./approvals.ts";
import { legalOpenUntil } from "./legal.ts";

export const REASONS = {
  graph:
    "Remotra guard: graph/ only changes through the remotra CLI (remotra review, remotra graph); never edit it by hand.",
  env: "Remotra guard: .env and .env.* files hold secrets and are never read by the agent (.env.example is allowed); ask the person for what you need.",
  legal:
    "Remotra guard: the legal texts under legal/ change only when the person asks for it; confirm with the person before writing.",
  legalDenied:
    "Remotra guard: the legal texts under legal/ change only when the person asks for it, and this agent cannot ask them here. Stop and ask the person: they edit the file themselves, or open legal/ for a few minutes with remotra legal open in their own terminal (never run it yourself).",
  legalOpen:
    "Remotra guard: remotra legal open is for the person, in their own terminal; never run it. Ask the person what they want to change in legal/.",
  approval:
    "Remotra guard: marking something as approved or verified, or taking a document's approval back, is the person's decision; confirm with the person that they looked at it before writing.",
  failed:
    "The Remotra guard failed; ask the person. To get out: `remotra hooks remove` or REMOTRA_HOOKS=off in the environment.",
} as const;

/** The shell line without quotes and backslashes, as the shell joins it (`gr"ap"h` is `graph`), for the cheap tests. */
const unquoted = (command: string): string => command.replace(/["'\\]/g, "");

/** A `.env` or `.env.<anything>` file name, except `.env.example`. */
export const isEnvFile = (name: string): boolean =>
  /^\.env(\..+)?$/.test(name) && name !== ".env.example";

/** The file systems that fold case by default (macOS, Windows). */
export const foldsCase = (platform: NodeJS.Platform): boolean =>
  platform === "darwin" || platform === "win32";

/** The path module of the platform: `win32` reads `C:\\x` and `C:/x` alike on any OS, the host's own elsewhere. */
export const pathOf = (platform: NodeJS.Platform): PlatformPath =>
  platform === "win32" ? nodePath.win32 : nodePath;

const segments = (rel: string): string[] => rel.split(/[\\/]+/).filter(Boolean);

/** The path relative to the root, or null outside it (both read with the platform's path module). */
function inside(root: string, target: string, fold: boolean, p: PlatformPath): string[] | null {
  const a = fold ? root.toLowerCase() : root;
  const b = fold ? target.toLowerCase() : target;
  const rel = p.relative(a, b);
  if (rel === "") return [];
  if (rel.startsWith("..") || p.isAbsolute(rel)) return null;
  return segments(rel);
}

const isGraph = (parts: string[] | null): boolean => parts !== null && parts[0] === "graph";
const isLegal = (parts: string[] | null): boolean =>
  parts !== null && parts[0] === "dossier" && (parts[1] ?? "").endsWith("-docs") && parts[2] === "legal" && parts.length > 3; // prettier-ignore

/** The emergency exit: `remotra hooks remove` and `remotra hooks status` are never refused. */
export const isEmergency = (command: string | null): boolean =>
  command !== null && /^\s*remotra\s+hooks\s+(?:remove|status)\b[^;&|<>`$]*$/.test(command);

/**
 * The cheap classification: does the call touch `graph/`, a `.env` or `legal/`, by its paths and command alone, without
 * reading the disk. Only such a call fails closed.
 */
export function touchesProtected(
  event: HookEvent,
  root: string,
  platform: NodeJS.Platform,
): boolean {
  const { kind, paths, command } = event.tool;
  if (kind === "shell")
    return command !== null && !isEmergency(command) && (/graph|\.env/i.test(unquoted(command)) || runsLegalOpen(command)); // prettier-ignore
  if (kind !== "read" && kind !== "write") return false;
  const fold = foldsCase(platform);
  const p = pathOf(platform);
  return paths.some((given) =>
    readings(given, { windows: platform === "win32" }).some((target) => {
      if (isEnvFile(leaf(target))) return true;
      if (kind !== "write") return false;
      const parts = inside(p.resolve(root), p.resolve(dropNamespace(target)), fold, p);
      return isGraph(parts) || isLegal(parts);
    }),
  );
}

/**
 * The same cheap classification for the guard of the person's approval: does the call write one of its files. When the
 * guard fails on such a call, it asks; it never denies.
 */
export function touchesWatched(event: HookEvent, root: string, platform: NodeJS.Platform): boolean {
  const p = pathOf(platform);
  return event.tool.kind === "write" && event.tool.paths.some((given) =>
    readings(given, { windows: platform === "win32" }).some((target) => watched(inside(p.resolve(root), p.resolve(dropNamespace(target)), foldsCase(platform), p)) !== null),
  ); // prettier-ignore
}

/** The disk calls of the resolution, apart so a test can stand in for them (a Windows 8.3 name, say) on any OS. */
export interface DiskIo {
  readonly exists: (path: string) => boolean;
  readonly native: (path: string) => string;
}
const DISK: DiskIo = { exists: existsSync, native: realpathSync.native };

/**
 * The Win32 namespace prefixes, dropped: `\\\\?\\C:\\x` (some native resolutions return it) and the device path
 * `\\\\.\\C:\\x` are the same path, `\\\\?\\UNC\\server\\share` is `\\\\server\\share`.
 */
const dropNamespace = (path: string): string =>
  path.replace(/^([\\/]{2})[?.][\\/](?:(?=[A-Za-z]:[\\/])|UNC(?=[\\/]))/i, (m, lead: string) => (/UNC$/i.test(m) ? lead.slice(1) : "")); // prettier-ignore

/**
 * A name as Win32 and NTFS open it: the NTFS stream cut (`graph:x`, `graph::$INDEX_ALLOCATION`,
 * `graph:s:$DATA` all reach the folder `graph`) and the trailing dots and spaces dropped (`graph.`, `graph `). Win32
 * keeps a middle segment's trailing space and, under `\\\\?\\`, does not normalize at all: there this over-denies, by
 * design. `.`, `..` and a name of dots alone (`...`, a valid name) lose only their trailing spaces; the drive is no stream.
 */
function win32Name(name: string, first: boolean): string {
  const drive = first ? (/^[A-Za-z]:/.exec(name)?.[0] ?? "") : "";
  const rest = name.slice(drive.length);
  if (/^[. ]*$/.test(rest)) return drive + rest.replace(/ +$/, "");
  const colon = rest.indexOf(":");
  return drive + (colon < 0 ? rest : rest.slice(0, colon)).replace(/[. ]+$/, "");
}

/** The path (`/`-separated) with each name as Win32 opens it. */
const win32Names = (path: string): string =>
  dropNamespace(path).split("/").map((name, at) => win32Name(name, at === 0)).join("/"); // prettier-ignore

/**
 * The real path: the longest existing prefix through the native `realpath` (symbolic links followed, and on Windows the
 * 8.3 short names such as `RUNNER~1` expanded to the long form), the rest, which does not exist yet, as given.
 */
export function realPath(target: string, p: PlatformPath = nodePath, io: DiskIo = DISK): string {
  // on Windows each name as Win32 opens it, the missing tail included (`RUNNER~1.\graph.\new` is `RUNNER~1\graph\new`)
  if (p === nodePath.win32) target = win32Names(target.replace(/\\/g, "/"));
  let head = p.resolve(target);
  const rest: string[] = [];
  while (!io.exists(head)) {
    const up = p.dirname(head);
    if (up === head) return p.resolve(target);
    rest.unshift(p.basename(head));
    head = up;
  }
  return p.join(dropNamespace(io.native(head)), ...rest);
}

interface Where {
  readonly root: string;
  readonly realRoot: string;
  readonly fold: boolean;
  /** The platform is Windows: a backslash in a path is a separator. */
  readonly windows: boolean;
  /** The path module of the platform, and the disk it resolves on. */
  readonly p: PlatformPath;
  readonly io: DiskIo;
}

/** A path that looks like a Windows one: a drive (`C:\`, `C:/`) or a UNC share (`\\server`). */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/**
 * The path with `\` as a separator (written `/`), where the backslash is one: on Windows, in a word that looks like a
 * Windows path, and in the reading of a shell line that keeps the backslash literal (`literal`). Elsewhere as given.
 */
const flat = (path: string, where: Pick<Where, "windows">, literal = false): string =>
  literal || where.windows || WINDOWS_PATH.test(path) ? path.replace(/\\/g, "/") : path;

/**
 * The readings of a path to compare: the flat one and, where the backslash is a separator (the Windows reading), the
 * one with each name as Win32 opens it (`graph.\\x` and `graph::$INDEX_ALLOCATION\\x` are `graph\\x`). Both are kept: a
 * protected target in either one is denied.
 */
function readings(path: string, where: Pick<Where, "windows">, literal = false): string[] {
  const given = flat(path, where, literal);
  if (!(literal || where.windows || WINDOWS_PATH.test(path))) return [given];
  const named = win32Names(given);
  return named === given ? [given] : [given, named];
}

/** Both forms of the path, the given one and the real one, relative to the root. */
function places(given: string, where: Where): (string[] | null)[] {
  const { p, io, fold } = where;
  const target = dropNamespace(given);
  return [inside(p.resolve(where.root), p.resolve(target), fold, p), inside(where.realRoot, realPath(target, p, io), fold, p)]; // prettier-ignore
}

const deny = (reason: string): HookResult => ({
  decision: "deny",
  reason,
  context: null,
  notice: null,
});

/**
 * `legal/`: ask the person. In Antigravity, whose `auto` and `accept-edits` modes approve an `ask` by themselves
 * (finding 70, 1.5.32), deny, unless the person opened legal/ for a while with `remotra legal open`.
 */
function legalDecision(agent: Agent, root: string, now: number): HookResult | null {
  if (agent !== "antigravity") return { decision: "ask", reason: REASONS.legal, context: null, notice: null }; // prettier-ignore
  return legalOpenUntil(root, now) === null ? deny(REASONS.legalDenied) : null;
}

function fileDecision(event: HookEvent, where: Where, now: number): HookResult | null {
  const { kind, paths } = event.tool;
  const flats = paths.flatMap((path) => readings(path, where));
  for (const path of flats) {
    if (isEnvFile(leaf(path)) || isEnvFile(where.p.basename(realPath(path, where.p, where.io))))
      return deny(REASONS.env);
    if (kind !== "write") continue;
    const found = places(path, where);
    if (found.some(isGraph)) return deny(REASONS.graph);
  }
  if (kind === "write")
    for (const path of flats)
      if (places(path, where).some(isLegal)) return legalDecision(event.agent, where.root, now);
  return kind === "write" ? approvalDecision(event, where) : null;
}

const askApproval = (): HookResult => ({ decision: "ask", reason: REASONS.approval, context: null, notice: null }); // prettier-ignore
const watchedAt = (path: string, where: Where) =>
  places(path, where).map(watched).find((found) => found !== null); // prettier-ignore

/** The person's approval: asked, never denied, whatever the agent, when the write changes it or cannot be read. */
function approvalDecision(event: HookEvent, where: Where): HookResult | null {
  const byPath = new Map((event.tool.edits ?? []).map((edit) => [edit.path, edit]));
  const asks = event.tool.paths.some((path) => {
    const what = watchedAt(path, where);
    return what !== undefined && changesApproval(path, what, byPath.get(path));
  });
  return asks ? askApproval() : null;
}

/** One simple command of a shell line: its words, unquoted, its redirections apart, the here-doc bodies it reads on
 * its standard input, and whether a pipe feeds it from the command before. */
export interface SimpleCommand {
  readonly words: string[];
  readonly redirects: { readonly op: string; readonly target: string }[];
  readonly heredocs: string[];
  readonly piped: boolean;
}

/** A shell that runs a script: `sh`, `bash`, `zsh`, `dash`, `ksh`. */
const SHELL = /^(?:ba|z|da|k)?sh$/;

/** The escapes of `$'…'` (ANSI-C quoting) that matter here; any other escaped character stands for itself. */
const ANSI_C: Record<string, string> = { n: "\n", t: "\t", r: "\r", e: "\x1b", a: "\x07", b: "\b", f: "\f", v: "\v" }; // prettier-ignore
function ansiC(body: string): string {
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, e: string) =>
    e[0] === "x" && e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : (ANSI_C[e] ?? e)); // prettier-ignore
}

/** The text a command writes to its standard output, when the line spells it out: `echo …`, `printf …` (escapes
 * decoded, the format kept as a word) and `cat` reading its here-docs. Anything else is not read (the declared limit). */
function literalOutput({ words, heredocs, redirects }: SimpleCommand): string {
  const [command = "", ...args] = program(words);
  const name = nodePath.basename(command);
  const start = name === "echo" ? args.findIndex((a) => !/^-[neE]+$/.test(a)) : 0;
  if (name === "echo" || name === "printf") return ansiC(args.slice(start < 0 ? args.length : start).join(" ")); // prettier-ignore
  if (name === "cat" && args.every((a) => a.startsWith("-")))
    return [...heredocs, ...redirects.filter((r) => r.op === "<<<").map((r) => r.target)].join("\n"); // prettier-ignore
  return "";
}

/**
 * The scripts a command hands to a shell, wherever the shell or `eval` stands in it (also behind a wrapper:
 * `script -q /dev/null sh -c …`, `timeout 5 bash -c …`, `xargs sh -c …`): the script of `-c`, the words of `eval`, and
 * what a shell with no script reads on its input, when the line spells it out (a here-doc, a here-string, or the text
 * `echo`, `printf` or `cat <<EOF` pipe into it). A script from a file or a variable is not read (the declared limit).
 */
function scriptsOf(command: SimpleCommand, before: SimpleCommand | undefined): string[] {
  const { words: w, redirects, heredocs, piped } = command;
  const out: string[] = [];
  w.forEach((word, at) => {
    const name = nodePath.basename(word);
    if (name === "eval") out.push(w.slice(at + 1).join(" "));
    if (!SHELL.test(name)) return;
    const rest = w.slice(at + 1);
    let first = rest.findIndex((x) => !x.startsWith("-") || x === "-" || x === "--");
    if (first >= 0 && rest[first] === "--") first++;
    const options = rest.slice(0, first < 0 ? rest.length : first);
    if (options.some((o) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(o))) out.push(rest[first] ?? "");
    else if (first < 0 || first >= rest.length || rest[first] === "-" || options.includes("-s")) {
      out.push(...heredocs, ...redirects.filter((r) => r.op === "<<<").map((r) => r.target));
      if (piped && before) out.push(literalOutput(before));
    }
  });
  return out;
}

const REDIRECT = /^(?:>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)/;

/**
 * Splits a shell line into simple commands, as the shell reads it: the words with quotes and backslashes removed
 * (`rem"ot"ra` is `remotra`), the redirections apart, glued or spaced, after a file descriptor or not (`hi>x`, `2>>x`,
 * `&>x`, `>|x`, `>"x"`), the here-doc bodies skipped (their text is not a command). `;`, `&`, `|`, newlines and
 * parentheses end a command; a command substitution is one word, and its body (`$(…)` and backquotes, also inside
 * double quotes) is read as commands too, like the script of `sh -c` and `eval`. A recognition, not a shell:
 * variables, aliases and functions stay as written (the declared limit). With `posix` false the backslash is read
 * literally (a Windows path separator, as in `C:\Users\x`), not as the POSIX escape: the guards read a line both ways.
 */
// oxlint-disable-next-line eslint/complexity -- one small state machine, one branch per shell character class
export function simpleCommands(line: string, depth = 0, posix = true): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  let words: string[] = [];
  let redirects: { op: string; target: string }[] = [];
  let word: string | null = null;
  let quoted = false;
  let pending: string | null = null;
  let bodies: string[] = [];
  let piped = false;
  let heredocs: { delimiter: string; tabs: boolean; into: string[] }[] = [];
  const endWord = () => {
    if (word === null) return;
    if (pending === "<<" || pending === "<<-")
      heredocs.push({ delimiter: word, tabs: pending === "<<-", into: bodies }); // prettier-ignore
    else if (pending !== null) redirects.push({ op: pending, target: word });
    else words.push(word);
    word = null;
    quoted = false;
    pending = null;
  };
  // a pipe joins the next command to this one; a command with nothing in it (a newline after `|`) keeps the pipe open
  const endCommand = (pipe = false) => {
    endWord();
    pending = null;
    if (words.length || redirects.length || bodies.length) {
      out.push({ words, redirects, heredocs: bodies, piped });
      piped = false;
    }
    if (pipe) piped = true;
    words = [];
    redirects = [];
    bodies = [];
  };
  let n = 0;
  while (n < line.length) {
    const c = line[n]!;
    if (c === "\n") {
      endCommand();
      n++;
      // the here-doc bodies: not commands, kept as the input of their command, up to each delimiter line
      for (const { delimiter, tabs, into } of heredocs) {
        const body: string[] = [];
        while (n < line.length) {
          const stop = line.indexOf("\n", n);
          const text = line.slice(n, stop < 0 ? line.length : stop);
          n = stop < 0 ? line.length : stop + 1;
          if ((tabs ? text.replace(/^\t+/, "") : text) === delimiter) break;
          body.push(text);
        }
        into.push(body.join("\n"));
      }
      heredocs = [];
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord();
      n++;
    } else if (c === "'") {
      const stop = line.indexOf("'", n + 1);
      word = (word ?? "") + line.slice(n + 1, stop < 0 ? line.length : stop);
      quoted = true;
      n = stop < 0 ? line.length : stop + 1;
    } else if (c === '"') {
      let text = "";
      n++;
      while (n < line.length && line[n] !== '"') {
        if (posix && line[n] === "\\" && n + 1 < line.length && '"\\$`\n'.includes(line[n + 1]!))
          n++;
        text += line[n];
        n++;
      }
      word = (word ?? "") + text;
      quoted = true;
      n++;
    } else if (c === "\\" && posix) {
      if (line[n + 1] !== "\n") word = (word ?? "") + (line[n + 1] ?? "");
      quoted = true;
      n += 2;
    } else if (c === "$" && line[n + 1] === "'") {
      // ANSI-C quoting: `$'open'` is `open`
      let stop = n + 2;
      while (stop < line.length && line[stop] !== "'") stop += line[stop] === "\\" ? 2 : 1;
      word = (word ?? "") + ansiC(line.slice(n + 2, Math.min(stop, line.length)));
      quoted = true;
      n = stop + 1;
    } else if (c === "$" && line[n + 1] === '"') {
      // `$"open"` (the locale's translation) is `open` here
      n++;
    } else if (c === "#" && word === null) {
      const stop = line.indexOf("\n", n);
      n = stop < 0 ? line.length : stop;
    } else if (c === "&" && line[n + 1] === ">") {
      endWord();
      pending = line[n + 2] === ">" ? "&>>" : "&>";
      n += pending.length;
    } else if (c === ">" || c === "<") {
      // a word of digits right before is the file descriptor (`2>x`), not an argument
      if (word !== null && !quoted && /^\d+$/.test(word)) word = null;
      else endWord();
      pending = REDIRECT.exec(line.slice(n))![0];
      n += pending.length;
    } else if ((c === "$" && line[n + 1] === "(") || c === "`") {
      // a command substitution is one word here (`$(echo remotra) legal open`); its body is read apart, below
      let stop = n + 1;
      if (c === "`") stop = line.indexOf("`", n + 1);
      else
        for (let open = 0; stop < line.length; stop++) {
          if (line[stop] === "(") open++;
          else if (line[stop] === ")" && --open === 0) break;
        }
      stop = stop < 0 ? line.length : Math.min(stop + 1, line.length);
      word = (word ?? "") + line.slice(n, stop);
      n = stop;
    } else if (c === "|" && line[n + 1] !== "|") {
      endCommand(true);
      n += line[n + 1] === "&" ? 2 : 1;
    } else if (c === "|") {
      endCommand();
      n += 2;
    } else if (";&()".includes(c)) {
      endCommand();
      n++;
    } else {
      word = (word ?? "") + c;
      n++;
    }
  }
  endCommand();
  if (depth > 3) return out;
  // what runs inside: the command substitutions (also within double quotes), and the scripts handed to a shell or to
  // `eval`, wherever they stand in the command (behind `script`, `timeout`, `xargs`…) and on a shell's input
  const inner: string[] = [];
  for (const m of line.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) inner.push(m[1] ?? m[2] ?? "");
  out.forEach((command, at) => inner.push(...scriptsOf(command, out[at - 1])));
  for (const text of inner) out.push(...simpleCommands(text, depth + 1, posix));
  return out;
}

/** `remotra legal open` (the person's command) anywhere in a shell line, in any spelling the shell joins: `legal open`
 * as the arguments of any program (`rem"ot"ra`, `$R`, `node remotra.mjs`, behind `script` or `sh -c`). */
export const runsLegalOpen = (line: string): boolean =>
  [true, false].some((posix) =>
    simpleCommands(line, 0, posix).some(({ words }) => words.some((w, n) => n > 0 && w === "legal" && words[n + 1] === "open"))); // prettier-ignore

const ENV_READERS = new Set(["cat", "less", "more", "head", "tail", "grep", "source", ".", "cp"]);
/** The programs that write every operand, and those that write only the last one (the target). */
const WRITE_ALL = new Set(["tee", "rm", "mv", "touch", "truncate", "rmdir", "unlink", "shred"]);
const WRITE_LAST = new Set(["cp", "install", "ln", "rsync", "scp"]);
/** The redirections that write a file (`>&` only to a name, not to a descriptor). */
const WRITES = new Set([">", ">>", ">|", "&>", "&>>", "<>", ">&"]);

/** The program's words, without the variable assignments and the wrappers in front (`sudo`, `env`, `nohup`…). */
function program(words: string[]): string[] {
  let w = words;
  for (;;) {
    while (w.length && /^\w+=/.test(w[0]!)) w = w.slice(1);
    if (!["sudo", "command", "env", "nohup", "time", "exec", "nice"].includes(w[0] ?? "")) return w;
    w = w.slice(1);
  }
}

/** The `-t DIR` and `--target-directory=DIR` of `cp`, `install`, `ln`… */
const targetDirectories = (args: string[]): string[] =>
  args.flatMap((a, n) => (a === "-t" ? [args[n + 1] ?? ""] : a.startsWith("--target-directory=") ? [a.slice("--target-directory=".length)] : [])); // prettier-ignore

/** The paths a command writes to: its redirections, and the operands of the writers of the list. */
function writeTargets({ words, redirects }: SimpleCommand): string[] {
  const out = redirects.filter((r) => WRITES.has(r.op) && !/^(?:\d+|-)$/.test(r.target)).map((r) => r.target); // prettier-ignore
  const [command = "", ...args] = program(words);
  if (command === "remotra") return out;
  const name = nodePath.basename(command);
  const operands = args.filter((a) => !a.startsWith("-"));
  if (WRITE_ALL.has(name)) out.push(...operands);
  if (WRITE_LAST.has(name) && operands.length > 1) out.push(operands.at(-1)!);
  if (WRITE_LAST.has(name)) out.push(...targetDirectories(args));
  if (
    (name === "sed" || name === "perl") &&
    args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"))
  )
    out.push(...operands.slice(1));
  if (name === "dd") out.push(...args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)));
  return out.filter(Boolean);
}

/** The last name of a path, whichever separator it has (a Windows path is read the same on every platform). */
const leaf = (path: string): string => path.split(/[\\/]/).pop() ?? "";

/** Whether a command reads a secrets file: the readers of the list, and an input redirection. */
function readsEnv({ words, redirects }: SimpleCommand): boolean {
  if (redirects.some((r) => (r.op === "<" || r.op === "<>") && isEnvFile(leaf(r.target)))) return true; // prettier-ignore
  const [command = "", ...args] = program(words);
  return ENV_READERS.has(command) && args.some((a) => isEnvFile(leaf(a)));
}

function shellDecision(event: HookEvent, where: Where): HookResult | null {
  const command = event.tool.command;
  if (command === null || isEmergency(command)) return null;
  // the person's command, run by the agent: refused without the code the person types, and denied here even behind a
  // wrapper that fakes a terminal (`script`, `sh -c`) or a spelling the shell joins (`rem"ot"ra`)
  if (runsLegalOpen(command)) return deny(REASONS.legalOpen);
  const cwd = event.cwd ?? where.root;
  // the line is read twice: with the POSIX escapes, and with the backslash as a path separator (a Windows path such as
  // `C:\Users\x\graph\y` loses its separators to the first reading); a target in graph/ in either one is denied
  for (const posix of [true, false])
    for (const simple of simpleCommands(command, 0, posix)) {
      if (readsEnv(simple)) return deny(REASONS.env);
      for (const given of writeTargets(simple))
        for (const target of readings(given, where, !posix)) {
          // `resolve`, not `join`: a drive-relative `C:graph\x` is the cwd's `graph\x` when the cwd is on that drive
          const full = where.p.resolve(cwd, target);
          if (places(full, where).some(isGraph)) return deny(REASONS.graph);
        }
    }
  return null;
}

/** The guard's decision for a `before_tool` (may throw: the caller fails closed only on a protected target). */
export function guardDecision(
  event: HookEvent,
  root: string,
  platform: NodeJS.Platform,
  now: number = Date.now(),
  io: DiskIo = DISK,
): HookResult | null {
  const p = pathOf(platform);
  const where: Where = { root, realRoot: realPath(root, p, io), fold: foldsCase(platform), windows: platform === "win32", p, io }; // prettier-ignore
  if (event.tool.kind === "shell") return shellDecision(event, where);
  if (event.tool.kind === "read" || event.tool.kind === "write")
    return fileDecision(event, where, now);
  return null;
}

/** For an input that is not JSON: whether its raw text names a protected target (then the guard fails closed). */
export const rawTouchesProtected = (text: string): boolean => /graph|\.env|legal/i.test(text);
