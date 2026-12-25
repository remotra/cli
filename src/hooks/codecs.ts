// The four agent formats of `remotra hook`: each codec turns the agent's event JSON into
// the normalized `HookEvent` and the CLI's `HookResult` back into the agent's output. The decision is the same in the
// four; only the shape changes. The shapes come from the payloads recorded in `test/fixtures/hooks/`.
import { isAbsolute, join } from "node:path";
import { type EditStep, type FileEdit, patchSteps } from "./approvals.ts";

export const AGENTS = ["claude-code", "codex", "opencode", "antigravity"] as const;
export type Agent = (typeof AGENTS)[number];
export const isAgent = (value: string | undefined): value is Agent =>
  value !== undefined && (AGENTS as readonly string[]).includes(value);

export const EVENTS = ["session_start", "after_compaction", "turn_start", "turn_end", "before_tool", "after_tool"] as const; // prettier-ignore
export type NormalizedEvent = (typeof EVENTS)[number];
export const isEvent = (value: string | undefined): value is NormalizedEvent =>
  value !== undefined && (EVENTS as readonly string[]).includes(value);

export type ToolKind = "read" | "write" | "shell" | "other";

export interface HookEvent {
  readonly agent: Agent;
  readonly event: NormalizedEvent;
  readonly session: string;
  /** The agent's working directory for the call, absolute. */
  readonly cwd: string | null;
  readonly tool: {
    readonly kind: ToolKind;
    readonly name: string;
    readonly paths: readonly string[];
    readonly command: string | null;
    /** What a write would do to each file, for the guard of the person's approval; kept only in memory. */
    readonly edits?: readonly FileEdit[];
  };
  /** Antigravity's `PreInvocation` runs before every model call; only the first of a turn counts as a turn. */
  readonly firstOfTurn: boolean;
}

export type Decision = "none" | "allow" | "deny" | "ask";

export interface HookResult {
  readonly decision: Decision;
  /** The text to the agent, in English, from the closed catalog. */
  readonly reason: string | null;
  /** Up to 2,000 characters; never file content. */
  readonly context: string | null;
  /** The line to the person. */
  readonly notice: string | null;
}

export const NOTHING: HookResult = { decision: "none", reason: null, context: null, notice: null };

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const str = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const absolute = (path: string, cwd: string | null): string =>
  isAbsolute(path) || cwd === null ? path : join(cwd, path);

/** The file paths an `apply_patch` touches (Codex): the `Add`, `Update`, `Delete` and `Move to` headers. */
export function patchPaths(patch: string): string[] {
  const out: string[] = [];
  for (const match of patch.matchAll(
    /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm,
  ))
    out.push(match[1]!.trim());
  return out;
}

const CLAUDE_TOOLS: Record<string, ToolKind> = { Read: "read", Write: "write", Edit: "write", MultiEdit: "write", NotebookEdit: "write", Bash: "shell" }; // prettier-ignore
const CODEX_TOOLS: Record<string, ToolKind> = { apply_patch: "write", Bash: "shell", exec_command: "shell", shell: "shell", Edit: "write", Write: "write" }; // prettier-ignore
const ANTIGRAVITY_TOOLS: Record<string, ToolKind> = { read_file: "read", write_file: "write", edit_file: "write", run_command: "shell" }; // prettier-ignore
const OPENCODE_TOOLS: Record<string, ToolKind> = { read: "read", write: "write", edit: "write", patch: "write", multiedit: "write", shell: "shell", bash: "shell" }; // prettier-ignore

const commandText = (value: unknown): string | null =>
  Array.isArray(value) ? value.filter((v) => typeof v === "string").join(" ") : str(value);

type Tool = HookEvent["tool"];

/** A text field, the empty one included: writing an empty text is a change too. */
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** A passage that takes the place of another, or `null` when one of the two is missing. */
const passage = (from: unknown, to: unknown, all = false): EditStep[] | null => {
  const [old, now] = [text(from), text(to)];
  return old === null || now === null ? null : [{ from: old, to: now, all }];
};

/** The steps of a list of edits, or `null` when one of them cannot be read. */
function passages(list: readonly unknown[]): EditStep[] | null {
  const steps = list.map((item) => {
    const e = obj(item);
    return passage(e["old_string"] ?? e["oldString"], e["new_string"] ?? e["newString"], (e["replace_all"] ?? e["replaceAll"]) === true); // prettier-ignore
  });
  return steps.some((s) => s === null) ? null : steps.flatMap((s) => s!);
}

/** The change of a file tool that says the whole text, one passage or a list of them, by the names the agents use. */
function toolSteps(args: Json): EditStep[] | null {
  const whole = text(args["content"] ?? args["Content"]);
  if (whole !== null) return [{ whole }];
  if (Array.isArray(args["edits"])) return passages(args["edits"]);
  if (args["Target"] !== undefined) return passage(args["Target"], args["Replacement"]);
  return passages([args]);
}

const withEdit = (tool: Tool, args: Json): Tool =>
  tool.kind === "write"
    ? { ...tool, edits: tool.paths.map((path) => ({ path, steps: toolSteps(args) })) }
    : tool;

/** Codex's `apply_patch`, file by file: a new file is its added lines; an update, its hunks; a deletion changes no state. */
export function patchEdits(patch: string): FileEdit[] {
  const out: FileEdit[] = [];
  const parts = patch.replace(/\r\n?/g, "\n").split(/^\*\*\* (?=(?:Add|Update|Delete) File: |End Patch)/m); // prettier-ignore
  for (const part of parts) {
    const head = /^(Add|Update) File: (.+)\n/.exec(part);
    if (!head) continue;
    const body = part.slice(head[0].length);
    const added = () => body.split("\n").filter((l) => l.startsWith("+")).map((l) => l.slice(1)).join("\n"); // prettier-ignore
    const steps = head[1] === "Add" ? [{ whole: added() }] : patchSteps(/^@@/m.test(body) ? body : `@@\n${body}`); // prettier-ignore
    out.push({ path: head[2]!.trim(), steps });
  }
  return out;
}
const fileTool = (kind: ToolKind, name: string, path: string | null, cwd: string | null, command: string | null): Tool => ({ kind, name, paths: path ? [absolute(path, cwd)] : [], command }); // prettier-ignore

function claudeTool(input: Json, cwd: string | null): Tool {
  const name = str(input["tool_name"]) ?? "";
  const args = obj(input["tool_input"]);
  return withEdit(fileTool(CLAUDE_TOOLS[name] ?? "other", name, str(args["file_path"]) ?? str(args["notebook_path"]), cwd, commandText(args["command"])), args); // prettier-ignore
}

function codexTool(input: Json, cwd: string | null): Tool {
  const name = str(input["tool_name"]) ?? "";
  const args = obj(input["tool_input"]);
  const kind = CODEX_TOOLS[name] ?? "other";
  if (name !== "apply_patch") return withEdit(fileTool(kind, name, str(args["file_path"]), cwd, commandText(args["command"] ?? args["cmd"])), args); // prettier-ignore
  const patch = str(args["command"]) ?? str(args["patch"]) ?? str(args["input"]) ?? "";
  return {
    kind,
    name,
    paths: patchPaths(patch).map((p) => absolute(p, cwd)),
    command: null,
    edits: patchEdits(patch).map((edit) => ({ ...edit, path: absolute(edit.path, cwd) })),
  };
}

function antigravityTool(input: Json, cwd: string | null): Tool {
  const call = obj(input["toolCall"]);
  const name = str(call["name"]) ?? "";
  const args = obj(call["args"]);
  const path = str(args["Path"]) ?? str(args["TargetFile"]) ?? str(args["AbsolutePath"]);
  return withEdit(fileTool(ANTIGRAVITY_TOOLS[name] ?? "other", name, path, str(args["Cwd"]) ?? cwd, commandText(args["CommandLine"])), args); // prettier-ignore
}

/** The patches OpenCode shows with a permission to edit, one per file, in the order of the files it asks about. */
function openCodeEdits(input: Json, paths: readonly string[]): FileEdit[] {
  const shown = obj(input["metadata"])["files"];
  const files = Array.isArray(shown) ? shown.map(obj) : [];
  if (files.length !== paths.length) return [];
  return files.map((file, at) => {
    const patch = text(file["patch"]);
    return { path: paths[at]!, steps: patch === null ? null : patchSteps(patch) };
  });
}

const OPENCODE_ACTIONS: Record<string, ToolKind> = { read: "read", edit: "write", shell: "shell", bash: "shell" }; // prettier-ignore

/** OpenCode: the plugin forwards the permission event (`action`, `resources`) or the tool event (`tool`, `input`). */
function openCodeTool(input: Json, cwd: string | null): Tool {
  const action = str(input["action"]);
  if (action === null) {
    const name = str(input["tool"]) ?? "";
    const args = obj(input["input"]);
    return withEdit(fileTool(OPENCODE_TOOLS[name] ?? "other", name, str(args["path"]) ?? str(args["filePath"]), cwd, commandText(args["command"])), args); // prettier-ignore
  }
  const kind = OPENCODE_ACTIONS[action] ?? "other";
  const resources = Array.isArray(input["resources"]) ? input["resources"].filter((r): r is string => typeof r === "string") : []; // prettier-ignore
  if (kind === "shell")
    return { kind, name: action, paths: [], command: resources.join(" ") || null };
  const paths = resources.map((r) => absolute(r, cwd));
  return { kind, name: action, paths, command: null, edits: openCodeEdits(input, paths) };
}

const TOOL_DECODERS: Record<Agent, (input: Json, cwd: string | null) => Tool> = { "claude-code": claudeTool, codex: codexTool, antigravity: antigravityTool, opencode: openCodeTool }; // prettier-ignore

/** The agent's session identity, from the field each one sends. */
function sessionOf(agent: Agent, input: Json): string {
  const value =
    agent === "antigravity"
      ? input["conversationId"]
      : agent === "opencode"
        ? input["sessionID"]
        : input["session_id"];
  return str(value) ?? "unknown";
}

function cwdOf(agent: Agent, input: Json): string | null {
  if (agent === "opencode") return str(input["directory"]);
  return str(input["cwd"]);
}

/**
 * The normalized event. The adapter names the event; the codec only refines it: a Claude Code or Codex `SessionStart`
 * with `source: compact` is `after_compaction`.
 */
export function decode(agent: Agent, event: NormalizedEvent, input: unknown): HookEvent {
  const json = obj(input);
  const cwd = cwdOf(agent, json);
  const refined: NormalizedEvent =
    event === "session_start" && json["source"] === "compact" ? "after_compaction" : event;
  const tool =
    refined === "before_tool" || refined === "after_tool"
      ? TOOL_DECODERS[agent](json, cwd)
      : { kind: "other" as const, name: "", paths: [], command: null };
  const invocation = json["invocationNum"];
  return {
    agent,
    event: refined,
    session: sessionOf(agent, json),
    cwd,
    tool,
    firstOfTurn: agent !== "antigravity" || invocation === undefined || invocation === 0,
  };
}

const CLAUDE_EVENT: Record<NormalizedEvent, string> = {
  session_start: "SessionStart",
  after_compaction: "SessionStart",
  turn_start: "UserPromptSubmit",
  turn_end: "Stop",
  before_tool: "PreToolUse",
  after_tool: "PostToolUse",
};

/**
 * The agent's output for the CLI's decision; an empty string when there is nothing to say (the agents read an empty
 * output as «no opinion»).
 */
export function encode(agent: Agent, event: NormalizedEvent, result: HookResult): string {
  if (agent === "opencode") return encodeOpenCode(result);
  if (agent === "antigravity") return encodeAntigravity(event, result);
  return encodeClaudeLike(agent, event, result);
}

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;
const blocks = (result: HookResult): boolean =>
  result.decision === "deny" || result.decision === "ask";

/** OpenCode: the plugin translates this neutral shape; it has no rule of its own. */
function encodeOpenCode(result: HookResult): string {
  if (result.decision === "none" && !result.context && !result.notice) return "";
  return line({ decision: result.decision, reason: result.reason, context: result.context, notice: result.notice }); // prettier-ignore
}

function encodeAntigravity(event: NormalizedEvent, result: HookResult): string {
  if (event === "before_tool" && blocks(result)) return line({ decision: result.decision, reason: result.reason ?? "" }); // prettier-ignore
  if (result.context && (event === "session_start" || event === "turn_start"))
    return line({ injectSteps: [{ systemMessage: { systemMessage: result.context } }] });
  return "";
}

function encodeClaudeLike(
  agent: "claude-code" | "codex",
  event: NormalizedEvent,
  result: HookResult,
): string {
  // prettier-ignore
  const out: Json = {};
  const specific: Json = { hookEventName: CLAUDE_EVENT[event] };
  if (event === "before_tool" && agent === "codex" && result.decision === "ask") {
    // Codex has no `ask`: the person sees the line, the agent gets the reason, and the call goes on
    if (result.notice) out["systemMessage"] = result.notice;
    if (result.reason) specific["additionalContext"] = result.reason;
  } else if (event === "before_tool" && blocks(result)) {
    specific["permissionDecision"] = result.decision;
    specific["permissionDecisionReason"] = result.reason ?? "";
  }
  if (result.context && event !== "turn_end") specific["additionalContext"] = result.context;
  if (result.notice && event === "turn_end") out["systemMessage"] = result.notice;
  if (Object.keys(specific).length > 1) out["hookSpecificOutput"] = specific;
  return Object.keys(out).length ? line(out) : "";
}
