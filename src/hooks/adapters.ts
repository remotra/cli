// The thin adapters of each agent (the hooks design): each one only runs
// the fixed loader with the event, and the loader runs the installed CLI. No adapter holds a rule: the native rules
// come from `nativeRules()`, the same list `remotra hooks rules --json` exports. Every Remotra entry
// carries the mark `remotra-hook`, so the merge keeps the person's entries and `remove` takes only the marked ones.
import type { Agent, NormalizedEvent } from "./codecs.ts";
import { HOOK_MARK, LOADER } from "./loader.ts";
import type { Group } from "./state.ts";

export { LOADER };

export const loaderCommand = (args: readonly string[]): string =>
  `node -e "${LOADER}" ${HOOK_MARK} ${args.join(" ")}`;

export const eventCommand = (event: NormalizedEvent, agent: Agent): string =>
  loaderCommand([event, "--agent", agent]);

/** The groups and what each one does, in one sentence (the consent plan). */
export const GROUP_PURPOSE: Record<Group, string> = {
  context: "rereads the project state when the session opens and after compaction",
  turn: "tells the agent, once, what became pending at the end of the previous turn",
  sync: "runs one grouped `remotra sync` 20 s after the last edit under dossier/",
  git: "refuses a commit with a secret, a .env or a broken graph record, and a push with a broken relation",
  guards: "denies hand edits of graph/ and reading .env, and asks before writing legal/",
};

/** The native rules, in each agent's own syntax (Claude Code and OpenCode only). */
export function nativeRules(): {
  "claude-code": string[];
  opencode: { action: string; resource: string; effect: string }[];
} {
  // prettier-ignore
  return {
    "claude-code": ["Read(**/.env)", "Edit(/graph/**)"],
    opencode: [
      { action: "read", resource: "*.env", effect: "deny" },
      { action: "edit", resource: "graph/*", effect: "deny" },
    ],
  };
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const marked = (value: unknown): boolean => JSON.stringify(value ?? null).includes(HOOK_MARK);

/** The file each agent's adapter lives in, at the project root (an exception of the anatomy, like `.github/`). */
export const ADAPTER_FILES: Record<Agent, readonly string[]> = {
  "claude-code": [".claude/settings.json"],
  codex: [".codex/hooks.json"],
  antigravity: [".agents/hooks.json"],
  opencode: [".opencode/plugins/remotra.js", ".opencode/opencode.json"],
};

const handler = (command: string, extra: Json = {}): Json => ({ type: "command", command, ...extra }); // prettier-ignore

/** The Claude Code and Codex hook entries per event name, for the consented groups. */
function claudeLikeEntries(
  agent: "claude-code" | "codex",
  groups: ReadonlySet<Group>,
): Record<string, Json[]> {
  // prettier-ignore
  const out: Record<string, Json[]> = {};
  const add = (name: string, entry: Json) => (out[name] ??= []).push(entry);
  const cmd = (event: NormalizedEvent) => eventCommand(event, agent);
  if (groups.has("context")) add("SessionStart", { hooks: [handler(cmd("session_start"))] });
  if (groups.has("turn")) {
    add("UserPromptSubmit", { hooks: [handler(cmd("turn_start"))] });
    add("Stop", { hooks: [handler(cmd("turn_end"))] });
  }
  const writes = agent === "claude-code" ? "Write|Edit|NotebookEdit" : "apply_patch";
  if (groups.has("guards")) {
    // only the write guards fail closed when the CLI is missing, never `Read` nor `Bash` (a clone without Node still reads)
    const block = agent === "claude-code" ? { onFailure: "block" } : {};
    add("PreToolUse", { matcher: writes, hooks: [handler(cmd("before_tool"), block)] });
    add("PreToolUse", { matcher: agent === "claude-code" ? "Read|Bash" : "Bash|exec_command", hooks: [handler(cmd("before_tool"))] }); // prettier-ignore
  }
  // the shell tool too: an edit by the shell under dossier/ also schedules the sync (the hook looks at Git's view)
  if (groups.has("sync"))
    add("PostToolUse", { matcher: agent === "claude-code" ? `${writes}|Bash` : `${writes}|Bash|exec_command`, hooks: [handler(cmd("after_tool"))] }); // prettier-ignore
  return out;
}

/** Merges the Remotra entries into a Claude Code or Codex file: the person's entries stay, the marked ones are replaced. */
export function mergeClaudeLike(
  agent: "claude-code" | "codex",
  current: Json,
  groups: ReadonlySet<Group>,
): Json {
  // prettier-ignore
  const hooks: Json = isObj(current["hooks"]) ? { ...current["hooks"] } : {};
  for (const [name, list] of Object.entries(hooks))
    if (Array.isArray(list)) {
      const kept = list.filter((entry) => !marked(entry));
      if (kept.length) hooks[name] = kept;
      else delete hooks[name];
    }
  for (const [name, entries] of Object.entries(claudeLikeEntries(agent, groups)))
    hooks[name] = [...((hooks[name] as Json[] | undefined) ?? []), ...entries];
  const out: Json = { ...current };
  if (Object.keys(hooks).length) out["hooks"] = hooks;
  else delete out["hooks"];
  if (agent === "claude-code") {
    const rules = nativeRules()["claude-code"];
    const permissions: Json = isObj(current["permissions"]) ? { ...current["permissions"] } : {};
    const deny = (Array.isArray(permissions["deny"]) ? permissions["deny"] : []).filter((r) => !rules.includes(r as string)); // prettier-ignore
    if (groups.has("guards")) deny.push(...rules);
    if (deny.length) permissions["deny"] = deny;
    else delete permissions["deny"];
    if (Object.keys(permissions).length) out["permissions"] = permissions;
    else delete out["permissions"];
  }
  return out;
}

const antigravityHandler = (event: NormalizedEvent): Json =>
  handler(eventCommand(event, "antigravity"));

/** Merges the Antigravity file: one named hook, `remotra-hook`, with the events of the consented groups. */
export function mergeAntigravity(current: Json, groups: ReadonlySet<Group>): Json {
  const out: Json = { ...current };
  delete out[HOOK_MARK];
  const cmd = antigravityHandler;
  const ours: Json = {};
  if (groups.has("context")) ours["SessionStart"] = [cmd("session_start")];
  if (groups.has("turn")) {
    ours["PreInvocation"] = [cmd("turn_start")];
    ours["Stop"] = [cmd("turn_end")];
  }
  if (groups.has("guards"))
    ours["PreToolUse"] = [{ matcher: "read_file|write_file|edit_file|run_command", hooks: [cmd("before_tool")] }]; // prettier-ignore
  if (groups.has("sync")) ours["PostToolUse"] = [{ matcher: "write_file|edit_file|run_command", hooks: [cmd("after_tool")] }]; // prettier-ignore
  if (Object.keys(ours).length) out[HOOK_MARK] = ours;
  return out;
}

/** Merges the OpenCode configuration (`.opencode/opencode.json`): only the native rules of the guards. */
export function mergeOpenCodeConfig(current: Json, groups: ReadonlySet<Group>): Json {
  const rules = nativeRules().opencode;
  const same = (a: unknown, b: Json) => isObj(a) && a["action"] === b["action"] && a["resource"] === b["resource"] && a["effect"] === b["effect"]; // prettier-ignore
  const list = (Array.isArray(current["permissions"]) ? current["permissions"] : []).filter((r) => !rules.some((rule) => same(r, rule))); // prettier-ignore
  if (groups.has("guards")) list.push(...rules);
  const out: Json = { ...current };
  if (list.length) out["permissions"] = list;
  else delete out["permissions"];
  return out;
}

/**
 * The OpenCode plugin (API V2, the one OpenCode 2.4 loads from `.opencode/plugins/`). Its only condition is the
 * translation of the CLI's decision; every hook swallows its own error, so a failing CLI never bars the person's
 * message nor a tool call.
 */
export function openCodePlugin(groups: ReadonlySet<Group>): string {
  const lines = [
    `// ${HOOK_MARK}: written by \`remotra hooks install\`; the logic lives in the remotra CLI. Do not edit by hand.`,
    `import { spawn } from "node:child_process";`,
    `import { existsSync, realpathSync, statSync } from "node:fs";`,
    `import { homedir } from "node:os";`,
    `import { delimiter, dirname, isAbsolute, join, sep } from "node:path";`,
    `const LOADER = ${JSON.stringify(LOADER)};`,
    // `node` from the PATH alone, never a file of the project: a bare name is looked for in the current folder too. Every
    // project the folder is in counts, as in `projectFolders` (`program.ts`): a marker planted deeper hides none of them.
    // A folder is known by its number on the disk, as in the loader, and not by how it is written.
    `const real = (path) => { try { return realpathSync.native(path); } catch { return path; } };`,
    `const id = (path) => { try { const at = statSync(path, { bigint: true }); return at.ino ? at.dev + ":" + at.ino : real(path); } catch { return path; } };`, // prettier-ignore
    `const up = (dir) => (dirname(dir) === dir ? [dir] : [dir, ...up(dirname(dir))]);`,
    `const around = (path) => [...up(path), ...up(real(path))];`,
    `const projects = (dir) => {`,
    `  const person = up(real(homedir())).map(id);`,
    `  const marked = around(dir).filter((at) => existsSync(join(at, "remotra.json")) || (existsSync(join(at, ".git")) && !person.includes(id(at)))).map(id);`, // prettier-ignore
    `  return new Set(marked.length || person.includes(id(dir)) ? marked : [id(dir)]);`,
    `};`,
    `const NODE = (dir) => {`,
    `  const own = projects(dir);`,
    `  const file = process.platform === "win32" ? "node.exe" : "node";`,
    `  return (process.env.PATH ?? process.env.Path ?? "").split(delimiter).map((entry) => entry.replaceAll('"', "")).filter((entry) => (process.platform === "win32" ? /^([A-Za-z]:|\\\\\\\\)/.test(entry) : true) && isAbsolute(entry)).map((entry) => join(entry, file)).find((path) => existsSync(path) && !around(path).some((at) => own.has(id(at))));`, // prettier-ignore
    `};`,
    `const call = (dir, event, payload) => new Promise((done) => {`,
    `  try {`,
    `    const child = spawn(NODE(dir) ?? "", ["-e", LOADER, "${HOOK_MARK}", event, "--agent", "opencode"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });`, // prettier-ignore
    `    let out = "";`,
    `    child.stdout.on("data", (chunk) => (out += chunk));`,
    `    child.on("error", () => done(null));`,
    `    child.on("close", () => { try { done(out ? JSON.parse(out) : null); } catch { done(null); } });`,
    // a hook that ends before it reads what happened is not an error of the agent
    `    child.stdin.on("error", () => {});`,
    `    child.stdin.end(JSON.stringify({ ...payload, directory: dir }));`,
    `  } catch { done(null); }`,
    `});`,
    `export default {`,
    `  id: "${HOOK_MARK}",`,
    `  async setup(ctx) {`,
    `    const dir = ctx.location?.directory ?? process.cwd();`,
    `    const put = async (sessionID, key, value) => { try { if (value) await ctx.session.instructions.entry.put({ sessionID, key, value }); } catch {} };`, // prettier-ignore
  ];
  if (groups.has("context") || groups.has("turn")) {
    // the turn entry stays in the session: emptied at the next turn that brings nothing, so a notice shows once
    lines.push(`    const started = new Set();`, `    const turned = new Set();`);
    lines.push(`    ctx.session.hook("prompt", async (event) => {`);
    lines.push(`      try {`);
    if (groups.has("context"))
      lines.push(`        if (!started.has(event.sessionID)) { started.add(event.sessionID); await put(event.sessionID, "remotra-session", (await call(dir, "session_start", { sessionID: event.sessionID }))?.context); }`); // prettier-ignore
    if (groups.has("turn"))
      lines.push(`        { const text = (await call(dir, "turn_start", { sessionID: event.sessionID }))?.context; if (text) { turned.add(event.sessionID); await put(event.sessionID, "remotra-turn", text); } else if (turned.delete(event.sessionID)) await ctx.session.instructions.entry.put({ sessionID: event.sessionID, key: "remotra-turn", value: "" }); }`); // prettier-ignore
    lines.push(`      } catch {}`);
    lines.push(`    });`);
  }
  if (groups.has("context"))
    lines.push(`    ctx.session.hook("compaction", async (event) => { try { await put(event.sessionID, "remotra-session", (await call(dir, "after_compaction", { sessionID: event.sessionID }))?.context); } catch {} });`); // prettier-ignore
  if (groups.has("guards")) {
    lines.push(`    ctx.permission.hook("evaluate", async (event) => {`);
    lines.push(`      try {`);
    lines.push(`        const answer = await call(dir, "before_tool", { sessionID: event.sessionID, action: event.action, resources: event.resources, metadata: event.metadata });`); // prettier-ignore
    lines.push(`        if (answer && (answer.decision === "deny" || answer.decision === "ask")) { event.effect = answer.decision; if (answer.reason) event.message = answer.reason; }`); // prettier-ignore
    lines.push(`      } catch {}`);
    lines.push(`    });`);
  }
  if (groups.has("sync"))
    lines.push(`    ctx.tool.hook("execute.after", async (event) => { try { await call(dir, "after_tool", { sessionID: event.sessionID, tool: event.tool, input: event.input }); } catch {} });`); // prettier-ignore
  lines.push(`  },`, `};`, ``);
  return lines.join("\n");
}

/** A Git hook that runs the loader; it lets the commit through when `node` is missing (help fails open). */
export const gitHookScript = (name: "pre-commit" | "pre-push"): string =>
  [
    "#!/bin/sh",
    `# ${HOOK_MARK}: written by \`remotra hooks install\`; \`remotra hooks remove\` takes it out.`,
    "command -v node >/dev/null 2>&1 || exit 0",
    `${loaderCommand(["git", name])} "$@"`,
    "",
  ].join("\n");

/** Whether a JSON value already holds Remotra entries (the marks of the commit, read by `init` on a new machine). */
export const hasMark = marked;
