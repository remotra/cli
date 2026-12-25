// `remotra hooks plan | install | status | remove | rules`. Nothing is
// written without `--consent <groups>` (the agent mediates; the person says yes to the plan it
// shows). The install repeats without change, merges without erasing, records the bytes before it and `remove` returns
// them. Nothing is written outside the project folder.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { ADAPTER_FILES, GROUP_PURPOSE, gitHookScript, hasMark, nativeRules } from "./adapters.ts";
import {
  HOOK_MARK,
  gitHookFiles,
  gitHooks,
  gitHooksFolder,
  gitState,
  hooksOutdated,
  insideProject,
  isThisCli,
} from "./attention.ts";
import { AGENTS, type Agent, isAgent } from "./codecs.ts";
import {
  type HookFileState,
  adapterContent,
  agentFiles,
  gitFiles,
  groupsInAdapter,
  readText,
  recordHere,
  isAdapterOf,
  sameAdapter,
  sha256,
  tracked,
} from "./files.ts";
import {
  GROUPS,
  type Group,
  INSTALL_FILE,
  type InstallRecord,
  type InstalledFile,
  LAUNCH_FILE,
  readInstall,
  readLaunch,
  readMarks,
  writeJsonFile,
} from "./state.ts";
import { OutsideProject, removeInside, staysInside, writeInside } from "../inside.ts";
import { runGit } from "../program.ts";
import { requireState } from "../state.ts";
import { CLI_VERSION } from "../version.ts";

export interface PlannedFile {
  readonly path: string;
  readonly agent: Agent | "git";
  readonly action: "create" | "update" | "unchanged" | "skipped";
  /** Why a file is skipped (a foreign Git hook, a `core.hooksPath` elsewhere, no repository, an unreadable file). */
  readonly reason?: string;
  readonly content?: string;
}

/**
 * Where a file of the install may be written: inside the project or, for a Git hook, inside the folder Git keeps for
 * the repository (a worktree's and a parent repository's are not in the project); null when it leads anywhere else.
 */
function place(
  root: string,
  agent: Agent | "git",
  file: string,
): { base: string; rel: string } | null {
  const own = { base: root, rel: file };
  if (agent !== "git") return staysInside(root, file) ? own : null;
  const found = gitHooks(root);
  const hooks = found?.own ? found.folder : null;
  const name = basename(file);
  const full = isAbsolute(file) ? file : join(root, file);
  if (hooks === null || relative(full, join(hooks, name)) !== "") return null;
  const kept = { base: dirname(hooks), rel: join(basename(hooks), name) };
  if (staysInside(kept.base, kept.rel)) return kept;
  return !isAbsolute(file) && staysInside(root, file) ? own : null;
}

/** The Git hooks folder to use, or why not: no repository, or a local `core.hooksPath` pointing elsewhere. */
function gitTarget(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): { folder: string } | { reason: string } {
  // prettier-ignore
  if (gitState(root, env, process.platform) !== "repository") return { reason: "no_repository" };
  const configured = runGit(["config", "--local", "--get", "core.hooksPath"], { cwd: root, env }); // prettier-ignore
  if (configured.status === 0 && configured.stdout.trim())
    return { reason: "hooks_path_elsewhere" };
  const folder = gitHooksFolder(root);
  return folder ? { folder } : { reason: "no_repository" };
}

/** What `install` would write for these agents and groups: the plan is exactly the install's diff. */
export function plan(
  root: string,
  agents: readonly Agent[],
  groups: ReadonlySet<Group>,
  env: Readonly<Record<string, string | undefined>>,
): PlannedFile[] {
  // prettier-ignore
  const out: PlannedFile[] = [];
  for (const agent of agents)
    for (const file of ADAPTER_FILES[agent]) {
      if (place(root, agent, file) === null) {
        out.push({ path: file, agent, action: "skipped", reason: "outside_project" });
        continue;
      }
      const current = readText(join(root, file));
      const content = adapterContent(agent, file, current, groups);
      if (content === null) out.push({ path: file, agent, action: "skipped", reason: "not_json" });
      else out.push({ path: file, agent, action: current === null ? "create" : sameAdapter(current, content) ? "unchanged" : "update", content }); // prettier-ignore
    }
  if (groups.has("git")) {
    const target = gitTarget(root, env);
    for (const name of ["pre-commit", "pre-push"] as const) {
      if ("reason" in target) {
        out.push({
          path: `.git/hooks/${name}`,
          agent: "git",
          action: "skipped",
          reason: target.reason,
        });
        continue;
      }
      const path = join(target.folder, name);
      const rel = relative(root, path).split("\\").join("/");
      if (place(root, "git", rel) === null) {
        out.push({ path: rel, agent: "git", action: "skipped", reason: "outside_project" });
        continue;
      }
      const current = readText(path);
      const content = gitHookScript(name);
      if (current !== null && !current.includes(HOOK_MARK)) out.push({ path: rel, agent: "git", action: "skipped", reason: "foreign_hook" }); // prettier-ignore
      else out.push({ path: rel, agent: "git", action: current === null ? "create" : current === content ? "unchanged" : "update", content }); // prettier-ignore
    }
  }
  return out;
}

export interface InstallOptions {
  readonly agents: readonly Agent[];
  readonly groups: ReadonlySet<Group>;
  /** The real path of the running CLI, recorded in `launch.json`; refused inside the project root. */
  readonly cliPath: string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Writes the plan. Rerunning it changes no byte; the record keeps the bytes from before the first install. */
export function install(
  root: string,
  options: InstallOptions,
): { files: PlannedFile[]; launch: "written" | "unchanged" | "inside_root" | "missing" } {
  requireState(root); // before the first file: nothing is installed without its record
  const files = plan(root, options.agents, options.groups, options.env);
  const record: InstallRecord = readInstall(root) ?? { agents: [] };
  const previous = new Map(record.agents.flatMap((a) => a.files.map((f) => [`${a.agent}\u0000${f.path}`, f] as const))); // prettier-ignore
  const agents = new Map(record.agents.map((a) => [a.agent, a]));
  for (const agent of [
    ...options.agents,
    ...(options.groups.has("git") ? (["git"] as const) : []),
  ]) {
    const mine = files.filter((f) => f.agent === agent && f.action !== "skipped");
    const recorded: InstalledFile[] = mine.map((f) => {
      const full = isAbsolute(f.path) ? f.path : join(root, f.path);
      const before = previous.get(`${agent}\u0000${f.path}`);
      const current = readText(full);
      if (f.action !== "unchanged") {
        const at = place(root, f.agent, f.path);
        if (at === null) throw new OutsideProject(f.path); // it became a link after the plan
        writeInside(at.base, at.rel, f.content!, { owned: true, ...(f.agent === "git" ? { mode: 0o755 } : {}) }); // prettier-ignore
      }
      if (before) return { ...before, after_sha256: sha256(f.content!) };
      // a file never recorded here that already holds Remotra entries (they came with the clone): what was the
      // person's is the file without them, and a file with nothing else was the Remotra's own
      const whole = agent === "git" || f.path.endsWith(".js"); // wholly the Remotra's when marked
      const marked = current !== null && current.includes(HOOK_MARK);
      const base = marked && !whole ? withoutRemotra(agent as Agent, f.path, current) : current;
      const created = base === null || (marked && (whole || isEmptyJson(base)));
      return { path: f.path, created, before_sha256: created ? null : sha256(base), before_content: created ? null : Buffer.from(base).toString("base64"), after_sha256: sha256(f.content!) }; // prettier-ignore
    });
    const groups =
      agent === "git" ? (["git"] as Group[]) : [...options.groups].filter((g) => g !== "git");
    agents.set(agent, { agent, groups, cli_version: CLI_VERSION, files: recorded });
  }
  writeJsonFile(root, INSTALL_FILE, { agents: [...agents.values()] });
  let launch: "written" | "unchanged" | "inside_root" | "missing" = "missing";
  if (options.cliPath && existsSync(options.cliPath)) {
    const cli = realpathSync.native(options.cliPath);
    if (insideProject(root, cli)) launch = "inside_root";
    else if (!isThisCli(cli))
      launch = "missing"; // a build out of its package: the loader would not run it
    else if (readLaunch(root)?.cli_path === cli) launch = "unchanged";
    else {
      writeJsonFile(root, LAUNCH_FILE, { cli_path: cli });
      launch = "written";
    }
  }
  return { files, launch };
}

/** Takes the Remotra entries out. A file equal to what the install left returns to its bytes from before (or is
 * deleted, if the install created it); a file changed afterwards loses only the marked entries. */
type RemoveResult = "restored" | "deleted" | "stripped";

/** A JSON object with no key left (what a file that held only Remotra entries becomes without them). */
function isEmptyJson(text: string): boolean {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0; // prettier-ignore
  } catch {
    return false;
  }
}

/** An adapter file without the Remotra entries, or null when it is not JSON. */
const withoutRemotra = (agent: Agent, file: string, text: string): string | null =>
  adapterContent(agent, file, text, new Set());

/** A file unchanged since the install: deleted if the Remotra created it, otherwise its bytes from before. */
function restore(
  at: { base: string; rel: string },
  current: string,
  entry: InstalledFile,
): { result: RemoveResult; hand: boolean } | null {
  if (entry.created || entry.before_content === null) return (removeInside(at.base, at.rel), { result: "deleted", hand: false }); // prettier-ignore
  const before = Buffer.from(entry.before_content, "base64");
  if (before.equals(Buffer.from(current))) return null;
  writeInside(at.base, at.rel, before, { owned: true });
  return { result: "restored", hand: false };
}

/** One file: back to its bytes when unchanged since the install, otherwise only the marked entries leave; a file left
 * with nothing of the person's is deleted. `hand` says the file was changed after the install. Only a real change
 * counts: a file already as it should be gives null. */
function removeFile(
  root: string,
  agent: Agent | "git",
  file: string,
  entry: InstalledFile | undefined,
): { result: RemoveResult; hand: boolean } | null {
  // the record is a file of the project too: a path in it that leads elsewhere names nothing the install wrote
  const at = place(root, agent, file);
  const current = at === null ? null : readText(join(at.base, at.rel));
  if (at === null || current === null) return null;
  const deleted = (hand: boolean) => (removeInside(at.base, at.rel), { result: "deleted" as const, hand }); // prettier-ignore
  // a Git hook and the OpenCode plugin are wholly the Remotra's: they leave whole, when marked
  if (agent === "git" || file.endsWith(".js")) return current.includes(HOOK_MARK) ? deleted(false) : null; // prettier-ignore
  if (entry && isAdapterOf(entry.after_sha256, current)) return restore(at, current, entry);
  const stripped = withoutRemotra(agent, file, current);
  if (stripped === null) return null;
  const hand = entry !== undefined;
  // nothing of the person's is left: the file was the Remotra's (created by an install here or in the commit)
  if (isEmptyJson(stripped) && (!entry || entry.created || entry.before_content === null)) return deleted(hand); // prettier-ignore
  if (stripped === current) return null;
  writeInside(at.base, at.rel, stripped, { owned: true });
  return { result: "stripped", hand };
}

/** Takes the Remotra entries out. A file equal to what the install left returns to its bytes from before (or is
 * deleted, if the install created it); a file changed afterwards loses only the marked entries. */
export function remove(
  root: string,
  agents: readonly (Agent | "git")[],
): { path: string; result: RemoveResult; hand: boolean }[] {
  requireState(root);
  const record = readInstall(root) ?? { agents: [] };
  const out: { path: string; result: RemoveResult; hand: boolean }[] = [];
  const recorded = new Map(record.agents.flatMap((a) => a.files.map((f) => [`${a.agent}\u0000${f.path}`, f] as const))); // prettier-ignore
  for (const agent of agents) {
    const paths = agent === "git" ? gitHookPaths(root, record) : ADAPTER_FILES[agent];
    for (const file of paths) {
      const done = removeFile(root, agent, file, recorded.get(`${agent}\u0000${file}`));
      if (done) out.push({ path: file, ...done });
    }
  }
  const left = record.agents.filter((a) => !agents.includes(a.agent as Agent | "git"));
  writeJsonFile(root, INSTALL_FILE, { ...(record.declined_at ? { declined_at: record.declined_at } : {}), agents: left }); // prettier-ignore
  return out;
}

/** The Git hooks to take out: those the record names and the marked ones in the hooks folder (a lost record or an
 * install from another run still leaves in one removal). */
function gitHookPaths(root: string, record: InstallRecord): string[] {
  const paths = new Set(
    record.agents.find((a) => a.agent === "git")?.files.map((f) => f.path) ?? [],
  );
  const folder = gitHooksFolder(root);
  if (folder)
    for (const name of ["pre-commit", "pre-push"])
      paths.add(relative(root, join(folder, name)).split("\\").join("/"));
  return [...paths];
}

/** `outdated`: from another version of the CLI, to install again; `changed`: by hand. */
export type AgentGroupState = "installed" | "absent" | "changed" | "outdated" | "inactive";

/** Whether `launch.json` is tracked by Git: it is of one machine, and in the commit it would choose the CLI of the others.
 * The loader never runs a file of the project it names; `status` says it is there. */
const launchTracked = (root: string): boolean => tracked(root, LAUNCH_FILE);

export interface StatusReport {
  readonly agents: Record<string, Record<Group, AgentGroupState>>;
  readonly git:
    | "installed"
    | "changed"
    | "outdated"
    | "absent"
    | "no_repository"
    | "hooks_path_elsewhere"
    | "foreign_hook";
  readonly launch: "ok" | "missing" | "cli_missing" | "inside_root" | "tracked";
  readonly active: boolean;
  /** The files whose hook came from another version of the CLI, to install again. */
  readonly outdated: readonly string[];
}

function launchState(root: string): StatusReport["launch"] {
  if (launchTracked(root)) return "tracked";
  const info = readLaunch(root);
  if (!info) return "missing";
  if (!isThisCli(info.cli_path)) return "cli_missing";
  return insideProject(root, info.cli_path) ? "inside_root" : "ok";
}

function agentStates(
  root: string,
  agent: Agent,
  record: InstallRecord | null,
  launch: StatusReport["launch"],
): Record<Group, AgentGroupState> {
  // prettier-ignore
  const present = groupsInAdapter(root, agent);
  const installed = record?.agents.find((a) => a.agent === agent);
  const expected = new Set<Group>(installed?.groups ?? []);
  const files = agentFiles(root, agent, record);
  const has = (state: HookFileState) => files.some((f) => f.state === state);
  const per = {} as Record<Group, AgentGroupState>;
  for (const group of GROUPS.filter((g) => g !== "git")) {
    if (!present.has(group)) per[group] = "absent";
    else if (launch !== "ok" || !installed) per[group] = "inactive";
    else if (has("outdated")) per[group] = "outdated";
    else per[group] = expected.has(group) && !has("changed") ? "installed" : "changed";
  }
  return per;
}

function gitReport(
  root: string,
  record: InstallRecord | null,
  env: Readonly<Record<string, string | undefined>>,
): StatusReport["git"] {
  const target = gitTarget(root, env);
  if ("reason" in target)
    return target.reason === "no_repository" ? "no_repository" : "hooks_path_elsewhere";
  const [commit, push] = ["pre-commit", "pre-push"].map((name) =>
    readText(join(target.folder, name)),
  );
  if (commit == null) return "absent";
  if (!commit.includes(HOOK_MARK)) return "foreign_hook";
  const states = gitFiles(root, gitHookFiles(root), record).map((f) => f.state);
  if (states.includes("outdated")) return "outdated";
  // a `pre-push` that is gone is a change; one of the person's own in its place is not, for the install leaves it alone
  return push === null || states.includes("changed") ? "changed" : "installed";
}

/** `remotra hooks status`, by agent and group. Never refused, never writes. */
export function status(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): StatusReport {
  const record = recordHere(root);
  const launch = launchState(root);
  const agents: StatusReport["agents"] = {};
  for (const agent of AGENTS) agents[agent] = agentStates(root, agent, record, launch);
  const git = gitReport(root, record, env);
  const anyAdapter = Object.values(agents).some((per) => Object.values(per).some((s) => s !== "absent")); // prettier-ignore
  const wantsGit = record?.agents.some((a) => a.groups.includes("git")) ?? false;
  // a CLI the server refused as below its minimum version is not active (behaviour 10)
  const current = readMarks(root).cli_below_minimum?.version !== CLI_VERSION;
  const active = anyAdapter && record !== null && launch === "ok" && current && (!wantsGit || ["installed", "changed", "outdated", "no_repository"].includes(git)); // prettier-ignore
  return { agents, git, launch, active, outdated: hooksOutdated(root) };
}

/** `remotra hooks rules --json`: the native rules the adapters carry, item by item. */
export const rules = nativeRules;

/** Parses `--consent a,b`; unknown groups make it invalid. */
export function parseGroups(value: string | undefined): Set<Group> | null {
  if (!value) return null;
  const parts = value
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length || parts.some((p) => !(GROUPS as readonly string[]).includes(p))) return null;
  return new Set(parts as Group[]);
}

export const parseAgents = (value: string | undefined, all: boolean): Agent[] | null =>
  all ? [...AGENTS] : isAgent(value) ? [value] : null;

/** The groups to propose: those already installed (the consent travels with the agent switch), or all of them. */
export function inheritedGroups(root: string): Set<Group> {
  const record = recordHere(root);
  const groups = new Set<Group>(record?.agents.flatMap((a) => a.groups) ?? []);
  if (groups.size) return groups;
  const fromAdapters = new Set<Group>(AGENTS.flatMap((a) => [...groupsInAdapter(root, a)]));
  if (fromAdapters.size) return new Set([...fromAdapters, "git"]);
  return new Set(GROUPS);
}

/** The groups to propose to one agent: its own, when it is installed on this machine, so that installing it again keeps
 * what the person chose for it; the Git group is of the folder and goes with every agent. Otherwise, the inherited ones. */
export function groupsFor(root: string, agent: Agent): Set<Group> {
  const record = recordHere(root);
  const own = record?.agents.find((a) => a.agent === agent);
  if (!own?.groups.length) return inheritedGroups(root);
  const git = record!.agents.some((a) => a.agent === "git");
  return new Set<Group>([...own.groups, ...(git ? ["git" as const] : [])]);
}

/** The agents whose adapters arrived with the clone (marked entries). */
export const agentsInCommit = (root: string): Agent[] =>
  AGENTS.filter((agent) => groupsInAdapter(root, agent).size > 0);

export { GROUP_PURPOSE, hasMark };
