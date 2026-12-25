// The `remotra` CLI: `remotra init`, `remotra login`, `remotra sync`, `remotra review`, `remotra graph` and
// `remotra find`. One line per result in the system language, or `--json`; exit codes: 0 done, 1 contract not met,
// 2 not run, 3 conflict. It never prints the token or the content of a file.
import { type Locale, type MessageKey, format, pickLocale } from "./messages.ts";
import { randomUUID } from "node:crypto";
import { FACTS_FORMAT, UnreadablePath, buildBatch, collectFacts, collectProfiles, sentMarks, knownFacts, pathsIn, planBatches } from "./facts.ts"; // prettier-ignore
import { type GraphInit, GraphLayoutError, hasProfiles, initGraph, needsProfiles } from "./init.ts";
import { writeDsGraphs } from "./graph/dsgraph.ts";
import { WriteRefusal } from "./graph/records.ts";
import { LocalGraph } from "./graph/resolve.ts";
import { baselineStage } from "./graph/write.ts";
import { type LoadedProfile, readConfig } from "./graph/facts.ts";
import { profilesQuestion, unknownIn } from "./served-profiles.ts";
import { OutsideProject } from "./inside.ts";
import { join } from "node:path";
import type { PreparedFacts } from "./graph/outline.ts";
import {
  type Identity,
  type LocalState,
  newState,
  readProjectId,
  readState,
  requireState,
  resolveIdentity,
  writeState,
} from "./state.ts";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { CLI_VERSION, MINIMUM_NODE_MAJOR, isNodeSupported } from "./version.ts";
import { graphCommand, reviewCommand } from "./commands.ts";
import { findCommand } from "./find.ts";
import { type HookDeps, hookCommand } from "./hooks/hook.ts";
import { hooksCommand, initHooks } from "./hooks/command.ts";
import { legalCommand } from "./hooks/legal.ts";
import { noteCommand, printable } from "./note.ts";
import { lastReference } from "./last-ref.ts";
import { type ShellContext, openShell, serve, stopShell } from "./shell/command.ts";
import { listFolder } from "./shell/folder.ts";
import { FOLDER_LIMITS } from "@remotra/shared/folder";
import { type ApiChoice, chooseApi } from "./project-api.ts";
import type { InstallCheck } from "./install-check.ts";
import { preCommit, prePush } from "./hooks/git.ts";
import { findProjectRoot, projectLocale } from "./hooks/state.ts";
import { isStage } from "./stage.ts";
import { hooksStateHere } from "./hooks/attention.ts";
import {
  type StoredLike,
  afterSync,
  noteCliVersion,
  cliLine,
  scheduleSync,
  syncBatch,
  withSyncLock,
} from "./hooks/sync-batch.ts";
import { type IndexJobStatus, WAIT_LIMIT_MS, waitForIndex } from "./index-wait.ts";
import {
  type LoginProgress,
  type LoginResult,
  type System,
  apiUrl,
  appOriginOf,
  clearOverdueLogins,
  currentToken,
  defaultSystem,
  loggedInEmail,
  openLogin,
  refusalUpdate,
  renewAfterRefusal,
  requestLogin,
  withLoginOrigin,
} from "./login.ts";

export const EXIT = { ok: 0, contract: 1, notExecuted: 2, conflict: 3 } as const;

/**
 * The commands of the `remotra` CLI, the same list the dispatch uses: the server's instructions name exactly these,
 * and the test compares the text with this list.
 */
export const COMMANDS = ["init", "login", "sync", "review", "find", "graph", "hooks"] as const;
export type Command = (typeof COMMANDS)[number];

const isCommand = (value: string | undefined): value is Command =>
  value !== undefined && (COMMANDS as readonly string[]).includes(value);

export interface RunOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `process.versions.node`. */
  readonly nodeVersion: string;
  /** What talks to the system (the browser, the keychain, the clock); tests replace it. */
  readonly system?: Partial<System>;
  /** Writes a line before the result (the `remotra login` code, while it waits). */
  readonly write?: (text: string) => void;
  /** The output is a terminal: the index progress updates on a single line; otherwise, one line per change. */
  readonly interactive?: boolean;
  /** Stdin is a terminal: the person typed the command (`remotra legal open` refuses otherwise). */
  readonly personTerminal?: boolean;
  /** Reads one line the person types in the terminal (`remotra legal open`'s code); null on end of input or timeout. */
  readonly readLine?: () => Promise<string | null>;
  /** Who reads the folder in `remotra sync` (default: `collectFacts`); tests replace it with synthetic facts, which
   * do not exist on disk. The executable never sets it. */
  readonly collect?: (cwd: string, profiles?: readonly LoadedProfile[]) => PreparedFacts;
  /** The running CLI file, recorded in `launch.json` by `remotra hooks install` (the executable passes `argv[1]`). */
  readonly cliPath?: string;
  /** Whether the running file is a verified install (`checkInstall`, computed by the executable); absent in tests that
   * call `run` directly. A refusal stops every command but `--version` and `remotra hook`. */
  readonly install?: InstallCheck;
  /** The standard input, read only by `remotra hook` (the agent's event JSON). */
  readonly stdin?: () => Promise<string>;
  /** Test seams of `remotra hook`: the clock, the platform, the grouped sync and the guard probe. */
  readonly hook?: Partial<Pick<HookDeps, "now" | "platform" | "scheduleSync" | "guardProbe">>;
  /** Set by `run`, never by a caller: the project's API disagrees with the variable or the last login, or is not
   * accepted; `login` and every sync return it before talking to any server. */
  readonly apiRefusal?: Outcome;
  /** Set by `remotra sync --folder-removed <folder>`: the folders the person says were taken out on purpose. */
  readonly foldersRemoved?: readonly string[];
}

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  /** What goes to the standard error (the Git hooks' refusal, the pending line of the foreground commands). */
  readonly stderr?: string;
}

interface Outcome {
  readonly exitCode: number;
  readonly key: MessageKey;
  readonly params?: Record<string, string | number>;
  /** What goes in `--json`, besides `ok`, `result` and `exit_code`. */
  readonly data?: Record<string, unknown>;
  readonly result: string;
  /** A line before the result line (the folder treated as a copy). */
  readonly lead?: { readonly key: MessageKey; readonly params: Record<string, string> };
  /** The index line, right after the result line. */
  readonly index?: { readonly key: MessageKey; readonly params: Record<string, string> };
  /** A second line, after the result (the new CLI version). */
  readonly extra?: { readonly key: MessageKey; readonly params: Record<string, string> };
  /** A warning, after the other lines (what was left out of the facts without failing the upload). */
  readonly notice?: { readonly key: MessageKey; readonly params: Record<string, string> };
  /** One line per file kept where the notes are that is not a note: the person is asked to move it. */
  readonly misplaced?: readonly string[];
  /** What the person asked to see (`review --diff --show`), after the lines; in `--json`, it already goes in `data`. */
  readonly show?: string;
  /** The summary the index status carried (stored by the hooks, never printed nor put in `--json`). */
  readonly attention?: StoredLike | null;
  /** One line per result (`remotra find`), in place of the key's line; in `--json`, it already goes in `data`. */
  readonly lines?: readonly {
    readonly key: MessageKey;
    readonly params: Record<string, string | number>;
  }[];
}

export async function run(args: readonly string[], given: RunOptions): Promise<RunResult> {
  const locale = pickLocale(given.env);
  // the API of the last login when REMOTRA_API_URL is absent: a process started without the variable (the detached
  // sync of a hook) goes to the same server; `login` itself always takes the variable or production; in a project whose
  // `remotra.json` names its API (`api_origin`), every command that talks to the API takes that one
  const remembers = args[0] === "hook" ? args[1] === "sync-batch" : args[0] !== "login";
  const options = withProjectApi(args, given, remembers);
  // `remotra hook` answers the agent in the agent's own shape, outside the lines and `--json` of the other commands;
  // only the adapters call it, so it stays out of `COMMANDS` (the list the connection instructions name)
  if (args[0] === "hook") return runHook(args, options, locale);
  const json = args.includes("--json");
  const outcome = await insideOnly(() => decide(args, options, locale, json));
  // a command not run or refused by a conflict (exit 2 or 3) writes nothing, not even the mark of the pending line
  // nor does a usage line (`--help`), which never depends on the folder's state
  const stderr =
    json || outcome.exitCode > EXIT.contract || outcome.result === "usage"
      ? null
      : pendingLine(args, options, locale);
  const withLine = (result: RunResult): RunResult => (stderr ? { ...result, stderr } : result);
  if (json) {
    const body = {
      ok: outcome.exitCode === EXIT.ok,
      result: outcome.result,
      exit_code: outcome.exitCode,
      message: format(locale, outcome.key, outcome.params),
      ...outcome.data,
    };
    return { exitCode: outcome.exitCode, stdout: `${JSON.stringify(body)}\n` };
  }
  let stdout = outcome.lead ? `${format(locale, outcome.lead.key, outcome.lead.params)}\n` : "";
  stdout += outcome.lines?.length
    ? outcome.lines.map((line) => `${format(locale, line.key, line.params)}\n`).join("")
    : `${format(locale, outcome.key, outcome.params)}\n`;
  if (outcome.index) stdout += `${format(locale, outcome.index.key, outcome.index.params)}\n`;
  if (outcome.extra) stdout += `${format(locale, outcome.extra.key, outcome.extra.params)}\n`;
  if (outcome.notice) stdout += `${format(locale, outcome.notice.key, outcome.notice.params)}\n`;
  stdout += misplacedLines(locale, outcome.misplaced ?? []);
  if (outcome.show) stdout += outcome.show;
  return withLine({ exitCode: outcome.exitCode, stdout });
}

/** A path of the project that leads outside it stops the command, whichever it is, with the path in the line. */
async function insideOnly(work: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof OutsideProject)) throw error;
    return { exitCode: EXIT.notExecuted, key: error.reason, params: { path: printable(error.path) }, result: error.reason, data: { path: error.path } }; // prettier-ignore
  }
}

/** One line per file kept where the notes are that is not a note, by its path alone. */
const misplacedLines = (locale: Locale, paths: readonly string[]): string =>
  paths.map((path) => `${format(locale, "note_not_a_note", { path: printable(path) })}\n`).join("");

/** The commands that need the API of the project: `login`, `sync`, `graph` (whose operations may sync), the detached
 * sync, and `shell`, which talks to no server but opens the app of the same environment. */
const API_COMMANDS = new Set(["login", "sync", "graph", "shell"]);

/**
 * The run's API: the project's `api_origin`, when its `remotra.json` has one,
 * or, as before, the variable, the origin of the last login, or production. A disagreement is kept as a refusal that
 * only the commands that talk to the API return; the others never read it.
 */
function withProjectApi(
  args: readonly string[],
  given: RunOptions,
  remembers: boolean,
): RunOptions {
  const fallback = remembers ? { ...given, env: withLoginOrigin(given.env) } : given;
  const command = args[0] === "hook" ? (args[1] === "sync-batch" ? "sync" : null) : args.find((arg) => !arg.startsWith("-")); // prettier-ignore
  if (command === null || command === undefined || !API_COMMANDS.has(command)) return fallback;
  const start = args[0] === "hook" ? given.env["REMOTRA_HOOK_ROOT"] || given.cwd : given.cwd;
  const choice = chooseApi(findProjectRoot(start), given.env, remembers);
  if (choice.kind === "ok") return { ...given, env: choice.env };
  return { ...fallback, apiRefusal: apiRefusalOf(choice) };
}

function apiRefusalOf(choice: Exclude<ApiChoice, { kind: "ok" }>): Outcome {
  if (choice.kind === "invalid")
    return { exitCode: EXIT.notExecuted, key: "api_origin_invalid", params: { value: choice.value }, result: "api_origin_invalid", data: { api_origin: choice.value } }; // prettier-ignore
  if (choice.kind === "variable_mismatch")
    return { exitCode: EXIT.notExecuted, key: "api_origin_variable_mismatch", params: { variable: choice.variable, project: choice.project }, result: "api_origin_mismatch", data: { variable: choice.variable, api_origin: choice.project } }; // prettier-ignore
  return { exitCode: EXIT.notExecuted, key: "api_origin_login_mismatch", params: { stored: choice.stored, project: choice.project }, result: "api_origin_mismatch", data: { login_origin: choice.stored, api_origin: choice.project } }; // prettier-ignore
}

/** The foreground commands that carry the pending line on stderr (never `--json`, never the hooks). */
const LINE_COMMANDS = new Set(["sync", "review", "graph", "find", "init"]);

function pendingLine(args: readonly string[], options: RunOptions, locale: Locale): string | null {
  const command = args.find((arg) => !arg.startsWith("--"));
  if (command === undefined || !LINE_COMMANDS.has(command)) return null;
  try {
    const root = findProjectRoot(options.cwd);
    if (root === null) return null;
    const now = options.hook?.now ?? systemOf(options).now;
    const items = cliLine(root, options.env, now(), options.hook?.platform ?? process.platform);
    if (!items) return null;
    const line = `${format(locale, "attention_line", { items: items.map((i) => i.code).join(", ") })}\n`;
    // the undecided, the inactive and the outdated hooks carry what to do, not only the code
    const say = (["hooks_inactive", "hooks_undecided", "hooks_outdated"] as const).find((code) => items.some((i) => i.code === code)); // prettier-ignore
    return say ? `${line}${format(locale, say)}\n` : line;
  } catch {
    return null;
  }
}

const NO_OUTPUT: RunResult = { exitCode: 0, stdout: "" };

/** `remotra hook git pre-commit | pre-push`: the refusal on stderr, nothing when it passes. */
async function runGitHook(args: readonly string[], options: RunOptions): Promise<RunResult> {
  const root = findProjectRoot(options.env["REMOTRA_HOOK_ROOT"] || options.cwd);
  if (options.env["REMOTRA_HOOKS"] === "off" || root === null) return NO_OUTPUT;
  const locale = projectLocale(root, pickLocale(options.env));
  const out = args[2] === "pre-commit" ? await preCommit(root, locale) : args[2] === "pre-push" ? prePush(root, locale) : null; // prettier-ignore
  if (!out) return NO_OUTPUT;
  return { exitCode: out.exitCode, stdout: "", ...(out.stderr ? { stderr: out.stderr } : {}) };
}

/** `remotra hook sync-batch`: the detached process of the grouped sync. */
async function runSyncBatch(options: RunOptions, locale: Locale): Promise<RunResult> {
  const root = findProjectRoot(options.env["REMOTRA_HOOK_ROOT"] || options.cwd);
  // a project whose API disagrees sends nothing in the background; the foreground sync says why
  if (root === null || options.apiRefusal) return NO_OUTPUT;
  const sys = systemOf(options);
  await syncBatch(root, {
    now: sys.now,
    sleep: sys.sleep,
    sync: async () => {
      const outcome = await syncAndWait(options, { wait: true, json: true, locale });
      noteCliVersion(root, outcome, sys.now());
      return { exitCode: outcome.exitCode, attention: outcome.attention ?? null, result: outcome.result }; // prettier-ignore
    },
  });
  return NO_OUTPUT;
}

async function runHook(
  args: readonly string[],
  options: RunOptions,
  locale: Locale,
): Promise<RunResult> {
  // prettier-ignore
  if (args[1] === "git") return runGitHook(args, options);
  if (args[1] === "sync-batch") return runSyncBatch(options, locale);
  let stdin = "";
  try {
    stdin = options.stdin ? await options.stdin() : "";
  } catch {
    // an unreadable input is treated like an input out of shape
  }
  const seams = options.hook ?? {};
  const out = hookCommand(args, {
    cwd: options.cwd,
    env: options.env,
    stdin,
    locale,
    now: seams.now ?? Date.now,
    platform: seams.platform ?? process.platform,
    scheduleSync: seams.scheduleSync ?? ((root: string) => scheduleSync(root, options.cliPath)),
    ...(seams.guardProbe ? { guardProbe: seams.guardProbe } : {}),
  });
  return { exitCode: out.exitCode, stdout: out.stdout };
}

async function decide(
  args: readonly string[],
  options: RunOptions,
  locale: Locale,
  json: boolean,
): Promise<Outcome> {
  if (!isNodeSupported(options.nodeVersion)) {
    return {
      exitCode: EXIT.notExecuted,
      key: "node_too_old",
      params: { minimum: MINIMUM_NODE_MAJOR, current: options.nodeVersion },
      result: "node_unsupported",
    };
  }
  // the version of this CLI (a verified install ends with it)
  if (args.includes("--version"))
    return {
      exitCode: EXIT.ok,
      key: "version",
      params: { version: CLI_VERSION },
      result: "version",
    };
  // a CLI that is not the verified install runs nothing, before reading the folder or the login
  // (a `remotra` from PATH, a global install, a copied file)
  if (options.install && !options.install.ok)
    return {
      exitCode: EXIT.notExecuted,
      key: "cli_install_unverified",
      params: { path: options.install.path },
      result: "cli_install_unverified",
      data: { reason: options.install.reason, path: options.install.path },
    };
  const command = args.find((arg) => !arg.startsWith("-"));
  const help = helpOf(args, command);
  if (help) return help;
  const early = await beforeState(command, args, options, locale);
  if (early) return early;
  // an initialized project without its extraction profiles: nothing reads the folder until `init` delivers them
  if (
    command !== undefined &&
    command !== "init" &&
    command !== "login" &&
    existsSync(join(options.cwd, "graph", "project.json")) &&
    needsProfiles(options.cwd) &&
    !hasProfiles(options.cwd)
  )
    return profilesMissing;
  // without `--no-wait`, `sync` waits for the index to be ready
  const syncCommand = async () => {
    // the reference of the last upload, from this machine alone: no login, no API and no lock
    if (args.includes("--last")) return lastSync(options);
    const foldersRemoved = foldersIn(args);
    if (foldersRemoved === null) return folderRemovedUsage;
    if (options.apiRefusal) return options.apiRefusal;
    const root = findProjectRoot(options.cwd);
    const how = { wait: !args.includes("--no-wait"), json, locale };
    // without `remotra init` there is nothing to lock: `sync` says so at once and writes no local state
    if (root === null || !(await initialized(options.cwd)))
      return syncAndWait({ ...options, foldersRemoved }, how);
    const sys = systemOf(options);
    await clearOverdueLogins(options.cwd, options.env, sys);
    // one sync per copy: the foreground one waits for the detached one (and the other way round)
    return withSyncLock(root, sys, async () => {
      const started = sys.now();
      const outcome = await syncAndWait({ ...options, foldersRemoved }, how);
      noteCliVersion(root, outcome, sys.now());
      if (outcome.exitCode === EXIT.ok)
        afterSync(root, started, outcome.attention ?? null, sys.now());
      return outcome;
    });
  };
  // dispatch is by the exported list: a new command without an entry here does not compile
  const handlers: Record<Command, () => Outcome | Promise<Outcome>> = {
    init: () => init(options, args),
    login: () => options.apiRefusal ?? login(options, args, locale, json),
    sync: syncCommand,
    review: () => reviewCommand(args, options.cwd),
    find: () => findCommand(args, options.cwd),
    graph: () => graphCommand(args, options.cwd, syncCommand),
    // answered before the profiles check, above; kept here so the dispatch follows the exported list
    hooks: () =>
      hooksCommand(args, {
        root: options.cwd,
        env: options.env,
        cliPath: options.cliPath ?? null,
        locale,
      }),
  };
  if (isCommand(command)) return handlers[command]();
  return { exitCode: EXIT.notExecuted, key: "usage", result: "usage" };
}

/**
 * The commands that answer before anything that could refuse: `remotra hooks` (`status` and `remove` are the way out)
 * and `remotra legal`, the person's, never the agent's, so outside `COMMANDS` (the list the agent's instructions name);
 * and `remotra note`, local to this machine.
 */
function beforeState(
  command: string | undefined,
  args: readonly string[],
  options: RunOptions,
  locale: Locale,
): Outcome | Promise<Outcome> | null {
  if (command === "hooks")
    return hooksCommand(args, { root: options.cwd, env: options.env, cliPath: options.cliPath ?? null, locale }); // prettier-ignore
  // `remotra note` writes on this machine, with no login, network nor profiles; it stays out of `COMMANDS` while the
  // server's instructions do not name it (the rule reaches the agent through the `status` tool)
  if (command === "note")
    return noteCommand(args, {
      cwd: options.cwd,
      now: (options.hook?.now ?? systemOf(options).now)(),
    });
  // `remotra shell` reads only the folder's identity; out of `COMMANDS` for the same reason as `note`
  if (command === "shell") return shell(args, options);
  if (command === "legal")
    return legalCommand(args, {
      cwd: options.cwd,
      now: (options.hook?.now ?? systemOf(options).now)(),
      personTerminal: options.personTerminal === true,
      // the code goes to the person's terminal before the answer is read; without both, there is no answer
      confirm: async (code) => {
        if (!options.write || !options.readLine) return null;
        options.write(format(locale, "legal_confirm_prompt", { code }));
        return options.readLine();
      },
    });
  return null;
}

/** The usage line `--help` prints for each command. */
const HELP: Record<string, MessageKey> = {
  hooks: "hooks_usage",
  legal: "legal_usage",
  note: "note_usage",
  shell: "shell_usage",
  review: "review_usage",
  graph: "graph_usage",
  find: "find_usage",
};

/** `--help` never depends on the folder's state: the usage of the command, at once. */
function helpOf(args: readonly string[], command: string | undefined): Outcome | null {
  if (!args.includes("--help") && !args.includes("-h") && command !== "help") return null;
  return { exitCode: EXIT.ok, key: HELP[command ?? ""] ?? "usage", result: "usage" };
}

/** Whose shell this is: the copy of this folder and the app of its environment, or what is missing. */
async function shellContext(
  options: RunOptions,
): Promise<{ readonly context: ShellContext; readonly copied: CopyLead | null } | Outcome> {
  // prettier-ignore
  const root = findProjectRoot(options.cwd);
  const projectId = root === null ? null : await readProjectId(root);
  if (root === null || !projectId)
    return { exitCode: EXIT.notExecuted, key: "init_no_manifest", result: "no_manifest" };
  if (options.apiRefusal) return options.apiRefusal;
  const appOrigin = appOriginOf(options.env);
  if (appOrigin === null)
    return apiRefusalOf({ kind: "invalid", value: safe(apiUrl(options.env)) });
  const stored = await readState(root);
  if (!stored || stored.project_id !== projectId)
    return { exitCode: EXIT.notExecuted, key: "sync_not_initialized", result: "not_initialized" };
  requireState(root);
  const own = await resolveIdentity(root, stored, options.env);
  if (own.kind === "unreadable") return originUnreadable;
  const { checkout_ref } = own.state;
  const identity = { kind: "shell", project_id: projectId, checkout_ref, root: await realpath(root) } as const; // prettier-ignore
  return { context: { identity, appOrigin }, copied: copyLead(own) };
}

/** `remotra shell`, `remotra shell stop`, and `remotra shell serve`, the process the first one starts. */
async function shell(args: readonly string[], options: RunOptions): Promise<Outcome> {
  const act = args.filter((arg) => arg !== "--json").join(" ");
  if (act !== "shell" && act !== "shell stop" && act !== "shell serve")
    return { exitCode: EXIT.notExecuted, key: "shell_usage", result: "usage" };
  const found = await shellContext(options);
  if ("exitCode" in found) return found;
  const { context, copied } = found;
  if (act === "shell stop") return withCopied(STOPS[await stopShell(context)], copied);
  if (act === "shell serve") {
    await serve(context);
    return STOPS.stopped;
  }
  const { openBrowser } = systemOf(options);
  const opened = await openShell(context, { cliPath: options.cliPath ?? "", env: options.env, openBrowser }); // prettier-ignore
  const params = { console: context.appOrigin.replace(/^https?:\/\//, "") };
  if (opened.kind === "opened")
    return withCopied({ exitCode: EXIT.ok, key: "shell_opened", params, result: "opened", data: { started: opened.started } }, copied); // prettier-ignore
  if (opened.kind === "no_browser")
    return withCopied({ exitCode: EXIT.notExecuted, key: "shell_no_browser", params, result: "no_browser" }, copied); // prettier-ignore
  if (opened.kind === "not_answering")
    return withCopied({ exitCode: EXIT.notExecuted, key: "shell_not_answering", result: "not_answering" }, copied); // prettier-ignore
  return withCopied({ exitCode: EXIT.notExecuted, key: "shell_not_started", result: "not_started" }, copied); // prettier-ignore
}

const STOPS = {
  stopped: { exitCode: EXIT.ok, key: "shell_stopped", result: "stopped" },
  not_running: { exitCode: EXIT.ok, key: "shell_not_running", result: "not_running" },
  not_stopped: { exitCode: EXIT.contract, key: "shell_not_stopped", result: "not_stopped" },
} as const satisfies Record<string, Outcome>;

/** Whether `remotra init` ran for this folder's project (the local state names the same project). */
async function initialized(cwd: string): Promise<boolean> {
  const projectId = await readProjectId(cwd);
  const state = projectId ? await readState(cwd) : null;
  return state !== null && state.project_id === projectId;
}

/** The refusal of a project without `graph/profiles/`: the server's `init` delivers them. */
const profilesMissing: Outcome = {
  exitCode: EXIT.notExecuted,
  key: "profiles_missing",
  result: "profiles_missing",
};

async function init(options: RunOptions, args: readonly string[]): Promise<Outcome> {
  const outcome = await initProject(options);
  if (outcome.exitCode !== EXIT.ok) return outcome;
  // the hooks of the commit on a new machine, and the folder without Git
  const hooks = initHooks(args, {
    root: options.cwd,
    env: options.env,
    cliPath: options.cliPath ?? null,
  });
  if (!hooks.lines.length && !hooks.agents.length) return outcome;
  return {
    ...outcome,
    data: {
      ...outcome.data,
      hooks: { agents: hooks.agents, groups: hooks.groups, installed: hooks.installed },
    },
    lines: [{ key: outcome.key, params: outcome.params ?? {} }, ...hooks.lines],
  };
}

async function initProject({ cwd, env }: RunOptions): Promise<Outcome> {
  const projectId = await readProjectId(cwd);
  if (!projectId) {
    return { exitCode: EXIT.notExecuted, key: "init_no_manifest", result: "no_manifest" };
  }
  let graph: GraphInit;
  try {
    graph = initGraph(cwd);
  } catch (error) {
    if (!(error instanceof GraphLayoutError)) throw error;
    if (error.code === "profiles_missing") return profilesMissing;
    // the old review record is converted beforehand, with the source engine
    if (error.code === "reviews_legacy")
      return {
        exitCode: EXIT.conflict,
        key: "init_old_reviews",
        params: { count: String(error.legacy) },
        result: "reviews_legacy",
        data: { code: error.code, legacy: error.legacy },
      };
    return {
      exitCode: EXIT.conflict,
      key: "init_legacy_layout",
      result: "layout_legacy",
      data: { code: error.code },
    };
  }
  // the baseline of the stages the project has, once per stage, with the graph engine's semantics
  const baseline = graph.migrated ? migrationBaseline(cwd) : {};
  const identity = await initIdentity(cwd, projectId, env);
  if (identity === "unreadable") return originUnreadable;
  const { checkoutRef, copied, created } = identity;
  const changed = graph.written.length > 0 || created || copied !== null;
  // the first facts, computed on the machine, without talking to the server
  const facts = collectFacts(cwd);
  return {
    exitCode: EXIT.ok,
    key: graph.migrated ? "init_migrated" : changed ? "init_done" : "init_unchanged",
    params: { files: facts.outlines.size },
    result: "initialized",
    ...(copied ? { lead: copied } : {}),
    data: {
      checkout_ref: checkoutRef,
      checkout_copied: copied !== null,
      graph_created: graph.created,
      migrated: graph.migrated,
      written: graph.written,
      baseline,
      files: facts.outlines.size,
    },
  };
}

/** The local state of `remotra init`: new, or the existing one with the root checked. */
async function initIdentity(
  cwd: string,
  projectId: string,
  env: RunOptions["env"],
): Promise<{ checkoutRef: string; copied: CopyLead | null; created: boolean } | "unreadable"> {
  const existing = await readState(cwd);
  if (!existing || existing.project_id !== projectId) {
    const state = newState(projectId, await realpath(cwd));
    await writeState(cwd, state);
    return { checkoutRef: state.checkout_ref, copied: null, created: true };
  }
  const identity = await resolveIdentity(cwd, existing, env);
  if (identity.kind === "unreadable") return "unreadable";
  return {
    checkoutRef: identity.state.checkout_ref,
    copied: copyLead(identity),
    created: false,
  };
}

/** Checks the root of the identity before the upload; without state for this project, `sync` says what is missing. */
async function checkIdentity(
  cwd: string,
  env: RunOptions["env"],
): Promise<CopyLead | "unreadable" | null> {
  const projectId = await readProjectId(cwd);
  const stored = await readState(cwd);
  if (!projectId || !stored || stored.project_id !== projectId) return null;
  const identity = await resolveIdentity(cwd, stored, env);
  return identity.kind === "unreadable" ? "unreadable" : copyLead(identity);
}

/** The line of a folder that got another identity. */
type CopyLead = NonNullable<Outcome["lead"]>;

const copyLead = (identity: Identity): CopyLead | null =>
  identity.kind === "copied"
    ? { key: "checkout_copied", params: {} }
    : identity.kind === "shared"
      ? { key: "checkout_shared", params: { other: safe(identity.other) } }
      : null;

/** The copy line before the result line, and the signal in `--json`. */
function withCopied<T extends Outcome>(outcome: T, copied: CopyLead | null): T {
  if (!copied) return outcome;
  return {
    ...outcome,
    lead: copied,
    data: { ...outcome.data, checkout_copied: true },
  };
}

/**
 * The CLI is below the minimum version (`cli_version_unsupported`), on the facts call or on renewing the token: the
 * refusal with the version to install, never a transient failure.
 */
function outdatedOutcome(
  minimum: string,
  update: { version: string; integrity: string } | null,
): Outcome {
  return {
    exitCode: EXIT.contract,
    key: "cli_outdated",
    params: { minimum },
    result: "refused",
    data: { server_code: "cli_version_unsupported", minimum_version: minimum, update },
    ...(update ? { extra: { key: "cli_update" as const, params: { version: update.version } } } : {}), // prettier-ignore
  };
}

/** Renewing the token had a transient failure (429, 5xx): the token stays, and the facts wait. */
const retryLater: Outcome = {
  exitCode: EXIT.notExecuted,
  key: "sync_retry_later",
  result: "unavailable",
};

/** The origin folder's state exists and cannot be read: nothing is written. */
const originUnreadable: Outcome = {
  exitCode: EXIT.notExecuted,
  key: "checkout_origin_unreadable",
  result: "checkout_origin_unreadable",
};

interface WaitOptions {
  readonly wait: boolean;
  readonly json: boolean;
  readonly locale: Locale;
}

/**
 * `remotra sync` with the index wait: when the upload leaves the index being computed, it waits for the computation and
 * says the outcome on the index line; with `--no-wait`, it returns right away, with the index-in-progress line.
 */
async function syncAndWait(options: RunOptions, how: WaitOptions): Promise<Outcome> {
  // the root is checked before using the identity: a copy of the folder gets its own checkout_ref and restarts the
  // facts from zero, without overwriting the original's index
  const identity = await checkIdentity(options.cwd, options.env);
  if (identity === "unreadable") return originUnreadable;
  const { pending, ...sent } = withCopied(await sync(options), identity);
  if (!pending) return sent;
  if (!how.wait) return { ...sent, index: { key: "sync_index_computing", params: {} }, data: { ...sent.data, index: pending.index, index_wait: "not_waited" } }; // prettier-ignore
  const sys = systemOf(options);
  const live = options.interactive === true;
  let written = false;
  const outcome = await waitForIndex({
    api: apiUrl(options.env),
    token: () => pending.token,
    projectId: pending.projectId,
    checkoutRef: pending.checkoutRef,
    generation: pending.generation,
    sleep: sys.sleep,
    now: sys.now,
    progress:
      how.json || !options.write
        ? null
        : (line) => {
            const text = format(how.locale, line.key, line.params);
            written = true;
            options.write?.(live ? `\r${text}\u001b[K` : `${text}\n`);
          },
  });
  // the line that updates in place disappears before the result
  if (written && live) options.write?.("\r\u001b[K");
  const index = outcome.status?.index ?? pending.index;
  const data = { ...sent.data, index, index_wait: outcome.kind };
  if (outcome.kind === "published")
    return { ...sent, data, attention: attentionOf(outcome.status), index: { key: "sync_index_ready", params: { generation: String(index.generation) } } }; // prettier-ignore
  if (outcome.kind === "failed")
    return { ...sent, exitCode: EXIT.contract, result: "index_failed", data, index: { key: "sync_index_failed", params: {} } }; // prettier-ignore
  return { ...sent, data, index: { key: "sync_index_still_computing", params: { minutes: String(WAIT_LIMIT_MS / 60_000) } } }; // prettier-ignore
}

const stopsOf = (item: object): { stops?: number } => {
  const stops = (item as { stops?: unknown }).stops;
  return typeof stops === "number" && Number.isInteger(stops) && stops > 0 ? { stops } : {};
};

/** The summary of the published index status, when the server sends one. */
function attentionOf(status: unknown): StoredLike | null {
  const attention = (status as { attention?: { generation?: unknown; items?: unknown } } | null)
    ?.attention;
  if (!attention || !Array.isArray(attention.items)) return null;
  const items = attention.items.filter((i): i is { code: string; count: number; addresses: string[] } => typeof i === "object" && i !== null && typeof (i as { code?: unknown }).code === "string").map((i) => ({ code: i.code, count: Number(i.count) || 1, addresses: Array.isArray(i.addresses) ? i.addresses.filter((a) => typeof a === "string").slice(0, 3) : [], ...stopsOf(i) })); // prettier-ignore
  return {
    generation: typeof attention.generation === "number" ? attention.generation : null,
    items,
  };
}

/** The upload accepted with the index being computed: what the wait needs. */
interface PendingIndex {
  readonly token: string;
  readonly projectId: string;
  readonly checkoutRef: string;
  readonly generation: number;
  readonly index: IndexJobStatus["index"];
}

/** `remotra sync --last`: the reference of the last upload while the folder is still the same (`last-ref.ts`). */
async function lastSync(options: RunOptions): Promise<Outcome> {
  const { cwd } = options;
  const projectId = await readProjectId(cwd);
  if (!projectId)
    return { exitCode: EXIT.notExecuted, key: "init_no_manifest", result: "no_manifest" };
  if (!(await initialized(cwd)))
    return { exitCode: EXIT.notExecuted, key: "sync_not_initialized", result: "not_initialized" };
  requireState(options.cwd);
  const identity = await checkIdentity(cwd, options.env);
  if (identity === "unreadable") return originUnreadable;
  const state = (await readState(cwd))!;
  const facts = collected(options);
  if ("exitCode" in facts) return facts;
  const factsRef = lastReference(facts, state);
  return factsRef
    ? { exitCode: EXIT.ok, key: "sync_last", params: { generation: factsRef.generation }, result: "last", data: { facts_ref: factsRef } } // prettier-ignore
    : { exitCode: EXIT.contract, key: "sync_last_changed", result: "changed" };
}

/** The facts of the folder, or the outcome that names the path this CLI could not read. */
const collected = (options: RunOptions, profiles?: readonly LoadedProfile[]) =>
  readOr(() => (options.collect ?? collectFacts)(options.cwd, profiles));

function readOr<T>(read: () => T): T | Outcome {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof UnreadablePath)) throw error;
    return {
      exitCode: EXIT.notExecuted,
      key: "sync_unreadable",
      // A file name with control characters does not mess with the terminal of whoever reads the line.
      params: { path: safe(error.path) },
      result: "unreadable",
      data: { path: error.path },
    };
  }
}

/** What came back of a request of `sync`, once the login was renewed when it had to be. */
interface Answer {
  readonly response: Response;
  readonly reply: Record<string, unknown>;
  readonly disconnected: boolean;
  readonly unavailable: boolean;
  readonly outdated: {
    minimum: string;
    update: { version: string; integrity: string } | null;
  } | null;
}

/** A profile that is not as Remotra gave it: nothing is read by it, and nothing goes. */
const profileUnknown = (names: readonly string[]): Outcome => {
  const files = names.map((name) => `graph/profiles/${name}.json`);
  return { exitCode: EXIT.notExecuted, key: "sync_profile_unknown", params: { path: safe(files[0]!) }, result: "profile_unknown", data: { profiles: files } }; // prettier-ignore
};

/** What stops the `sync` after the question about the profiles; `null` only when Remotra said that it gave every one. */
function profilesRefusal(answer: Answer, names: readonly string[], locale: Locale): Outcome | null {
  const { response, reply } = answer;
  if (answer.disconnected)
    return { exitCode: EXIT.notExecuted, key: "sync_disconnected", result: "disconnected" };
  if (answer.unavailable) return retryLater;
  if (answer.outdated) return outdatedOutcome(answer.outdated.minimum, answer.outdated.update);
  if (!response.ok) {
    // a server that does not know the question refuses it as a request it cannot read
    const inWords = typeof reply.code === "string" && reply.code !== "request_invalid";
    return inWords && response.status < 500 ? refusal(response, reply, locale) : retryLater;
  }
  const unknown = unknownIn(reply, names);
  if (unknown === null) return retryLater;
  return unknown.length ? profileUnknown(unknown) : null;
}

const folderRemovedUsage: Outcome = {
  exitCode: EXIT.notExecuted,
  key: "sync_folder_removed_usage",
  result: "usage",
};

/** The folders after each `--folder-removed`, as the project names them; `null` when one of them has no name. */
function foldersIn(args: readonly string[]): string[] | null {
  const named = args.flatMap((arg, at) => (arg === "--folder-removed" ? [args[at + 1] ?? ""] : []));
  if (named.some((one) => one === "" || one.startsWith("-"))) return null;
  return named.map((one) => one.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, ""));
}

/**
 * A folder where the project keeps its files is not there, and the server knows files of it: renamed, moved, or on a disk
 * that is off, it is not the same as each of them having been deleted. Nothing goes until it is back, or until the person
 * says that it was taken out on purpose. A folder said to be removed that is there stops the command too.
 */
function missingFolder(
  { cwd, foldersRemoved = [] }: RunOptions,
  state: LocalState,
): Outcome | null {
  const { roots } = readConfig(cwd);
  const folders = [...new Set([roots.dossier, roots.codebase ?? ""].map((one) => one.replace(/^\.\//, "").replace(/\/+$/, "")))].filter((one) => one !== "" && one !== "."); // prettier-ignore
  const about = (folder: string) => ({ folder: safe(folder), place: safe(cwd) });
  const there = foldersRemoved.find((one) => existsSync(join(cwd, one)));
  if (there !== undefined)
    return { exitCode: EXIT.notExecuted, key: "sync_folder_found", params: about(there), result: "folder_found", data: { folder: there } }; // prettier-ignore
  const known = Object.keys(knownFacts(state)?.files ?? {});
  for (const folder of folders) {
    const count = known.filter((path) => path.startsWith(`${folder}/`)).length;
    if (count > 0 && !foldersRemoved.includes(folder) && !existsSync(join(cwd, folder)))
      return { exitCode: EXIT.notExecuted, key: "sync_folder_missing", params: { ...about(folder), count }, result: "folder_missing", data: { folder, known_files: count } }; // prettier-ignore
  }
  return null;
}

/** The two lists of files as one, each file once. */
const joined = (before: readonly string[] | undefined, more: readonly string[]): string[] =>
  [...new Set([...(before ?? []), ...more])].toSorted();

// oxlint-disable-next-line eslint/complexity -- 66, predates the rule; revisit when the function changes
async function sync(options: RunOptions): Promise<Outcome & { readonly pending?: PendingIndex }> {
  const { cwd, env } = options;
  const projectId = await readProjectId(cwd);
  if (!projectId) {
    return { exitCode: EXIT.notExecuted, key: "init_no_manifest", result: "no_manifest" };
  }
  const initial = await readState(cwd);
  if (!initial || initial.project_id !== projectId) {
    return { exitCode: EXIT.notExecuted, key: "sync_not_initialized", result: "not_initialized" };
  }
  // the local state is written after the answer: a folder that leads outside stops the command before the upload
  requireState(cwd);
  let state: LocalState = initial;
  const refused = missingFolder(options, initial);
  if (refused) return refused;
  // The token stored by `remotra login` (renewed when it expires); the environment one only outside the production API.
  const sys = systemOf(options);
  const obtained = await currentToken(cwd, env, sys);
  if (obtained.kind === "none") {
    return { exitCode: EXIT.notExecuted, key: "sync_unauthorized", result: "unauthorized" };
  }
  if (obtained.kind === "disconnected") {
    return { exitCode: EXIT.notExecuted, key: "sync_disconnected", result: "disconnected" };
  }
  if (obtained.kind === "offline") {
    return { exitCode: EXIT.notExecuted, key: "sync_offline", result: "offline" };
  }
  if (obtained.kind === "unavailable") return retryLater;
  if (obtained.kind === "outdated") return outdatedOutcome(obtained.minimum, obtained.update);
  if (obtained.kind === "config_inside_project") return configInsideProject;
  if (obtained.kind === "cannot_save" || obtained.kind === "not_saved")
    return renewalRefused[obtained.kind];
  let token = obtained.token;

  const api = apiUrl(env);
  const send = async (path: string, text: string) => {
    const response = await fetch(new URL(path, api), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: text,
    });
    return {
      response,
      reply: (await response.json().catch(() => ({}))) as Record<string, unknown>,
    };
  };
  // Each batch: the stored token may expire on the way, so an `unauthorized` refusal renews once and sends the same
  // batch again; without renewal, or refused again, the CLI was disconnected (the authorization revoked, the account
  // outside `active`). The upload stays where it stopped, and the next `remotra sync`, after `remotra login`, resumes.
  const post = async (path: string, body: unknown): Promise<Answer> => {
    const text = JSON.stringify(body);
    const first = await send(path, text);
    if (first.reply.code !== "unauthorized" || !obtained.renewable)
      return { ...first, disconnected: false, unavailable: false, outdated: null };
    const renewed = await renewAfterRefusal(cwd, env, sys, token);
    if (renewed.kind === "offline") throw new Error("offline");
    if (renewed.kind === "cannot_save" || renewed.kind === "not_saved")
      throw new RenewalRefused(renewed.kind);
    if (renewed.kind === "unavailable")
      return { ...first, disconnected: false, unavailable: true, outdated: null };
    if (renewed.kind === "outdated")
      return { ...first, disconnected: false, unavailable: false, outdated: renewed };
    if (renewed.kind !== "token")
      return { ...first, disconnected: true, unavailable: false, outdated: null };
    token = renewed.token;
    const again = await send(path, text);
    return { ...again, disconnected: again.reply.code === "unauthorized", unavailable: false, outdated: null }; // prettier-ignore
  };

  // before any document is read: the profiles decide what goes, and only the ones Remotra gave are obeyed
  const profiles = readOr(() => collectProfiles(cwd));
  if ("exitCode" in profiles) return profiles;
  const question = profilesQuestion(profiles);
  if (question.kind === "not_ours") return profileUnknown(question.names);
  if (question.kind === "ask") {
    let answer: Answer;
    try {
      answer = await post("/v1/cli/profiles", question.body);
    } catch (error) {
      if (error instanceof RenewalRefused) return renewalRefused[error.kind];
      return { exitCode: EXIT.notExecuted, key: "sync_offline", result: "offline" };
    }
    const stopped = profilesRefusal(answer, question.names, pickLocale(env));
    if (stopped) return stopped;
  }

  // the `_ds_graph.json` of each design system, generated before the facts
  const declarations = writeDsGraphs(cwd, readConfig(cwd).roots.dossier);
  const facts = collected(options, profiles);
  if ("exitCode" in facts) return facts;
  const omitted = facts.omitted.map((o) => ({ path: o.path, limit: o.limit }));
  const notSent = facts.not_sent;
  const notice = notSent[0]
    ? {
        notice: {
          key: "sync_not_sent" as const,
          params: {
            count: String(notSent.length),
            path: safe(notSent[0].path),
            reason: notSent[0].reason,
          },
        },
      }
    : {};
  const misplaced = facts.not_notes ?? [];
  let resumedFrom: number | null = null;
  const marks = sentMarks(facts);
  // the agent hooks state of this copy, read once, without the network
  const hooksState = hooksStateHere(cwd, sys.now());
  // an earlier CLI, known by its format, does not write down what an upload has: what it had sent of it is what is known
  if (state.upload && state.upload.format !== FACTS_FORMAT)
    state = { ...state, unconfirmed: joined(state.unconfirmed, Object.keys(state.upload.sent)) };
  // up to three rounds: a conflict, another generation and an incompatible one restart the upload from what the server said
  for (let round = 0; round < 3; round++) {
    const previous = knownFacts(state);
    const base = state.facts_ref?.generation ?? null;
    // resume: the same upload, on the same base, and nothing already accepted has changed since: the server only adds
    // to what it has of an upload, and what it kept of the first time would be published
    let upload = state.upload ?? null;
    if (
      upload &&
      (upload.base_generation !== base ||
        upload.format !== FACTS_FORMAT ||
        Object.entries(upload.sent).some(([p, d]) => facts.outlines.get(p)?.digest !== d) ||
        // another profile came meanwhile: what was accepted is not what goes now. An earlier CLI does not say what it was
        Object.keys(upload.sent).some((p) => upload?.marks?.[p] !== marks[p]) ||
        upload.removed?.some((p) => facts.outlines.has(p)))
    )
      upload = null;
    let plan = planBatches(facts, previous, upload?.sent ?? {});
    if (upload?.lists !== undefined && upload.lists !== plan.lists) {
      upload = null;
      plan = planBatches(facts, previous);
    }
    const uploadId = upload?.upload_id ?? randomUUID();
    const firstIndex = upload ? upload.accepted_index + 1 : 0;
    if (upload) resumedFrom = firstIndex;
    let sent: Record<string, string> = { ...upload?.sent };
    const removed = new Set(upload?.removed);
    let listsSent = upload?.lists !== undefined;
    let reply: Record<string, unknown> = {};
    let response: Response | null = null;
    let disconnected = false;
    const total = firstIndex + plan.batches.length;
    let restart = false;
    for (const [offset, items] of plan.batches.entries()) {
      const index = firstIndex + offset;
      const last = offset === plan.batches.length - 1;
      const body = buildBatch({
        projectId,
        checkoutRef: state.checkout_ref,
        baseGeneration: base,
        uploadId,
        index,
        last,
        items,
        hooksState,
      });
      const unanswered = state.unconfirmed;
      if (last) {
        // the server may publish it and the answer be lost: what is in this upload, of every batch, sent or removed, is
        // written down before it leaves
        const paths = [...Object.keys(sent), ...removed, ...pathsIn(items)];
        state = { ...state, unconfirmed: joined(state.unconfirmed, paths) };
        await writeState(cwd, state);
      }
      let unavailable = false;
      let outdated: { minimum: string; update: { version: string; integrity: string } | null } | null = null; // prettier-ignore
      try {
        ({ response, reply, disconnected, unavailable, outdated } = await post("/v1/facts", body));
      } catch (error) {
        // the upload stays where it stopped, and the next sync resumes it
        if (!(error instanceof RenewalRefused))
          return { exitCode: EXIT.notExecuted, key: "sync_offline", result: "offline" };
        // the server had refused the batch for the authorization
        if (last) await writeState(cwd, { ...state, unconfirmed: unanswered });
        return renewalRefused[error.kind];
      }
      if (last && !response.ok && response.status < 500 && typeof reply.code === "string") {
        // a refusal in the server's own words published nothing: only what had no answer before still has none
        state = { ...state, unconfirmed: unanswered };
        await writeState(cwd, state);
      }
      if (unavailable) return retryLater;
      if (outdated) return outdatedOutcome(outdated.minimum, outdated.update);
      if (!response.ok) break;
      const conflicts = Array.isArray(reply.conflicts)
        ? (reply.conflicts as { path: string; current_digest: string }[])
        : [];
      if (conflicts.length && typeof reply.generation === "number") {
        // the server already has another digest for these files: restart on its generation, from its digest
        const files: Record<string, string> = { ...state.files };
        for (const c of conflicts) files[c.path] = c.current_digest;
        state = {
          ...state,
          facts_ref: { checkout_ref: state.checkout_ref, generation: reply.generation },
          files,
          // the lists of that generation are not the ones this folder sent
          lists: undefined,
          upload: null,
        };
        await writeState(cwd, state);
        restart = true;
        break;
      }
      if (!last && typeof reply.generation === "number" && reply.generation !== (base ?? 0)) {
        // the server is at another generation: it published an upload and the answer was lost. It takes no other batch over
        // this base, and nothing says what that upload had, so all goes again from where the server is
        state = {
          ...state,
          facts_ref: { checkout_ref: state.checkout_ref, generation: reply.generation },
          files: previous?.files ?? {},
          meta: undefined,
          lists: undefined,
          upload: null,
        };
        await writeState(cwd, state);
        restart = true;
        break;
      }
      for (const item of items)
        if ("outlines" in item) {
          const o = item.outlines as { path: string; digest: string };
          sent[o.path] = o.digest;
        } else if ("removed" in item) removed.add(item.removed as string);
        else listsSent = true;
      if (!last) {
        sent = { ...sent };
        state = {
          ...state,
          upload: {
            upload_id: uploadId,
            base_generation: base,
            accepted_index: index,
            sent,
            removed: [...removed],
            ...(listsSent ? { lists: plan.lists } : {}),
            format: FACTS_FORMAT,
            marks: Object.fromEntries(Object.keys(sent).map((p) => [p, marks[p]!])),
          },
        };
        await writeState(cwd, state);
      }
    }
    if (restart) continue;
    if (disconnected)
      return {
        exitCode: EXIT.notExecuted,
        key: "sync_disconnected",
        result: "disconnected",
        ...(state.upload
          ? {
              extra: {
                key: "sync_interrupted" as const,
                params: { index: String(state.upload.accepted_index + 2), total: String(total) },
              },
            }
          : {}),
      };
    if (response && !response.ok && reply.code === "stale") {
      // the server discarded the upload in progress (another started, or the base is no longer the latest): restart
      state = { ...state, upload: null };
      await writeState(cwd, state);
      continue;
    }
    if (response && !response.ok && reply.code === "generation_incompatible") {
      state = { ...state, facts_ref: null, files: {}, meta: {}, lists: undefined, upload: null };
      await writeState(cwd, state);
      continue;
    }
    if (response?.ok && typeof reply.generation === "number") {
      const factsRef = { checkout_ref: state.checkout_ref, generation: reply.generation };
      await writeState(cwd, {
        ...state,
        facts_ref: factsRef,
        files: plan.files,
        meta: plan.meta,
        headers: plan.headers,
        lists: plan.lists,
        links: await linksLeftOut(cwd),
        unconfirmed: undefined,
        upload: null,
        // an earlier server does not say it: what was known stays
        ...(isStage(reply.stage) ? { stage: reply.stage } : {}),
      });
      const update = reply.cli_update as { version?: unknown } | null | undefined;
      const firstOmitted = omitted[0];
      // what could not be read was reported as the `read_failed` warning; the facts stay on the server, but the
      // index does not advance, and the receipt is not a full success (code 1, contract not met)
      const unread = facts.read_failed;
      if (unread.length)
        return {
          exitCode: EXIT.contract,
          key: "sync_read_failed",
          params: { path: safe(unread[0]!), count: String(unread.length) },
          result: "read_failed",
          data: {
            facts_ref: factsRef,
            accepted: reply.accepted,
            parts: total,
            read_failed: unread,
            omitted,
            not_sent: notSent,
            not_notes: misplaced,
            cli_update: update ?? null,
          },
          ...notice,
          misplaced,
        };
      // the index is being computed outside the request: the wait belongs to `syncAndWait`
      const index = reply.index as IndexJobStatus["index"] | undefined;
      const pending =
        index?.reason === "index_computing"
          ? { pending: { token, projectId, checkoutRef: state.checkout_ref, generation: reply.generation, index } } // prettier-ignore
          : {};
      return {
        ...pending,
        exitCode: EXIT.ok,
        key: firstOmitted ? "sync_omitted" : "sync_done",
        params: firstOmitted
          ? { path: safe(firstOmitted.path), limit: firstOmitted.limit }
          : { generation: reply.generation, accepted: Number(reply.accepted ?? 0) },
        result: "synced",
        data: {
          facts_ref: factsRef,
          accepted: reply.accepted,
          parts: total,
          resumed_from: resumedFrom,
          declarations_written: declarations,
          omitted,
          not_sent: notSent,
          not_notes: misplaced,
          cli_update: update ?? null,
        },
        ...notice,
        misplaced,
        ...(firstOmitted
          ? {
              extra: {
                key: "sync_done" as const,
                params: {
                  generation: String(reply.generation),
                  accepted: String(reply.accepted ?? 0),
                },
              },
            }
          : typeof update?.version === "string"
            ? { extra: { key: "cli_update" as const, params: { version: update.version } } }
            : {}),
      };
    }
    // a project outside the account of this CLI's login (the person switched accounts): say who is logged in
    if (response && !response.ok && reply.code === "project_not_found") {
      const email = await loggedInEmail(cwd, env, sys);
      if (email)
        return { exitCode: EXIT.notExecuted, key: "sync_other_account", params: { email: safe(email) }, result: "other_account", data: { server_code: "project_not_found" } }; // prettier-ignore
    }
    if (response && !response.ok && state.upload)
      // a batch refused midway: nothing was published, and the next sync resumes from the batch after the last accepted one
      return {
        ...refusal(response, reply, pickLocale(options.env)),
        extra: {
          key: "sync_interrupted" as const,
          params: { index: String(state.upload.accepted_index + 2), total: String(total) },
        },
      };
    if (response) return refusal(response, reply, pickLocale(options.env));
  }
  return {
    exitCode: EXIT.conflict,
    key: "sync_refused",
    params: { code: "conflict" },
    result: "conflict",
    data: { server_code: "conflict" },
  };
}

/** The links the panel does not show, a few of them: that there is one is what is said. */
const linksLeftOut = async (root: string): Promise<readonly string[]> =>
  (await listFolder(root).catch(() => null))?.links.slice(0, FOLDER_LIMITS.links) ?? [];

/** The baseline of the migration `init`: for each stage with a profile and still without a baseline, the relations without a
 * review with both ends approved get the `baseline` review; an existing review is never overwritten. */
function migrationBaseline(root: string): Record<string, number> {
  const out: Record<string, number> = {};
  const graph = new LocalGraph(root);
  for (const stage of ["docs", "design", "dev"]) {
    if (!graph.hasStage(stage)) continue;
    try {
      out[stage] = baselineStage(root, stage, { apply: true, graph }).written.length;
    } catch (error) {
      if (!(error instanceof WriteRefusal) || error.code !== "baseline_exists") throw error;
    }
  }
  return out;
}

const safe = (path: string) => [...path].map((c) => (c < " " || c === "\u007f" ? "?" : c)).join("");

/** The console address of a refusal, only if it is http(s), without control characters. */
const consoleLink = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? safe(url.toString()) : null;
  } catch {
    return null;
  }
};

/** The `purge_after` date in the language's format (the day in UTC). */
const DATE_FORMAT: Record<Locale, Intl.DateTimeFormatOptions> = {
  "pt-BR": { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" },
  "es-419": { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" },
  en: { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" },
};
const dayOf = (iso: unknown, locale: Locale): string | null => {
  const at = typeof iso === "string" ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat(locale, DATE_FORMAT[locale]).format(at);
};

function refusal(response: Response, reply: Record<string, unknown>, locale: Locale): Outcome {
  const code = typeof reply.code === "string" ? reply.code : `http_${response.status}`;
  if (code === "unauthorized") {
    return { exitCode: EXIT.notExecuted, key: "sync_unauthorized", result: "unauthorized" };
  }
  // A project outside `active`: the status line, with the console, and exit 2; the facts stay on the machine and go in
  // the next upload, once the project is active again.
  const link = consoleLink(reply.console_url);
  if (code === "project_paused" && link) {
    const archived = reply.project_state === "archived";
    return {
      exitCode: EXIT.notExecuted,
      key: archived ? "project_archived" : "project_paused",
      params: { link },
      result: "refused",
      data: {
        server_code: code,
        project_state: archived ? "archived" : "paused",
        console_url: link,
      },
    };
  }
  const date = dayOf(reply.purge_after, locale);
  if (code === "project_deletion_pending" && link && date) {
    return {
      exitCode: EXIT.notExecuted,
      key: "project_deletion_pending",
      params: { link, date },
      result: "refused",
      data: { server_code: code, purge_after: reply.purge_after, console_url: link },
    };
  }
  if (code === "cli_version_unsupported" && typeof reply.minimum_version === "string")
    return outdatedOutcome(reply.minimum_version, refusalUpdate(reply.update));
  return {
    exitCode: EXIT.contract,
    key: "sync_refused",
    params: { code: code.replaceAll(/[^a-z0-9_]/g, "") },
    result: "refused",
    data: { server_code: code.replaceAll(/[^a-z0-9_]/g, "") },
  };
}

/** The user's configuration folder is inside the project: nothing is stored or read, and nothing goes to the server. */
const configInsideProject: Outcome = {
  exitCode: EXIT.notExecuted,
  key: "config_inside_project",
  result: "config_inside_project",
};

/** This machine refuses to save a renewed authorization: it was not renewed (`cannot_save`), or it was, the save failed
 * after its trial, and the login is lost (`not_saved`). */
const renewalRefused = {
  cannot_save: { exitCode: EXIT.notExecuted, key: "renew_cannot_save", result: "cannot_save" },
  not_saved: { exitCode: EXIT.notExecuted, key: "renew_not_saved", result: "not_saved" },
} as const satisfies Record<string, Outcome>;
class RenewalRefused extends Error {
  readonly kind: keyof typeof renewalRefused;
  constructor(kind: keyof typeof renewalRefused) {
    super(kind);
    this.kind = kind;
  }
}

function systemOf(options: RunOptions): System {
  return { ...defaultSystem(options.env, options.cwd), ...options.system };
}

/** The code after `--open`, as typed; `undefined` without the option, `null` when no code came. */
function codeToOpen(args: readonly string[]): string | null | undefined {
  const at = args.findIndex((arg) => arg === "--open" || arg.startsWith("--open="));
  if (at < 0) return undefined;
  const value = args[at]!.includes("=") ? args[at]!.slice("--open=".length) : args[at + 1];
  return value ? value.trim().toUpperCase() : null;
}

/** `remotra login`: the code, for the agent to say; `remotra login --open <code>`: the browser and the wait. */
async function login(
  options: RunOptions,
  args: readonly string[],
  locale: Locale,
  json: boolean,
): Promise<Outcome> {
  const system = systemOf(options);
  await clearOverdueLogins(options.cwd, options.env, system);
  const code = codeToOpen(args);
  if (code === undefined) {
    const asked = await requestLogin(options.cwd, options.env, system);
    if (asked.kind !== "code") return loginOutcome(asked);
    const next = `remotra login --open ${asked.code}`;
    return {
      exitCode: EXIT.ok,
      key: "login_say_code",
      params: { code: asked.code },
      result: "say_code",
      data: {
        user_code: asked.code,
        browser_opened: false,
        instructions: format(locale, "login_say_code", { code: asked.code }),
        next_command: next,
      },
    };
  }
  const write = options.write ?? (() => {});
  const progress = {
    started(user_code, url, browserOpened) {
      if (json) {
        write(
          `${JSON.stringify({ ok: true, result: "awaiting_authorization", user_code, verification_uri_complete: url, browser_opened: browserOpened })}\n`,
        );
        return;
      }
      // The address without the scheme; it goes in both lines, because a browser that "opened" may show nothing
      // (under an agent's sandbox).
      const address = url.replace(/^https?:\/\//, "");
      write(
        `${browserOpened ? format(locale, "login_check_code", { code: user_code, url: address }) : format(locale, "login_no_browser", { url: address })}\n`,
      );
    },
  } satisfies LoginProgress;
  return loginOutcome(await openLogin(options.cwd, options.env, system, progress, code));
}

function loginOutcome(result: LoginResult): Outcome {
  if (result.kind === "done") {
    return result.file
      ? {
          exitCode: EXIT.ok,
          key: "login_done_file",
          params: { email: result.email, path: result.file },
          result: "connected",
          data: { email: result.email, storage: "file", path: result.file },
        }
      : {
          exitCode: EXIT.ok,
          key: "login_done",
          params: { email: result.email },
          result: "connected",
          data: { email: result.email, storage: "system" },
        };
  }
  if (result.kind === "offline") {
    return { exitCode: EXIT.notExecuted, key: "login_offline", result: "offline" };
  }
  if (result.kind === "config_inside_project") return configInsideProject;
  if (result.kind === "not_waiting")
    return { exitCode: EXIT.notExecuted, key: "login_not_waiting", result: "not_waiting" };
  if (result.kind === "cannot_save")
    return {
      exitCode: EXIT.notExecuted,
      key: result.after ? "login_not_saved" : "login_cannot_save",
      params: { path: safe(result.path) },
      result: "cannot_save",
      data: { path: result.path, authorized: result.after },
    };
  if (result.kind === "unsafe_address") {
    return {
      exitCode: EXIT.contract,
      key: "login_unsafe_address",
      params: { code: result.code, url_origin: result.origin.replace(/^https?:\/\//, "") },
      result: "unsafe_address",
      data: { user_code: result.code, expected_origin: result.origin },
    };
  }
  if (result.kind === "outdated") {
    return {
      exitCode: EXIT.contract,
      key: "cli_outdated",
      params: { minimum: result.minimum },
      result: "refused",
      data: { minimum_version: result.minimum, update: result.update },
      ...(result.update ? { extra: { key: "cli_update" as const, params: { version: result.update.version } } } : {}), // prettier-ignore
    };
  }
  return { exitCode: EXIT.notExecuted, key: "login_failed", result: "not_authorized" };
}
