// The terminal side of `remotra hooks plan | install | status | remove | rules`: one line per result in the system
// language, or `--json`. `status` and `remove` answer even with the local state corrupted (the way out never fails).
import { type Locale, type MessageKey, stateWord } from "../messages.ts";
import { type GitState, gitState, hooksUndecided } from "./attention.ts";
import type { Agent } from "./codecs.ts";
import {
  agentsInCommit,
  groupsFor,
  inheritedGroups,
  install,
  parseAgents,
  parseGroups,
  plan,
  remove,
  rules,
  status,
} from "./install.ts";
import { GROUPS, type Group, INSTALL_FILE, readInstall, writeJsonFile } from "./state.ts";

export interface HooksOutcome {
  readonly exitCode: number;
  readonly key: MessageKey;
  readonly params?: Record<string, string | number>;
  readonly data?: Record<string, unknown>;
  readonly result: string;
  readonly lines?: readonly { readonly key: MessageKey; readonly params: Record<string, string | number> }[]; // prettier-ignore
}

export interface HooksContext {
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The running CLI file (`process.argv[1]`), recorded in `launch.json` by `install`. */
  readonly cliPath: string | null;
  /** The language of the lines (the status state words). */
  readonly locale?: Locale;
}

const value = (args: readonly string[], name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const usage: HooksOutcome = { exitCode: 2, key: "hooks_usage", result: "usage" };
const GROUP_KEY: Record<Group, MessageKey> = { context: "hooks_group_context", turn: "hooks_group_turn", sync: "hooks_group_sync", git: "hooks_group_git", guards: "hooks_group_guards" }; // prettier-ignore

/** The Git line of `init`, `plan` and `install`: never `git init`, only the proposal to the person. */
export function gitLine(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): { key: MessageKey; params: Record<string, string> } | null {
  // prettier-ignore
  const state: GitState = gitState(root, env, process.platform);
  if (state === "repository") return null;
  return { key: state === "git_missing" ? "hooks_git_missing" : "hooks_no_git", params: {} };
}

/** The plan lines: each group with its sentence, each file with its action, and the command to run with the yes. */
export function planLines(
  root: string,
  agents: readonly Agent[],
  groups: ReadonlySet<Group>,
  env: HooksContext["env"],
) {
  // prettier-ignore
  const files = plan(root, agents, groups, env);
  const lines: { key: MessageKey; params: Record<string, string | number> }[] = [];
  for (const group of GROUPS)
    if (groups.has(group)) lines.push({ key: GROUP_KEY[group], params: {} });
  for (const file of files)
    lines.push(file.action === "skipped" ? { key: "hooks_plan_skipped", params: { path: file.path, reason: file.reason ?? "" } } : { key: "hooks_plan_file", params: { action: file.action, path: file.path, agent: file.agent } }); // prettier-ignore
  // what the legal/ guard really does in each agent: the group sentence promises the ask
  if (groups.has("guards")) {
    if (agents.includes("codex")) lines.push({ key: "hooks_legal_codex", params: {} });
    if (agents.includes("antigravity")) lines.push({ key: "hooks_legal_antigravity", params: {} });
  }
  const git = gitLine(root, env);
  if (git) lines.push(git);
  const groupList = GROUPS.filter((g) => groups.has(g)).join(",");
  lines.push({ key: "hooks_plan_ask", params: { agent: agents.length === 1 ? agents[0]! : "<id>", groups: groupList } }); // prettier-ignore
  return { files: files.map(({ content: _content, ...rest }) => rest), lines };
}

// oxlint-disable-next-line eslint/complexity -- one branch per subcommand
export function hooksCommand(args: readonly string[], context: HooksContext): HooksOutcome {
  const rest = args.slice(args.indexOf("hooks") + 1);
  const sub = rest[0];
  const { root, env } = context;
  if (sub === "rules") {
    const native = rules();
    const count = native["claude-code"].length + native.opencode.length;
    return { exitCode: 0, key: "hooks_rules", params: { count }, result: "rules", data: { rules: native } }; // prettier-ignore
  }
  if (sub === "status") {
    const word = (state: string) => stateWord(context.locale ?? "en", state);
    let report;
    try {
      report = status(root, env);
    } catch {
      report = { agents: {}, git: "absent", launch: "missing", active: false, outdated: [] };
    }
    const lines: { key: MessageKey; params: Record<string, string | number> }[] = [
      ...Object.entries(report.agents)
        .filter(([, per]) => Object.values(per).some((s) => s !== "absent"))
        .map(([agent, per]) => ({ key: "hooks_status_agent" as const, params: { agent, states: Object.entries(per).map(([g, s]) => `${g} ${word(s)}`).join(", ") } })), // prettier-ignore
      { key: "hooks_status_git", params: { state: word(report.git) } },
      { key: "hooks_status_launch", params: { state: word(report.launch), active: word(report.active ? "active" : "inactive") } }, // prettier-ignore
      ...(report.launch === "inside_root" ? [{ key: "hooks_launch_inside" as const, params: {} }] : []), // prettier-ignore
      ...(report.outdated.length ? [{ key: "hooks_outdated" as const, params: {} }] : []),
    ];
    return {
      exitCode: 0,
      key: "hooks_status_launch",
      result: "status",
      data: { ...report },
      lines,
    };
  }
  if (sub === "remove") {
    const all = rest.includes("--all");
    let agents: (Agent | "git")[];
    try {
      agents = all ? [...(parseAgents(undefined, true) ?? []), "git"] : (parseAgents(value(rest, "--agent"), false) ?? []); // prettier-ignore
    } catch {
      agents = [];
    }
    if (!agents.length) return usage;
    const removed = remove(root, agents);
    if (!removed.length) return { exitCode: 0, key: "hooks_removed_none", result: "removed", data: { files: [] } }; // prettier-ignore
    // the count is what changed; the line about a hand-changed file only when there was one
    const hand = removed.filter((f) => f.hand).map((f) => f.path);
    const lines: { key: MessageKey; params: Record<string, string | number> }[] = [{ key: "hooks_removed", params: { count: removed.length } }]; // prettier-ignore
    if (hand.length) lines.push({ key: "hooks_removed_hand", params: { paths: hand.join(", ") } });
    return { exitCode: 0, key: "hooks_removed", params: { count: removed.length }, result: "removed", data: { files: removed }, lines }; // prettier-ignore
  }
  if (sub !== "plan" && sub !== "install") return usage;
  const agents = parseAgents(value(rest, "--agent"), rest.includes("--all-agents"));
  if (!agents) return usage;
  if (sub === "plan") {
    const groups =
      parseGroups(value(rest, "--groups")) ??
      (agents.length === 1 ? groupsFor(root, agents[0]!) : inheritedGroups(root));
    const { files, lines } = planLines(root, agents, groups, env);
    return { exitCode: 0, key: "hooks_plan_ask", result: "planned", data: { agents, groups: GROUPS.filter((g) => groups.has(g)), files }, lines }; // prettier-ignore
  }
  // the person's no: the decision is recorded and nothing is installed (the plan stops coming back)
  if (value(rest, "--consent") === "none") {
    const record = readInstall(root) ?? { agents: [] };
    writeJsonFile(root, INSTALL_FILE, { ...record, declined_at: new Date().toISOString() });
    return { exitCode: 0, key: "hooks_declined", result: "declined", data: { agents, groups: [] } };
  }
  const consent = parseGroups(value(rest, "--consent"));
  if (!consent) return { exitCode: 2, key: "hooks_consent_missing", result: "consent_missing" };
  const done = install(root, { agents, groups: consent, cliPath: context.cliPath, env });
  const written = done.files.filter((f) => f.action === "create" || f.action === "update").length;
  const lines: { key: MessageKey; params: Record<string, string | number> }[] = [{ key: "hooks_installed", params: { agents: agents.join(", "), count: written } }]; // prettier-ignore
  for (const file of done.files.filter((f) => f.action === "skipped"))
    lines.push({
      key: "hooks_plan_skipped",
      params: { path: file.path, reason: file.reason ?? "" },
    });
  if (done.launch === "inside_root") lines.push({ key: "hooks_launch_inside", params: {} });
  // the agents load their hooks when a session starts (Codex showed none until reopened)
  if (written > 0) lines.push({ key: "hooks_reopen", params: {} });
  if (agents.includes("codex")) lines.push({ key: "hooks_trust_codex", params: {} });
  if (agents.includes("claude-code")) lines.push({ key: "hooks_trust_claude", params: {} });
  const git = gitLine(root, env);
  if (git) lines.push(git);
  return { exitCode: 0, key: "hooks_installed", params: { agents: agents.join(", "), count: written }, result: "installed", data: { agents, groups: GROUPS.filter((g) => consent.has(g)), files: done.files.map(({ content: _c, ...f }) => f), launch: done.launch }, lines }; // prettier-ignore
}

/** For `remotra init` on an existing project: the adapters of the commit, the groups their marks show,
 * and, with `--consent`, the install that recreates `launch.json` and the Git hooks without touching right adapters. */
export function initHooks(
  args: readonly string[],
  context: HooksContext,
): {
  agents: Agent[];
  groups: Group[];
  installed: boolean;
  lines: { key: MessageKey; params: Record<string, string | number> }[];
} {
  // prettier-ignore
  const agents = agentsInCommit(context.root);
  const lines: { key: MessageKey; params: Record<string, string | number> }[] = [];
  const git = gitLine(context.root, context.env);
  if (!agents.length) {
    // no adapter in the commit: while the person has not decided, init brings the plan back
    const undecided = hooksUndecided(context.root) ? [{ key: "hooks_undecided" as const, params: {} }] : []; // prettier-ignore
    return { agents, groups: [], installed: false, lines: [...(git ? [git] : []), ...undecided] };
  }
  const groups = inheritedGroups(context.root);
  const consent = parseGroups(value(args, "--consent"));
  if (consent) {
    install(context.root, { agents, groups: consent, cliPath: context.cliPath, env: context.env });
    return {
      agents,
      groups: GROUPS.filter((g) => consent.has(g)),
      installed: true,
      lines: git ? [git] : [],
    };
  }
  if (readInstall(context.root)) return { agents, groups: GROUPS.filter((g) => groups.has(g)), installed: false, lines: git ? [git] : [] }; // prettier-ignore
  lines.push(...planLines(context.root, agents, groups, context.env).lines);
  return { agents, groups: GROUPS.filter((g) => groups.has(g)), installed: false, lines };
}
