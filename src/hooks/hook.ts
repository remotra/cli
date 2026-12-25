// `remotra hook <event> --agent <id>`: reads the agent's event
// JSON, decides by the normalized event and answers in the agent's shape. It never reads the transcript, never opens a
// network connection, and never puts file content in its output. Help fails open (any error: exit 0, no output); only
// a guard on a protected target fails closed.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type Locale, type MessageKey, format } from "../messages.ts";
import { currentStage } from "../stage.ts";
import {
  adaptersPresent,
  combine,
  digestOf,
  hooksActiveHere,
  isDue,
  localItems,
  personItems,
  personLine,
  render,
  stagesOf,
} from "./attention.ts";
import {
  type Agent,
  type HookEvent,
  type HookResult,
  type NormalizedEvent,
  NOTHING,
  decode,
  encode,
  isAgent,
  isEvent,
} from "./codecs.ts";
import { dossierView } from "./dossier-view.ts";
import { rawNamesWatched } from "./approvals.ts";
import { REASONS, guardDecision, rawTouchesProtected, touchesProtected, touchesWatched } from "./guards.ts"; // prettier-ignore
import { type HookMarks, findProjectRoot, projectLocale, readMarks, writeMarks } from "./state.ts";
import { autoSyncState } from "./sync-batch.ts";

/** The guard's internal time limit: past it, a guard on a protected target denies. */
export const GUARD_LIMIT_MS = 250;
export const CONTEXT_LIMIT = 2000;

export interface HookDeps {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin: string;
  readonly now: () => number;
  readonly platform: NodeJS.Platform;
  readonly locale: Locale;
  /** Starts the grouped `sync` after an edit under `dossier/`; tests replace it. */
  readonly scheduleSync?: (root: string) => void;
  /** Test seam: runs inside the guard, before the decision (an injected error or delay). */
  readonly guardProbe?: () => void;
}

export interface HookOutput {
  readonly exitCode: number;
  readonly stdout: string;
}

const SILENT: HookOutput = { exitCode: 0, stdout: "" };

/** The guard reasons, which the person also sees (the agent's confirmation and block lines), in the project's language. */
const REASON_KEY = new Map<string, MessageKey>([
  [REASONS.graph, "hook_guard_graph"],
  [REASONS.env, "hook_guard_env"],
  [REASONS.legal, "hook_guard_legal"],
  [REASONS.legalDenied, "hook_guard_legal_denied"],
  [REASONS.legalOpen, "hook_guard_legal_open"],
  [REASONS.approval, "hook_guard_approval"],
  [REASONS.failed, "hook_guard_failed"],
]);
/** The line the person sees where the agent has no `ask` (Codex), by the reason. */
const ASK_NOTICE = new Map<string | null, MessageKey>([
  [REASONS.legal, "hook_legal_notice"],
  [REASONS.approval, "hook_approval_notice"],
]);
const localized = (result: HookResult, locale: Locale): HookResult => {
  const key = result.reason === null ? undefined : REASON_KEY.get(result.reason);
  return key ? { ...result, reason: format(locale, key) } : result;
};

const failedClosed = (): HookResult => ({ decision: "deny", reason: REASONS.failed, context: null, notice: null }); // prettier-ignore

function guard(event: HookEvent, root: string, deps: HookDeps): HookResult {
  const isProtected = touchesProtected(event, root, deps.platform);
  try {
    const started = deps.now();
    deps.guardProbe?.();
    const decided = guardDecision(event, root, deps.platform, started);
    if (isProtected && deps.now() - started > GUARD_LIMIT_MS) return failedClosed();
    return decided ? withNotice(decided, deps.locale) : NOTHING;
  } catch {
    if (isProtected) return failedClosed();
    return touchesWatched(event, root, deps.platform) ? asks(deps.locale) : NOTHING;
  }
}

/** An `ask` with the line the person sees where the agent has none. */
function withNotice(decided: HookResult, locale: Locale): HookResult {
  const notice = decided.decision === "ask" ? ASK_NOTICE.get(decided.reason) : undefined;
  return notice ? { ...decided, notice: format(locale, notice) } : decided;
}
/** What a failure of the approval's guard answers on one of its files: the question, never a refusal. */
const asks = (locale: Locale): HookResult => withNotice({ decision: "ask", reason: REASONS.approval, context: null, notice: null }, locale); // prettier-ignore

const iso = (ms: number): string => new Date(ms).toISOString();

/** The summary for this machine: the local items (with the state of the automatic sync) and the stored server summary. */
function summary(root: string, marks: HookMarks, deps: HookDeps) {
  const inactive = adaptersPresent(root) && !hooksActiveHere(root);
  const auto = autoSyncState(root, marks, deps.now()).item;
  const items = combine(
    [...localItems({ root, marks, now: deps.now(), env: deps.env, platform: deps.platform, hooksInactive: inactive, inHook: true }), ...(auto ? [auto] : [])], // prettier-ignore
    marks.attention?.items ?? [],
  );
  return { items, digest: digestOf(items), inactive };
}

function projectId(root: string): string | null {
  try {
    const value = (JSON.parse(readFileSync(join(root, "remotra.json"), "utf8")) as { project_id?: unknown }).project_id; // prettier-ignore
    return typeof value === "string" ? value.slice(0, 128) : null;
  } catch {
    return null;
  }
}

const ageOf = (since: string | undefined, now: number): string => {
  const at = Date.parse(since ?? "");
  if (Number.isNaN(at)) return "never";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  return minutes < 120 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

/** The context of the session start and after compaction: addresses, codes and counts only. */
function startContext(root: string, marks: HookMarks, deps: HookDeps) {
  const now = deps.now();
  const { items, digest, inactive } = summary(root, marks, deps);
  const stages = stagesOf(root);
  const stage = currentStage(root);
  const lines = [
    `Remotra project ${projectId(root) ?? "(no project id)"}; stages: ${stages.length ? stages.join(", ") : "none yet"}${stage ? `; current: ${stage}` : ""}.`, // prettier-ignore
    `Last summary from the server: ${ageOf(marks.attention?.received_at, now)}. Working copy: ${marks.dirty_since ? "edited after the last sync" : "synced"}.`, // prettier-ignore
    `Hooks on this machine: ${inactive ? "inactive" : "active"}.`,
  ];
  if (items.length) lines.push(render(items));
  lines.push(
    "Ask the Remotra MCP for `status`, resume the unit in progress with `next`, and check the diff and the evidence before going on.", // prettier-ignore
  );
  let text = lines.join("\n");
  if (text.length > CONTEXT_LIMIT) text = text.slice(0, CONTEXT_LIMIT);
  return { text, digest };
}

function withSession(
  marks: HookMarks,
  session: string,
  mark: HookMarks["sessions"][string],
): HookMarks {
  return { ...marks, sessions: { ...marks.sessions, [session]: mark } };
}

/** Whether a written path is under `dossier/` of the root. */
const underDossier = (root: string, path: string): boolean => {
  const rel = relative(root, path).split(/[\\/]+/);
  return rel[0] === "dossier" && rel.length > 1;
};

// oxlint-disable-next-line eslint/complexity -- one branch per normalized event, each short
function lifecycle(event: HookEvent, root: string, deps: HookDeps): HookResult {
  const now = deps.now();
  let marks = readMarks(root);
  if (event.event === "after_tool") {
    if (event.tool.kind === "shell") {
      // a shell call names no path: it edited dossier/ when a file there has another size or time since the last look; at
      // the first look, when one is newer than the last upload
      const seen = dossierView(root);
      if (seen === null || seen.view === marks.dossier_view) return NOTHING;
      const first = typeof marks.dossier_view !== "string";
      marks = { ...marks, dossier_view: seen.view };
      if (first && !seen.newer) {
        writeMarks(root, marks, now);
        return NOTHING;
      }
    } else if (event.tool.kind !== "write" || !event.tool.paths.some((p) => underDossier(root, p))) return NOTHING; // prettier-ignore
    writeMarks(root, { ...marks, dirty_since: marks.dirty_since ?? iso(now), last_edit_at: iso(now) }, now); // prettier-ignore
    deps.scheduleSync?.(root);
    return NOTHING;
  }
  marks = { ...marks, delivered_at: iso(now) };
  // an overdue automatic sync (its detached process killed, or never started): started again once, without waiting
  if (deps.scheduleSync && autoSyncState(root, marks, now).restart) {
    marks = { ...marks, auto_sync: { ...marks.auto_sync, catchup_at: iso(now) } };
    writeMarks(root, marks, now);
    deps.scheduleSync(root);
  }
  const previous = marks.sessions[event.session];
  if (event.event === "session_start" || event.event === "after_compaction") {
    // the model forgot what it saw: the mark restarts with what this context carries
    const { text, digest } = startContext(root, marks, deps);
    writeMarks(root, withSession(marks, event.session, { last_shown_digest: digest, last_shown_at: iso(now), shown_count_since: 0, last_noticed_digest: previous?.last_noticed_digest ?? null }), now); // prettier-ignore
    return { ...NOTHING, context: text };
  }
  const { items, digest } = summary(root, marks, deps);
  if (event.event === "turn_end") {
    // the person reads only what depends on them, once per session and per change; the rest goes to the agent alone
    const own = personItems(items, marks.dirty_since !== null);
    const ownDigest = digestOf(own);
    const fresh = own.length > 0 && previous?.last_noticed_digest !== ownDigest;
    const mark = { last_shown_digest: previous?.last_shown_digest ?? null, last_shown_at: previous?.last_shown_at ?? null, shown_count_since: previous?.shown_count_since ?? 0, last_noticed_digest: fresh ? ownDigest : (previous?.last_noticed_digest ?? null) }; // prettier-ignore
    writeMarks(root, withSession(marks, event.session, mark), now);
    if (!fresh) return NOTHING;
    const notice = event.agent === "claude-code" || event.agent === "codex" ? personLine(own, deps.locale) : null; // prettier-ignore
    return { ...NOTHING, notice };
  }
  // turn_start: the stored notice goes to the agent once; the agent without `after_compaction` (Antigravity) also gets
  // the bounded repetition, counted in turns
  const counted = event.firstOfTurn
    ? (previous?.shown_count_since ?? 0) + 1
    : (previous?.shown_count_since ?? 0);
  const repeat = event.agent === "antigravity";
  const markNow = previous ? { ...previous, shown_count_since: counted } : undefined;
  if (items.length === 0 || !isDue(digest, markNow, now, repeat)) {
    writeMarks(root, withSession(marks, event.session, markNow ?? { last_shown_digest: null, last_shown_at: null, shown_count_since: counted }), now); // prettier-ignore
    return NOTHING;
  }
  writeMarks(root, withSession(marks, event.session, { last_shown_digest: digest, last_shown_at: iso(now), shown_count_since: 0, last_noticed_digest: previous?.last_noticed_digest ?? null }), now); // prettier-ignore
  return { ...NOTHING, context: render(items) };
}

/** Parses `hook <event> --agent <id>`; anything else is silent. */
function parse(args: readonly string[]): { event: NormalizedEvent; agent: Agent } | null {
  const at = args.indexOf("hook");
  const event = args[at + 1];
  const agent = args[args.indexOf("--agent") + 1];
  if (at < 0 || !isEvent(event) || args.indexOf("--agent") < 0 || !isAgent(agent)) return null;
  return { event, agent };
}

const closed = (agent: Agent, locale: Locale): HookOutput => ({ exitCode: 0, stdout: encode(agent, "before_tool", localized(failedClosed(), locale)) }); // prettier-ignore
const asked = (agent: Agent, locale: Locale): HookOutput => ({ exitCode: 0, stdout: encode(agent, "before_tool", localized(asks(locale), locale)) }); // prettier-ignore
/** The answer to a tool call only the raw text is left of. */
const byRawText = (agent: Agent, deps: HookDeps): HookOutput => {
  if (rawTouchesProtected(deps.stdin)) return closed(agent, deps.locale);
  return rawNamesWatched(deps.stdin) ? asked(agent, deps.locale) : SILENT;
};
const rootOf = (event: HookEvent, deps: HookDeps) => findProjectRoot(deps.env["REMOTRA_HOOK_ROOT"] || event.cwd || deps.cwd); // prettier-ignore

/** After an error outside the guard's own decision: help is silent; a tool call closes only on a protected target, and asks only on a file of the person's approval. */
function afterError(
  parsed: { event: NormalizedEvent; agent: Agent },
  input: unknown,
  deps: HookDeps,
): HookOutput {
  // prettier-ignore
  if (parsed.event !== "before_tool") return SILENT;
  try {
    const event = decode(parsed.agent, parsed.event, input);
    const root = rootOf(event, deps);
    if (root === null) return byRawText(parsed.agent, deps);
    const locale = projectLocale(root, deps.locale);
    if (touchesProtected(event, root, deps.platform)) return closed(parsed.agent, locale);
    return touchesWatched(event, root, deps.platform) ? asked(parsed.agent, locale) : SILENT;
  } catch {
    return byRawText(parsed.agent, deps);
  }
}

export function hookCommand(args: readonly string[], deps: HookDeps): HookOutput {
  if (deps.env["REMOTRA_HOOKS"] === "off") return SILENT;
  const parsed = parse(args);
  if (!parsed) return SILENT;
  let input: unknown;
  try {
    input = JSON.parse(deps.stdin);
  } catch {
    // an input out of shape: the guard fails closed only if the raw text names a protected target, and asks if it names
    // one of the files of the person's approval
    return parsed.event === "before_tool" ? byRawText(parsed.agent, deps) : SILENT;
  }
  try {
    const event = decode(parsed.agent, parsed.event, input);
    const root = rootOf(event, deps);
    if (root === null) return SILENT;
    const here = { ...deps, locale: projectLocale(root, deps.locale) };
    const result = event.event === "before_tool" ? guard(event, root, here) : lifecycle(event, root, here); // prettier-ignore
    return {
      exitCode: 0,
      stdout: encode(parsed.agent, event.event, localized(result, here.locale)),
    };
  } catch {
    return afterError(parsed, input, deps);
  }
}
