// The files that hold the hooks of a project: what this CLI would write in each, and whether one is current, came from
// another version of the CLI or was changed by hand. `hooks status` and the notice of old hooks both go by this.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ADAPTER_FILES,
  gitHookScript,
  mergeAntigravity,
  mergeClaudeLike,
  mergeOpenCodeConfig,
  openCodePlugin,
} from "./adapters.ts";
import { AGENTS, type Agent } from "./codecs.ts";
import { CLI_VERSION } from "../version.ts";
import { HOOK_MARK } from "./loader.ts";
import { runGit } from "../program.ts";
import { type Group, INSTALL_FILE, type InstallRecord, readInstall } from "./state.ts";

export const sha256 = (data: string | Buffer): string =>
  createHash("sha256").update(data).digest("hex");

export const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** Whether Git tracks a file of the local state: it came with the project, or is about to go with it. */
export const tracked = (root: string, file: string): boolean =>
  runGit(["ls-files", "--error-unmatch", file.split("\\").join("/")], { cwd: root }).status === 0;

/** The record of an install made on this machine. One that Git tracks came with the project: someone else chose the
 * groups in it, and it says of a hook what they wanted it to say, so it stands for nothing here. */
export function recordHere(root: string): InstallRecord | null {
  const record = readInstall(root);
  return record && !tracked(root, INSTALL_FILE) ? record : null;
}

const withLf = (text: string): string => text.replaceAll("\r\n", "\n");
const withCrlf = (text: string): string => withLf(text).replaceAll("\n", "\r\n");
/** The text with the line endings of the file it is for: Git for Windows checks a project's files out with `\r\n`. */
const endingsOf = (current: string | null, text: string): string =>
  current !== null && current.includes("\n") && current === withCrlf(current) ? withCrlf(text) : text; // prettier-ignore

/** Whether two texts of an adapter differ in nothing but their line endings: Git gives them, and an agent reads both. Not
 * for a Git hook, which the shell does not run with `\r\n`. */
export const sameAdapter = (one: string | null, other: string | null): boolean =>
  one !== null && other !== null && withLf(one) === withLf(other);

/** Whether an adapter is the text of this digest, whichever line endings Git gave it since. */
export const isAdapterOf = (digest: string | undefined, text: string): boolean =>
  digest !== undefined && [text, withLf(text), withCrlf(text)].some((one) => sha256(one) === digest); // prettier-ignore

const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

type Json = Record<string, unknown>;

/** The bytes an agent's adapter file would have with these groups, or null when the current file is not JSON. */
export function adapterContent(
  agent: Agent,
  file: string,
  current: string | null,
  groups: ReadonlySet<Group>,
): string | null {
  // prettier-ignore
  if (file.endsWith(".js")) return endingsOf(current, openCodePlugin(groups));
  let json: Json = {};
  if (current !== null) {
    try {
      const parsed = JSON.parse(current) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
      json = parsed as Json;
    } catch {
      return null;
    }
  }
  const merged =
    agent === "antigravity"
      ? mergeAntigravity(json, groups)
      : agent === "opencode"
        ? mergeOpenCodeConfig(json, groups)
        : mergeClaudeLike(agent, json, groups);
  return endingsOf(current, pretty(merged));
}

/** The groups present in an agent's adapter, read from the marked entries (the commit's adapters on a new machine). */
export function groupsInAdapter(root: string, agent: Agent): Set<Group> {
  const found = new Set<Group>();
  for (const file of ADAPTER_FILES[agent]) {
    const text = readText(join(root, file));
    if (text === null || !text.includes(HOOK_MARK)) continue;
    if (/session_start/.test(text)) found.add("context");
    if (/turn_start/.test(text)) found.add("turn");
    if (/before_tool/.test(text)) found.add("guards");
    if (/after_tool/.test(text)) found.add("sync");
  }
  return found;
}

/**
 * The loaders of the published versions, by digest: a version that changes the loader adds the one before it here. Known
 * and not guessed, because a loader that is none of these was changed by someone, and calling it old would hide that.
 */
const PUBLISHED_LOADERS: ReadonlySet<string> = new Set([
  "a29a1f6f7f8ca7b1cfa24d46e1ba37757015792616284190faf84f5a207df482", // 0.3.5 to 0.3.7
]);
const A_LOADER = /try\{if\(process\.env\.REMOTRA_HOOKS[^"\\]*/g; // no loader has a double quote or a backslash

/** Whether any hook in the text runs the loader of an earlier version, alone or beside the current one: a merge may leave
 * both, and the old one still runs. */
const hasOlderLoader = (text: string): boolean =>
  (text.match(A_LOADER) ?? []).some((loader) => PUBLISHED_LOADERS.has(sha256(loader)));

export type HookFileState = "current" | "outdated" | "changed";

type InstalledAgent = InstallRecord["agents"][number];

/** Whether a later CLI than this one made the install: its files are not old, and installing here would set them back. */
const byLaterCli = (installed: InstalledAgent | undefined): boolean =>
  CLI_VERSION.localeCompare(installed?.cli_version ?? "0", "en", { numeric: true }) < 0;

/**
 * How a file with a hook of the Remotra stands. An older loader counts as outdated even in a file the person changed:
 * what a version corrected in it is still missing there. Otherwise, a file as an install left it is outdated when this CLI
 * would write something else, unless a later one wrote it; any other difference was made by hand. `madeHere` says whether
 * the record is of this machine, and is asked only when the answer depends on it: the question goes to Git.
 */
function stateOf(
  file: string,
  text: string,
  expected: string | null,
  installed: InstalledAgent | undefined,
  madeHere: () => boolean,
): HookFileState {
  if (hasOlderLoader(text)) return "outdated";
  const adapter = installed?.agent !== "git" && !text.startsWith("#!");
  if (text === expected || (adapter && sameAdapter(text, expected))) return "current";
  const recorded = installed?.files.find((f) => f.path === file)?.after_sha256;
  const asLeft = adapter ? isAdapterOf(recorded, text) : recorded === sha256(text);
  if (!asLeft || !madeHere()) return "changed";
  return byLaterCli(installed) ? "current" : "outdated";
}

/** The files of an agent that hold a hook, or that the install recorded, each with how it stands. */
export function agentFiles(
  root: string,
  agent: Agent,
  record: InstallRecord | null,
  madeHere: () => boolean = () => true,
): { file: string; state: HookFileState }[] {
  const installed = record?.agents.find((a) => a.agent === agent);
  const groups = new Set<Group>(installed?.groups ?? groupsInAdapter(root, agent));
  return ADAPTER_FILES[agent].flatMap((file) => {
    const text = readText(join(root, file));
    const known = installed?.files.some((f) => f.path === file) ?? false;
    if (text === null || (!known && !text.includes(HOOK_MARK))) return [];
    return [{ file, state: stateOf(file, text, adapterContent(agent, file, text, groups), installed, madeHere) }]; // prettier-ignore
  });
}

/** The Git hooks of the Remotra in the folder, each with how it stands; one of the person's own is not in the list. */
export function gitFiles(
  root: string,
  files: readonly string[],
  record: InstallRecord | null,
  madeHere: () => boolean = () => true,
): { file: string; state: HookFileState }[] {
  const installed = record?.agents.find((a) => a.agent === "git");
  return files.flatMap((file) => {
    const text = readText(join(root, file));
    if (text === null || !text.includes(HOOK_MARK)) return [];
    const expected = gitHookScript(basename(file) as "pre-commit" | "pre-push");
    return [{ file, state: stateOf(file, text, expected, installed, madeHere) }]; // prettier-ignore
  });
}

/** Every agent's files that came from another version of the CLI. */
export const outdatedAgentFiles = (root: string, record: InstallRecord | null, madeHere: () => boolean): string[] =>
  AGENTS.flatMap((agent) => agentFiles(root, agent, record, madeHere)).filter((f) => f.state === "outdated").map((f) => f.file); // prettier-ignore
