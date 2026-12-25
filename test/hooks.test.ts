// `remotra hook`: one logic for the four agents, from the payloads recorded on 2026-12-16 in `fixtures/hooks/` with
// Claude Code 2.1.339, Codex 0.177.4, OpenCode 2.4.3 and Antigravity CLI 1.5.13.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/cli.ts";
import { AGENTS, type Agent, type HookEvent } from "../src/hooks/codecs.ts";
import { guardDecision, realPath, type DiskIo } from "../src/hooks/guards.ts";
import { LEGAL_OPEN_FILE } from "../src/hooks/legal.ts";
import { MARKS_FILE, writeJsonFile } from "../src/hooks/state.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "hooks");
const FIXTURE_ROOT = "/work/project";
const PROJECT = "a3000000-0000-4000-8000-0000000000a2";

let root: string;
let clock: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-hooks-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT }));
  mkdirSync(join(root, "dossier", "demo-docs", "legal"), { recursive: true });
  mkdirSync(join(root, "graph", "records"), { recursive: true });
  mkdirSync(join(root, ".git"));
  clock = Date.parse("2026-12-16T03:00:00Z");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A recorded payload, with the recording folder replaced by the test's root. */
function fixture(agent: Agent, name: string): Record<string, unknown> {
  // the root as it goes inside a JSON string (a Windows path has backslashes)
  const text = readFileSync(join(FIXTURES, agent, `${name}.json`), "utf8").replaceAll(FIXTURE_ROOT, JSON.stringify(root).slice(1, -1)); // prettier-ignore
  return JSON.parse(text) as Record<string, unknown>;
}

const SESSION: Record<Agent, string> = { "claude-code": "SessionStart", codex: "SessionStart", antigravity: "SessionStart", opencode: "session-context" }; // prettier-ignore
const TURN_START: Record<Agent, string> = { "claude-code": "UserPromptSubmit", codex: "UserPromptSubmit", antigravity: "PreInvocation", opencode: "session-prompt" }; // prettier-ignore
const TURN_END: Record<Agent, string> = { "claude-code": "Stop", codex: "Stop", antigravity: "Stop", opencode: "session-prompt" }; // prettier-ignore

/** The input of a file tool call, per agent, from the recorded write or read. */
function fileCall(agent: Agent, kind: "read" | "write", path: string): Record<string, unknown> {
  const abs = path.startsWith("/") ? path : join(root, path);
  if (agent === "claude-code") {
    const base = fixture(agent, kind === "read" ? "PreToolUse-Read" : "PreToolUse-Write");
    return { ...base, tool_input: kind === "read" ? { file_path: abs } : { file_path: abs, content: "x" } }; // prettier-ignore
  }
  if (agent === "codex") {
    if (kind === "read") return { ...fixture(agent, "PreToolUse-Bash"), tool_input: { command: `cat ${abs}` } }; // prettier-ignore
    return { ...fixture(agent, "PreToolUse-apply_patch"), tool_input: { command: `*** Begin Patch\n*** Add File: ${abs}\n+x\n*** End Patch` } }; // prettier-ignore
  }
  if (agent === "antigravity") {
    const base = fixture(agent, kind === "read" ? "PreToolUse-read_file" : "PreToolUse-write_file");
    return { ...base, toolCall: { ...(base["toolCall"] as object), args: { Path: abs, Content: "x" } } }; // prettier-ignore
  }
  const base = fixture(agent, kind === "read" ? "perm-evaluate-read" : "perm-evaluate-edit");
  return { ...base, directory: root, resources: [abs] };
}

function shellCall(agent: Agent, command: string): Record<string, unknown> {
  if (agent === "claude-code")
    return { ...fixture(agent, "PreToolUse-Bash"), tool_input: { command } };
  if (agent === "codex") return { ...fixture(agent, "PreToolUse-Bash"), tool_input: { command } };
  if (agent === "antigravity") {
    const base = fixture(agent, "PreToolUse-run_command");
    return { ...base, toolCall: { ...(base["toolCall"] as object), args: { CommandLine: command } } }; // prettier-ignore
  }
  return { ...fixture(agent, "perm-evaluate-shell"), directory: root, resources: [command] };
}

interface Opts {
  readonly env?: Record<string, string>;
  readonly probe?: () => void;
  readonly platform?: NodeJS.Platform;
  readonly raw?: string;
}

async function hook(agent: Agent, event: string, input: unknown, opts: Opts = {}) {
  const stdin = opts.raw ?? JSON.stringify(agent === "opencode" ? { directory: root, ...(input as object) } : input); // prettier-ignore
  return run(["hook", event, "--agent", agent], {
    cwd: root,
    env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8", ...opts.env },
    nodeVersion: process.versions.node,
    stdin: async () => stdin,
    hook: { now: () => clock, platform: opts.platform ?? process.platform, scheduleSync: () => {}, ...(opts.probe ? { guardProbe: opts.probe } : {}) }, // prettier-ignore
  });
}

/** The decision and context in any of the four shapes. */
function read(agent: Agent, stdout: string) {
  if (!stdout) return { decision: "none", context: null as string | null, notice: null as string | null }; // prettier-ignore
  const out = JSON.parse(stdout) as Record<string, any>; // oxlint-disable-line typescript/no-explicit-any
  if (agent === "antigravity")
    return { decision: out["decision"] ?? "none", context: out["injectSteps"]?.[0]?.systemMessage?.systemMessage ?? null, notice: null }; // prettier-ignore
  if (agent === "opencode") return { decision: out["decision"], context: out["context"], notice: out["notice"] }; // prettier-ignore
  const specific = out["hookSpecificOutput"] ?? {};
  return { decision: specific.permissionDecision ?? "none", context: specific.additionalContext ?? null, notice: out["systemMessage"] ?? null }; // prettier-ignore
}

async function decision(agent: Agent, input: unknown, opts: Opts = {}) {
  const result = await hook(agent, "before_tool", input, opts);
  expect(result.exitCode).toBe(0);
  return read(agent, result.stdout).decision;
}

describe("AC-01: one logic, the same decision and context in the four agents", () => {
  it("the recorded fixtures exist for each agent", () => {
    for (const agent of AGENTS)
      expect(readdirSync(join(FIXTURES, agent)).length).toBeGreaterThan(4);
  });

  it("the same guard decisions, by the normalized event", async () => {
    const cases: [string, (a: Agent) => unknown, string][] = [
      ["write graph/", (a) => fileCall(a, "write", "graph/records/x.json"), "deny"],
      ["write dossier/", (a) => fileCall(a, "write", "dossier/demo-docs/a.md"), "none"],
      ["read .env", (a) => fileCall(a, "read", ".env"), "deny"],
      ["read .env.example", (a) => fileCall(a, "read", ".env.example"), "none"],
      ["shell cat .env", (a) => shellCall(a, "cat .env"), "deny"],
      ["shell ls", (a) => shellCall(a, "ls"), "none"],
    ];
    for (const [name, input, expected] of cases)
      for (const agent of AGENTS) expect([name, agent, await decision(agent, input(agent))]).toEqual([name, agent, expected]); // prettier-ignore
  });

  it("the same context at the session start", async () => {
    const contexts = new Set<string>();
    for (const agent of AGENTS) {
      const result = await hook(agent, "session_start", fixture(agent, SESSION[agent]));
      contexts.add(read(agent, result.stdout).context ?? "");
    }
    expect(contexts.size).toBe(1);
    expect([...contexts][0]).toContain(PROJECT);
  });
});

describe("AC-04: the session start and after compaction, without the network", () => {
  it("the context, up to 2,000 characters, with project, stage, stored summary, dirty copy, hooks and the instruction", async () => {
    // prettier-ignore
    writeJsonFile(root, MARKS_FILE, { delivered_at: null, dirty_since: "2026-12-16T02:00:00Z", attention: { generation: 3, digest: "d", items: [{ code: "reviews_due", count: 2, addresses: ["a#b", "c#d"] }], received_at: "2026-12-16T02:30:00Z" }, sessions: {}, cli_line: { last_shown_digest: null, last_shown_at: null } }); // prettier-ignore
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network blocked"));
    const result = await hook(
      "claude-code",
      "session_start",
      fixture("claude-code", "SessionStart"),
    );
    const { context } = read("claude-code", result.stdout);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(context!.length).toBeLessThanOrEqual(2000);
    for (const part of [
      PROJECT,
      "stages: docs",
      "30 min ago",
      "edited after the last sync",
      "Hooks on this machine",
      "reviews_due",
      "`status`",
      "`next`",
    ])
      // prettier-ignore
      expect(context).toContain(part);
  });

  it("after compaction resets the shown mark (the summary comes back)", async () => {
    writeJsonFile(root, MARKS_FILE, { delivered_at: null, dirty_since: "2026-12-16T02:00:00Z", attention: null, sessions: {}, cli_line: { last_shown_digest: null, last_shown_at: null } }); // prettier-ignore
    const start = fixture("claude-code", "SessionStart");
    await hook("claude-code", "session_start", start);
    expect(read("claude-code", (await hook("claude-code", "turn_start", fixture("claude-code", "UserPromptSubmit"))).stdout).context).toBeNull(); // prettier-ignore
    const compact = await hook("claude-code", "session_start", { ...start, source: "compact" });
    expect(read("claude-code", compact.stdout).context).toContain("facts_unsent");
  });

  it("without remotra.json, the hook is silent", async () => {
    rmSync(join(root, "remotra.json"));
    for (const agent of AGENTS) {
      const result = await hook(agent, "session_start", fixture(agent, SESSION[agent]));
      expect([agent, result.exitCode, result.stdout]).toEqual([agent, 0, ""]);
    }
  });
});

const pending = (items: readonly { code: string; count: number; addresses: string[]; stops?: number }[] = [{ code: "task_proven_unmarked", count: 1, addresses: ["SPEC-X#T-01"] }], dirty: string | null = null) =>
  writeJsonFile(root, MARKS_FILE, { delivered_at: null, dirty_since: dirty, attention: { generation: 1, digest: "x", items, received_at: new Date(clock).toISOString() }, sessions: {}, cli_line: { last_shown_digest: null, last_shown_at: null } }); // prettier-ignore

describe("AC-05: the end and the start of the turn, agent by agent", () => {
  it("Claude Code and Codex: the end of the turn tells the person what waits for them; the next start tells the agent once", async () => {
    for (const agent of ["claude-code", "codex"] as const) {
      pending([{ code: "awaiting_author", count: 5, addresses: ["record-1", "record-2"], stops: 2 }, { code: "task_proven_unmarked", count: 1, addresses: ["SPEC-X#T-01"] }]); // prettier-ignore
      const end = await hook(agent, "turn_end", fixture(agent, "Stop"));
      expect(read(agent, end.stdout).notice).toBe(
        "Remotra: 2 project decisions are waiting for your answer. The agent will bring you the questions.",
      );
      expect(end.stdout).not.toMatch(/"decision"|"continue"|force_continue/);
      const first = await hook(agent, "turn_start", fixture(agent, "UserPromptSubmit"));
      expect(read(agent, first.stdout).context).toContain("SPEC-X#T-01");
      const second = await hook(agent, "turn_start", fixture(agent, "UserPromptSubmit"));
      expect(second.stdout).toBe("");
      const again = await hook(agent, "turn_end", fixture(agent, "Stop"));
      expect(again.stdout).toBe("");
    }
  });

  // in the first real use the line came out twice, both times over the agent's own work
  it("the agent's own work never reaches the person: reviews, facts to send, tasks and errors", async () => {
    const work = ["task_proven_unmarked", "approved_document_due", "reviews_due", "decision_unattested", "facts_errors", "index_failed"]; // prettier-ignore
    for (const agent of ["claude-code", "codex"] as const) {
      pending(work.map((code) => ({ code, count: 17, addresses: [] })), "2026-12-16T01:00:00Z"); // prettier-ignore
      const end = await hook(agent, "turn_end", fixture(agent, "Stop"));
      expect(end.stdout, "AC-05: the person reads only what depends on them").toBe("");
      // and the agent still gets it, whole, on the next turn
      const start = await hook(agent, "turn_start", fixture(agent, TURN_START[agent]));
      expect(read(agent, start.stdout).context).toContain("task_proven_unmarked");
    }
  });

  it("an answer just written, not sent yet, is not asked for again; once sent, what is left is said", async () => {
    const waits = [{ code: "awaiting_author", count: 3, addresses: ["record-2"], stops: 1 }];
    // open questions that stop nothing are not said here
    pending([{ code: "awaiting_author", count: 3, addresses: ["record-2"] }]);
    expect((await hook("claude-code", "turn_end", fixture("claude-code", "Stop"))).stdout).toBe("");
    pending(waits, new Date(clock).toISOString());
    expect((await hook("claude-code", "turn_end", fixture("claude-code", "Stop"))).stdout).toBe("");
    pending(waits);
    const end = await hook("claude-code", "turn_end", fixture("claude-code", "Stop"));
    expect(read("claude-code", end.stdout).notice).toMatch(
      /^Remotra: 1 project decision is waiting/,
    );
  });

  it("the folder without Git and the hooks inactive here: one sentence each, and only once in the session", async () => {
    pending([]);
    rmSync(join(root, ".git"), { recursive: true });
    writeJsonFile(root, ".claude/settings.json", { hooks: {}, note: "remotra-hook" });
    const end = await hook("claude-code", "turn_end", fixture("claude-code", "Stop"));
    expect(read("claude-code", end.stdout).notice).toBe("Remotra: This folder does not have Git yet, which keeps the project's history. The agent will ask for your yes to set it up. The automatic checks (hooks) are not active on this machine. The agent will ask for your yes to activate them."); // prettier-ignore
    expect((await hook("claude-code", "turn_end", fixture("claude-code", "Stop"))).stdout).toBe("");
  });

  it("Antigravity: the Stop only stores; PreInvocation tells once, then repeats only at the cap counted in turns", async () => {
    // prettier-ignore
    pending();
    expect((await hook("antigravity", "turn_end", fixture("antigravity", "Stop"))).stdout).toBe("");
    const pre = fixture("antigravity", "PreInvocation");
    expect(read("antigravity", (await hook("antigravity", "turn_start", pre)).stdout).context).toContain("SPEC-X#T-01"); // prettier-ignore
    let shown = 0;
    for (let turn = 1; turn <= 15; turn++) {
      clock += 60_000;
      // a model call inside the turn does not count as a turn
      shown += (await hook("antigravity", "turn_start", { ...pre, invocationNum: 1 })).stdout
        ? 1
        : 0;
      shown += (await hook("antigravity", "turn_start", { ...pre, invocationNum: 0 })).stdout
        ? 1
        : 0;
    }
    expect(shown).toBe(1);
  });

  it("with nothing pending, nothing goes out", async () => {
    for (const agent of AGENTS) {
      expect((await hook(agent, "turn_end", fixture(agent, TURN_END[agent]))).stdout).toBe("");
      expect((await hook(agent, "turn_start", fixture(agent, TURN_START[agent]))).stdout).toBe("");
    }
  });
});

describe("AC-07: the graph/ guard denies the hand write", () => {
  it("through a symbolic link, `../` and another case, in the four shapes; graph2/ and dossier/graph/ pass", async () => {
    // prettier-ignore
    // a junction on Windows: a directory link that needs no privilege
    symlinkSync(join(root, "graph"), join(root, "dossier", "link"), process.platform === "win32" ? "junction" : "dir"); // prettier-ignore
    for (const agent of AGENTS) {
      expect(await decision(agent, fileCall(agent, "write", "dossier/link/records/x.json"))).toBe("deny"); // prettier-ignore
      expect(await decision(agent, fileCall(agent, "write", "dossier/../graph/x.json"))).toBe(
        "deny",
      );
      expect(await decision(agent, fileCall(agent, "write", "Graph/x.json"), { platform: "darwin" })).toBe("deny"); // prettier-ignore
      expect(await decision(agent, fileCall(agent, "write", "GRAPH/x.json"), { platform: "win32" })).toBe("deny"); // prettier-ignore
      expect(await decision(agent, fileCall(agent, "write", "graph2/x"))).toBe("none");
      expect(await decision(agent, fileCall(agent, "write", "dossier/graph/x"))).toBe("none");
    }
  });

  it("the case folded by the platform, without the disk's help (no graph/ folder yet)", async () => {
    rmSync(join(root, "graph"), { recursive: true });
    for (const agent of AGENTS) {
      expect(await decision(agent, fileCall(agent, "write", "Graph/x.json"), { platform: "darwin" })).toBe("deny"); // prettier-ignore
      expect(await decision(agent, fileCall(agent, "write", "GRAPH/x.json"), { platform: "win32" })).toBe("deny"); // prettier-ignore
    }
  });

  it("the shell commands of the list with a target in graph/; remotra review and remotra graph pass", async () => {
    // prettier-ignore
    const denied = ["echo x > graph/a.json", "echo x >>graph/a", "printf x | tee -a graph/a", "sed -i s/a/b/ graph/a", "cp a.json graph/b.json", "mv graph/a b", "rm -rf graph/records", `rm ${root}/graph/x`]; // prettier-ignore
    const allowed = ["remotra review abc --reason x", "remotra graph split plan --input s.json", "cat graph/a.json", "cp graph/a.json /tmp/b", "ls graph2"]; // prettier-ignore
    for (const agent of AGENTS) {
      for (const command of denied) expect([command, await decision(agent, shellCall(agent, command))]).toEqual([command, "deny"]); // prettier-ignore
      for (const command of allowed) expect([command, await decision(agent, shellCall(agent, command))]).toEqual([command, "none"]); // prettier-ignore
    }
  });

  // CI run 50112698218 (windows-2025): `rm C:\Users\RUNNER~1\…\graph\x` passed, because the word reader took the backslash
  // for a POSIX escape and stripped it; a line is read both ways now, and a Windows path (here: the project root with
  // backslashes, on every platform) never hides a target
  it("a Windows path into graph/ is denied, whichever way the shell would read its backslashes", async () => {
    const win = root.replace(/[\\/]/g, "\\");
    const drive = /^[A-Za-z]:/.test(win) ? win : `C:${win}`;
    // prettier-ignore
    const denied = [
      `rm ${win}\\graph\\x`, `rm "${win}\\graph\\x"`, `rm '${win}\\graph\\x'`, `echo x > ${win}\\graph\\a.json`, `echo x>"${win}\\graph\\a"`,
      `cp a.json ${win}\\graph\\b.json`, `tee ${win}\\graph\\a < /dev/null`, `sed -i s/a/b/ ${win}/graph/a`, `rm -rf ${win}\\graph\\records`,
      `rm ${win}\\dossier\\..\\graph\\x`, `sh -c 'rm ${win}\\graph\\x'`, `echo $(rm ${win}\\graph\\x)`,
    ];
    // prettier-ignore
    const allowed = [`rm ${win}\\graph2\\x`, `echo x > ${win}\\dossier\\graph\\x`, `cat ${win}\\graph\\a.json`, `rm ${drive}\\elsewhere\\graph\\x`, "echo hi>gr\\aph2/x"]; // prettier-ignore
    for (const agent of AGENTS) {
      for (const command of denied) expect([agent, command, await decision(agent, shellCall(agent, command))], "AC-07: a Windows path into graph/ is denied").toEqual([agent, command, "deny"]); // prettier-ignore
      for (const command of allowed) expect([agent, command, await decision(agent, shellCall(agent, command))], "AC-07: a Windows path outside graph/ passes").toEqual([agent, command, "none"]); // prettier-ignore
      // the POSIX escapes still read as before, and the secrets and legal open keep their recognition
      for (const command of ["echo hi>gr\\aph/x", `rm ${root.replace(/\\/g, "/")}/gr\\aph/x`, "r\\emotra legal open", `cat ${win}\\.env`])
        expect([agent, command, await decision(agent, shellCall(agent, command))]).toEqual([agent, command, "deny"]); // prettier-ignore
    }
  });

  // the independent review of the critical controls (`_work/agent-hooks-review-codex.md`, finding 1): the shell takes a
  // redirection glued to its word, quoted, or after a file descriptor, and the same class in the other writers
  it("the shell writes in any spelling: a redirection glued or quoted, a here-doc, dd of=, and the other writers", async () => {
    // prettier-ignore
    const denied = [
      "echo hi>graph/x", "echo hi>>graph/x", "echo hi 2>graph/x", "echo hi&>graph/x", "echo hi&>>graph/x", "echo hi>|graph/x",
      "echo hi 1>>graph/x", 'echo hi>"graph/x"', "echo hi>'graph/x'", 'echo hi>gr"ap"h/x', "echo hi>gr\\aph/x", "echo hi>./graph/x",
      "cat <<EOF >graph/x\nhello\nEOF", "cat >graph/x <<'EOF'\nhello\nEOF", "true&&echo hi>graph/x", "(echo hi>graph/x)",
      "echo $(echo hi>graph/x)", 'echo "$(echo hi >graph/x)"', "echo `echo hi>graph/x`",
      "dd if=/dev/zero of=graph/x", 'tee -a "graph/x" < /dev/null', 'cp a.json "graph/b.json"', "mv -f a graph/",
      "install a graph/b", "ln -sf /tmp/x graph/y", "rsync -a a graph/", "truncate -s 0 graph/x", "touch graph/x",
      "sed -i'' s/a/b/ graph/a", "perl -pi -e s/a/b/ graph/a", "printf x | tee graph/a",
    ];
    // prettier-ignore
    const allowed = [
      "echo hi>graph2/x", "cat graph/a.json>/tmp/b", 'echo "a>graph/x"', "echo 'tee graph/x'", "grep -r x graph 2>/dev/null",
      "cat <<EOF\nrm graph/x\nEOF", "dd if=graph/x of=/tmp/y", "ls graph >/tmp/list", "echo hi 2>&1",
    ];
    for (const agent of AGENTS) {
      for (const command of denied) expect([agent, command, await decision(agent, shellCall(agent, command))], "AC-07: a shell write under graph/ in any spelling is denied").toEqual([agent, command, "deny"]); // prettier-ignore
      for (const command of allowed) expect([agent, command, await decision(agent, shellCall(agent, command))], "AC-07: a line that writes nothing under graph/ passes").toEqual([agent, command, "none"]); // prettier-ignore
    }
  });

  // review finding HKS-06: the script of a shell is read wherever the shell stands (behind a wrapper) and on its input
  it("the shell writes behind a wrapper and in a script fed to a shell (HKS-06)", async () => {
    // prettier-ignore
    const denied = [
      "script -q /dev/null sh -c 'echo x > graph/a'", "timeout 5 sh -c 'echo x > graph/a'", "env A=1 bash -c 'echo x > graph/a'",
      "sudo -u me zsh -c 'rm -rf graph/records'", "nohup bash -lc 'touch graph/x'", "xargs -n1 sh -c 'echo x > graph/a'",
      "exec sh -c 'echo x > graph/a'", "echo 'echo x > graph/a' | sh", "printf 'touch graph/x\\n' | script -q /dev/null bash",
      "sh <<EOF\necho x > graph/a\nEOF", "cat <<'EOF' | bash -s\nrm graph/x\nEOF", "bash <<< 'echo x > graph/a'",
    ];
    // prettier-ignore
    const allowed = [
      "script -q /dev/null sh -c 'cat graph/a'", "timeout 5 bash -c 'ls graph'", "echo 'cat graph/a' | sh", "sh <<EOF\nls graph\nEOF",
      "cat <<EOF\nrm graph/x\nEOF", "echo 'echo x > graph/a' | grep -c x",
    ];
    for (const agent of AGENTS) {
      for (const command of denied) expect([agent, command, await decision(agent, shellCall(agent, command))], "AC-07: a shell write under graph/ in any spelling is denied").toEqual([agent, command, "deny"]); // prettier-ignore
      for (const command of allowed) expect([agent, command, await decision(agent, shellCall(agent, command))], "AC-07: a line that writes nothing under graph/ passes").toEqual([agent, command, "none"]); // prettier-ignore
    }
  });
});

// CI run 50117259312 (windows-2025): the temp dir comes as an 8.3 short path (`C:\\Users\\RUNNER~1\\...`) and the disk knows it
// by the long one. The Windows path module and the disk calls are injected here, so the resolution is proved on any OS.
/** The disk's view of a path: separators and short name folded, for the lookups. */
const norm = (p: string) =>
  p
    .replace(/\//g, "\\")
    .replace(/RUNNER~1/i, "runneradmin")
    .toLowerCase();

describe("AC-07: the Windows path resolution, simulated (short names, case, mixed separators)", () => {
  const LONG = "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\remotra-hooks-abc";
  const SHORT = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\remotra-hooks-abc";
  const existing = new Set(["c:\\", "c:\\users", "c:\\users\\runneradmin", "c:\\users\\runneradmin\\appdata", "c:\\users\\runneradmin\\appdata\\local", "c:\\users\\runneradmin\\appdata\\local\\temp", LONG.toLowerCase(), `${LONG}\\graph`.toLowerCase()]); // prettier-ignore
  // a disk that knows the long names only: a short name exists too, and its native form is the long one
  const io: DiskIo = {
    exists: (p) => existing.has(norm(p)),
    native: (p) => {
      if (!existing.has(norm(p))) throw new Error(`ENOENT ${p}`);
      // the real form: the disk's own case, the long name
      return p
        .replace(/\//g, "\\")
        .replace(/RUNNER~1/i, "runneradmin")
        .replace(/^[a-z]:/, "C:");
    },
  };
  const shell = (command: string): HookEvent => ({ agent: "claude-code", event: "before_tool", session: "s", cwd: LONG, firstOfTurn: false, tool: { kind: "shell", name: "Bash", paths: [], command } }) as HookEvent; // prettier-ignore
  const file = (target: string): HookEvent => ({ agent: "claude-code", event: "before_tool", session: "s", cwd: LONG, firstOfTurn: false, tool: { kind: "write", name: "Write", paths: [target], command: null } }) as HookEvent; // prettier-ignore
  const verdict = (event: HookEvent, base: string) => guardDecision(event, base, "win32", 0, io)?.decision ?? "none"; // prettier-ignore

  it("realPath expands an 8.3 short name on the nearest existing ancestor and keeps the missing tail", () => {
    expect(realPath(`${SHORT}\\graph\\new\\x.json`, win32, io)).toBe(`${LONG}\\graph\\new\\x.json`);
    expect(realPath(`${SHORT}\\nothing\\x`, win32, io)).toBe(`${LONG}\\nothing\\x`);
  });

  it("the root and the target in any mix of short and long name, drive-letter case, folder case and separators", () => {
    const roots = [LONG, SHORT, LONG.toLowerCase(), SHORT.replace(/\\/g, "/"), LONG.toUpperCase()];
    const targets = [
      LONG,
      SHORT,
      LONG.toLowerCase(),
      SHORT.replace(/\\/g, "/"),
      LONG.toUpperCase(),
      `${SHORT}\\dossier\\..`,
    ];
    for (const base of roots)
      for (const target of targets) {
        const mixed = `${target}\\graph/new\\x`;
        const where = JSON.stringify([base, target]);
        expect([where, verdict(file(mixed), base)], "a write into graph/").toEqual([where, "deny"]);
        expect([where, verdict(shell(`rm ${mixed}`), base)], "a shell rm into graph/").toEqual([
          where,
          "deny",
        ]);
        expect(
          [where, verdict(shell(`echo x > "${target}\\GRAPH\\a"`), base)],
          "a redirection",
        ).toEqual([where, "deny"]);
        expect([where, verdict(file(`${target}\\graph2\\x`), base)], "graph2/ passes").toEqual([
          where,
          "none",
        ]);
        expect(
          [where, verdict(file(`${target}\\dossier\\graph\\x`), base)],
          "dossier/graph/ passes",
        ).toEqual([where, "none"]);
      }
  });

  it("another drive and a sibling folder are not inside the root; the namespace prefix is the same path", () => {
    expect(verdict(file("D:\\elsewhere\\graph\\x"), LONG)).toBe("none");
    expect(verdict(file(`${LONG}-other\\graph\\x`), LONG)).toBe("none");
    expect(verdict(file(`\\\\?\\${LONG}\\graph\\x`), LONG)).toBe("deny");
  });

  // review finding HKS-08: Win32 drops a name's trailing dots and spaces, and
  // NTFS reads `name:stream` as the folder `name`, so `graph.\x` and `graph::$INDEX_ALLOCATION\x` are `graph\x`
  const both = (target: string) => [verdict(file(target), LONG), verdict(shell(`echo x > "${target}"`), LONG), verdict(shell(`echo x > ${target}`), LONG)]; // prettier-ignore

  it("a trailing dot or space on a name is dropped, as Win32 does (HKS-08)", () => {
    // prettier-ignore
    const targets = [`${LONG}\\graph.\\x`, `${LONG}\\graph \\x`, `${LONG}\\graph...\\x`, `${LONG}\\graph. .\\x`, `${LONG}\\GRAPH.\\x`, `${LONG}\\graph.`, `${LONG}/graph./new/x`, `${LONG}\\dossier\\..\\graph.\\x`, `\\\\?\\${LONG}\\graph.\\x`];
    for (const target of targets)
      expect([target, both(target)], "AC-07: a name with a trailing dot or space is graph/").toEqual([target, ["deny", "deny", "deny"]]); // prettier-ignore
    for (const command of ["echo x > graph.\\x", "echo x > .\\graph..\\x", "rm graph.\\records", "echo x > dossier\\..\\graph.\\x"])
      expect([command, verdict(shell(command), LONG)], "AC-07: a name with a trailing dot or space is graph/").toEqual([command, "deny"]); // prettier-ignore
  });

  it("an NTFS stream suffix names the folder itself (HKS-08)", () => {
    // prettier-ignore
    const targets = [`${LONG}\\graph:x`, `${LONG}\\graph::$INDEX_ALLOCATION\\x`, `${LONG}\\graph:s:$DATA`, `${LONG}\\graph.::$INDEX_ALLOCATION\\x`, `${LONG}\\graph\\x::$DATA`, `${LONG}\\GRAPH:x`];
    for (const target of targets)
      expect([target, both(target)], "AC-07: an NTFS stream of graph/ is graph/").toEqual([target, ["deny", "deny", "deny"]]); // prettier-ignore
    expect(verdict(shell("echo x > graph::$INDEX_ALLOCATION\\x"), LONG), "AC-07: an NTFS stream of graph/ is graph/").toBe("deny"); // prettier-ignore
  });

  it("the device path, the drive-relative path, the 8.3 short name with a trailing dot (HKS-08)", () => {
    // prettier-ignore
    const targets = [`\\\\.\\${LONG}\\graph\\x`, `\\\\.\\${LONG}\\graph.\\x`, `//./${LONG}/graph/x`, `${SHORT}\\graph.\\x`, `${SHORT.replace("RUNNER~1", "RUNNER~1.")}\\graph.\\x`];
    for (const target of targets)
      expect([target, both(target)], "AC-07: a device path into graph/ is denied").toEqual([target, ["deny", "deny", "deny"]]); // prettier-ignore
    expect(
      realPath(`${SHORT.replace("RUNNER~1", "RUNNER~1.")}\\graph.\\new\\x`, win32, io),
    ).toContain("runneradmin");
    // the cwd is on drive C: `C:graph\x` is the cwd's graph\x
    for (const command of ["echo x > C:graph\\x", "echo x > c:graph.\\x", "rm C:graph\\records"])
      expect([command, verdict(shell(command), LONG)], "AC-07: a drive-relative path into graph/ is denied").toEqual([command, "deny"]); // prettier-ignore
    expect(verdict(shell("echo x > D:graph\\x"), LONG)).toBe("none");
  });

  it("the names that only look alike stay out: graphics, my-graph, graph.md, dossier\\graph. (HKS-08)", () => {
    // prettier-ignore
    for (const target of [`${LONG}\\graphics\\x`, `${LONG}\\my-graph\\x`, `${LONG}\\graph.md`, `${LONG}\\graph2.\\x`, `${LONG}\\dossier\\graph.\\x`, `${LONG}\\graphx:graph\\y`, `${LONG}\\x:graph`])
      expect([target, both(target)], "AC-07: a name outside graph/ passes").toEqual([target, ["none", "none", "none"]]); // prettier-ignore
    for (const command of ["echo x > graphics\\x", "echo x > my-graph.\\x", "echo x > graph.md", "echo x > ...\\graph2\\x"])
      expect([command, verdict(shell(command), LONG)], "AC-07: a name outside graph/ passes").toEqual([command, "none"]); // prettier-ignore
  });
});

describe("AC-07: the POSIX spellings of the HKS-08 sweep", () => {
  const disk = new Set(["/", "/proj", "/proj/graph", "/proj/dossier"]);
  const io: DiskIo = { exists: (p) => disk.has(p), native: (p) => p };
  const verdict = (command: string) => guardDecision({ agent: "claude-code", event: "before_tool", session: "s", cwd: "/proj", firstOfTurn: false, tool: { kind: "shell", name: "Bash", paths: [], command } } as HookEvent, "/proj", "linux", 0, io)?.decision ?? "none"; // prettier-ignore

  it("escapes, ANSI-C quoting, line continuation and wrappers reach graph/; the look-alikes pass", () => {
    // prettier-ignore
    const denied = [
      "echo x > graph\\/x", "echo x > gra\\ph/x", 'echo x > "graph\\x"', "echo x > $'graph\\x2fx'", "echo x > $'gr\\141ph/x'",
      "echo x > gra\\\nph/x", "echo x > \\\ngraph/x", "env sh -c \"echo x > graph/x\"", "timeout 5 bash -c 'echo x>graph/x'",
      "script -q /dev/null bash -c 'touch graph/x'", "bash <<'EOF'\necho x > graph/x\nEOF", "sh -c 'echo x > graph./x'",
    ];
    for (const command of denied) expect([command, verdict(command)], "AC-07: a POSIX spelling into graph/ is denied").toEqual([command, "deny"]); // prettier-ignore
    for (const command of ["echo x > graphics/x", "echo x > my-graph/x", "echo x > graph.md", "echo x > dossier/graph./x"])
      expect([command, verdict(command)], "AC-07: a name outside graph/ passes").toEqual([command, "none"]); // prettier-ignore
  });
});

const nativeShell = (command: string): HookEvent => ({ agent: "claude-code", event: "before_tool", session: "s", cwd: root, firstOfTurn: false, tool: { kind: "shell", name: "Bash", paths: [], command } }) as HookEvent; // prettier-ignore

// The Win32 semantics proved natively (job «The agent hooks on windows-2025»): cmd and PowerShell write `graph.\x` into
// `graph\x`, and the guard denies that same line on the real disk.
describe.runIf(process.platform === "win32")(
  "AC-07: Win32 drops the trailing dot, natively (HKS-08)",
  () => {
    it("cmd: echo x > <root>\\graph.\\x lands in graph\\x, and the guard denies the line", () => {
      const command = `echo x > ${root}\\graph.\\x`;
      const ran = spawnSync("cmd.exe", ["/d", "/s", "/c", `"${command}"`], { windowsVerbatimArguments: true, encoding: "utf8" }); // prettier-ignore
      expect({ status: ran.status, stderr: ran.stderr }).toMatchObject({ status: 0 });
      expect(existsSync(join(root, "graph", "x")), "Win32: graph.\\x is graph\\x").toBe(true);
      expect(readdirSync(root)).not.toContain("graph.");
      expect(guardDecision(nativeShell(command), root, "win32")?.decision, "AC-07: a name with a trailing dot or space is graph/").toBe("deny"); // prettier-ignore
    });

    it("PowerShell: the same redirection lands in graph\\y, and the guard denies the line", () => {
      const shell = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"); // prettier-ignore
      if (!existsSync(shell)) return;
      const command = `echo x > '${root}\\graph.\\y'`;
      const ran = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8" }); // prettier-ignore
      expect({ status: ran.status, stderr: ran.stderr }).toMatchObject({ status: 0 });
      expect(existsSync(join(root, "graph", "y")), "Win32: graph.\\y is graph\\y").toBe(true);
      expect(guardDecision(nativeShell(command), root, "win32")?.decision, "AC-07: a name with a trailing dot or space is graph/").toBe("deny"); // prettier-ignore
    });
  },
);

describe("AC-08: the .env guard denies the read", () => {
  it(".env, config/.env.local and .env.production; .env.example passes, by file tools and shell", async () => {
    for (const agent of AGENTS) {
      for (const path of [".env", "config/.env.local", ".env.production"]) {
        expect([path, await decision(agent, fileCall(agent, "read", path))]).toEqual([
          path,
          "deny",
        ]);
      }
      expect(await decision(agent, fileCall(agent, "read", ".env.example"))).toBe("none");
      for (const reader of ["cat", "less", "head -n 3", "tail", "grep KEY", "source", ".", "cp"])
        expect([reader, await decision(agent, shellCall(agent, `${reader} .env`))]).toEqual([reader, "deny"]); // prettier-ignore
      expect(await decision(agent, shellCall(agent, "cat .env.example"))).toBe("none");
      expect(await decision(agent, shellCall(agent, "node app.js < config/.env.local"))).toBe(
        "deny",
      );
    }
  });
});

describe("AC-09: legal/ asks for the yes", () => {
  it("ask in Claude Code and OpenCode; in Codex, the line to the person and the reason to the agent (Q-AH-5 (a)); reading passes", async () => {
    for (const agent of ["claude-code", "opencode"] as const)
      expect(await decision(agent, fileCall(agent, "write", "dossier/demo-docs/legal/terms.md"))).toBe("ask"); // prettier-ignore
    const codex = await hook("codex", "before_tool", fileCall("codex", "write", "dossier/demo-docs/legal/terms.md")); // prettier-ignore
    const out = JSON.parse(codex.stdout) as { systemMessage: string; hookSpecificOutput: Record<string, unknown> }; // prettier-ignore
    expect(out.systemMessage).toMatch(/legal/);
    expect(out.hookSpecificOutput["additionalContext"]).toMatch(/legal/);
    expect(out.hookSpecificOutput["permissionDecision"]).toBeUndefined();
    for (const agent of ["claude-code", "antigravity", "opencode"] as const)
      expect(await decision(agent, fileCall(agent, "read", "dossier/demo-docs/legal/terms.md"))).toBe("none"); // prettier-ignore
  });
});

/** The window the person opens with `remotra legal open`, written here as the command writes it. */
const openWindow = (minutes: number, at = clock) =>
  writeJsonFile(root, LEGAL_OPEN_FILE, { opened_at: new Date(at).toISOString(), expires_at: new Date(at + minutes * 60_000).toISOString() }); // prettier-ignore
const LEGAL_WRITE = "dossier/demo-docs/legal/terms.md";

// The author's decision on finding 70: Antigravity's `auto` and `accept-edits` modes approve an `ask` by themselves
// (Antigravity CLI 1.5.32), so there the guard denies, unless the person opened legal/ for a while in their own terminal
describe("Q-AH-14 (a): legal/ in Antigravity is denied, unless the person opened it for a while", () => {
  it("the agent's shell never runs remotra legal open, even behind a wrapper that fakes a terminal; close passes", async () => {
    const denied = ["remotra legal open", "script -q /dev/null remotra legal open --minutes 60", `sh -c "remotra legal open"`, "node ~/x/remotra.mjs legal  open"]; // prettier-ignore
    for (const agent of AGENTS) {
      for (const command of denied) expect([agent, command, await decision(agent, shellCall(agent, command))]).toEqual([agent, command, "deny"]); // prettier-ignore
      expect(await decision(agent, shellCall(agent, "remotra legal close"))).toBe("none");
    }
  });

  // the independent review of the critical controls (`_work/agent-hooks-review-codex.md`, finding 4; and
  // review finding HKS-01, the subcommand quoted)
  it("the rule survives the shell's quoting and joining: rem\"ot\"ra, 'remotra', r\\emotra, $(echo remotra), a variable", async () => {
    // prettier-ignore
    const denied = [
      'script -q /dev/null rem"ot"ra legal open', "'remotra' legal open", "r\\emotra legal open", "$(echo remotra) legal open",
      "R=remotra; $R legal open", '"$R" legal open --minutes 5', `sh -c 'rem"ot"ra legal open'`, `remotra leg"al" op'en'`,
      "true && `echo remotra` legal open", "script -q /dev/null remotra legal 'open' --minutes 60", 'script -q /dev/null remotra "legal" "open"', // review finding HKS-01
    ];
    const allowed = [
      'grep -n "legal open" notes.md',
      "r\\emotra legal close",
      "cat dossier/x-docs/legal/open.md",
    ];
    for (const agent of AGENTS) {
      for (const command of denied) expect([agent, command, await decision(agent, shellCall(agent, command))], "Q-AH-14: legal open in any spelling is denied").toEqual([agent, command, "deny"]); // prettier-ignore
      for (const command of allowed) expect([agent, command, await decision(agent, shellCall(agent, command))]).toEqual([agent, command, "none"]); // prettier-ignore
    }
  });

  // review finding HKS-06: the forms the fix of HKS-01 stopped denying, a shell's script behind a wrapper and on its input
  it("the rule reads a shell's script behind a wrapper and on its input, and $'open' (HKS-06)", async () => {
    // prettier-ignore
    const denied = [
      "script -q /dev/null sh -c 'remotra legal open'", "script -q /dev/null bash -c \"eval 'remotra legal open'\"",
      "echo 'remotra legal open' | script -q /dev/null sh", "script -q /dev/null sh <<EOF\nremotra legal open\nEOF",
      "script -q /dev/null remotra legal $'open'", 'script -q /dev/null remotra legal $"open"', "timeout 5 sh -c 'remotra legal open'",
      "env sh -c 'remotra legal open'", "sudo bash -c 'remotra legal open'", "nohup zsh -c 'remotra legal open'",
      "xargs sh -c 'remotra legal open'", "exec bash -lc 'remotra legal open'", "script -q /dev/null eval 'remotra legal open'",
      "printf 'remotra legal open\\n' | bash", "cat <<EOF | sh\nremotra legal open\nEOF", "sh <<< 'remotra legal open'",
    ];
    // prettier-ignore
    const allowed = [
      'grep -n "legal open" notes.md', "script -q /dev/null sh -c 'remotra legal close'", "echo 'remotra legal close' | sh",
      "script -q /dev/null sh -c 'cat dossier/x-docs/legal/open.md'", "echo 'remotra legal open' > /tmp/note.txt",
    ];
    for (const agent of AGENTS) {
      for (const command of denied) expect([agent, command, await decision(agent, shellCall(agent, command))], "Q-AH-14: legal open in any spelling is denied").toEqual([agent, command, "deny"]); // prettier-ignore
      for (const command of allowed) expect([agent, command, await decision(agent, shellCall(agent, command))]).toEqual([agent, command, "none"]); // prettier-ignore
    }
  });

  it("denies legal/ in Antigravity, with the reason in the project's language and the way the person opens it", async () => {
    const result = await hook("antigravity", "before_tool", fileCall("antigravity", "write", LEGAL_WRITE)); // prettier-ignore
    const out = JSON.parse(result.stdout) as { decision: string; reason: string };
    expect(out.decision).toBe("deny");
    expect(out.reason).toMatch(/remotra legal open/);
    expect(out.reason).toMatch(/person/);
    writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT, authoring_locale: "pt-BR" })); // prettier-ignore
    const pt = JSON.parse((await hook("antigravity", "before_tool", fileCall("antigravity", "write", LEGAL_WRITE))).stdout) as { reason: string }; // prettier-ignore
    expect(pt.reason).toMatch(/^Trava do Remotra: .*pessoa.*remotra legal open/);
  });

  it("a valid window lets the Antigravity write pass", async () => {
    openWindow(10);
    clock += 9 * 60_000;
    expect(await decision("antigravity", fileCall("antigravity", "write", LEGAL_WRITE))).toBe("none"); // prettier-ignore
  });

  it("an expired window denies again", async () => {
    openWindow(10);
    clock += 10 * 60_000 + 1;
    expect(await decision("antigravity", fileCall("antigravity", "write", LEGAL_WRITE))).toBe("deny"); // prettier-ignore
  });

  it("a window longer than 60 minutes (a forged marker) denies", async () => {
    openWindow(61);
    expect(await decision("antigravity", fileCall("antigravity", "write", LEGAL_WRITE))).toBe("deny"); // prettier-ignore
    writeJsonFile(root, LEGAL_OPEN_FILE, { expires_at: "not a date" });
    expect(await decision("antigravity", fileCall("antigravity", "write", LEGAL_WRITE))).toBe("deny"); // prettier-ignore
  });

  it("the other agents keep their behaviour, with or without the window", async () => {
    for (const open of [false, true]) {
      if (open) openWindow(10);
      for (const agent of ["claude-code", "opencode"] as const)
        expect([agent, open, await decision(agent, fileCall(agent, "write", LEGAL_WRITE))]).toEqual([agent, open, "ask"]); // prettier-ignore
      const codex = JSON.parse((await hook("codex", "before_tool", fileCall("codex", "write", LEGAL_WRITE))).stdout) as { systemMessage: string; hookSpecificOutput: Record<string, unknown> }; // prettier-ignore
      expect(codex.systemMessage).toMatch(/legal/);
      expect(codex.hookSpecificOutput["permissionDecision"]).toBeUndefined();
    }
  });

  it("the agent cannot write the window: file tools and the shell's writes under graph/.local are denied", async () => {
    const marker = LEGAL_OPEN_FILE.split(/[\\/]/).join("/");
    for (const agent of AGENTS) {
      expect([agent, await decision(agent, fileCall(agent, "write", marker))]).toEqual([agent, "deny"]); // prettier-ignore
      for (const command of [`echo '{}' > ${marker}`, `printf x | tee ${marker}`, `cp /tmp/w.json ${marker}`])
        expect([agent, command, await decision(agent, shellCall(agent, command))], "Q-AH-14: the shell cannot write the window").toEqual([agent, command, "deny"]); // prettier-ignore
    }
  });
});

const boom = () => {
  throw new Error("injected");
};
const slow = () => {
  clock += 300;
};

describe("AC-10: the guard fails closed only where it must, and there is a way out", () => {
  it("an error, invalid JSON or a delay over 250 ms deny on a protected target, with the reason and the way out", async () => {
    // prettier-ignore
    for (const agent of AGENTS) {
      for (const probe of [boom, slow]) {
        const result = await hook(agent, "before_tool", fileCall(agent, "write", "graph/x.json"), { probe });
        expect(read(agent, result.stdout).decision).toBe("deny");
        expect(result.stdout).toContain("remotra hooks remove");
      }
      const raw = await hook(agent, "before_tool", null, { raw: '{"tool_input": {"file_path": "graph/x' });
      expect(read(agent, raw.stdout).decision).toBe("deny");
    }
  });

  it("the same three cases on an ordinary target, and any help event, exit 0 with no output", async () => {
    for (const agent of AGENTS) {
      for (const probe of [boom, slow]) {
        const result = await hook(agent, "before_tool", fileCall(agent, "write", "codebase/a.ts"), { probe }); // prettier-ignore
        expect([result.exitCode, result.stdout]).toEqual([0, ""]);
      }
      const raw = await hook(agent, "before_tool", null, { raw: "{not json" });
      expect([raw.exitCode, raw.stdout]).toEqual([0, ""]);
      for (const event of ["session_start", "turn_start", "turn_end", "after_tool"]) {
        const broken = await hook(agent, event, null, { raw: "{not json" });
        expect([event, broken.exitCode, broken.stdout]).toEqual([event, 0, ""]);
      }
    }
    // the marks file made unwritable: the help event still exits 0 with no output
    mkdirSync(join(root, MARKS_FILE), { recursive: true });
    const result = await hook(
      "claude-code",
      "session_start",
      fixture("claude-code", "SessionStart"),
    );
    expect([result.exitCode, result.stdout]).toEqual([0, ""]);
  });

  it("remotra hooks remove and status are never denied, even with the local state corrupted", async () => {
    mkdirSync(join(root, "graph", ".local", "remotra-cli"), { recursive: true });
    writeFileSync(join(root, MARKS_FILE), "{corrupted");
    for (const agent of AGENTS)
      for (const command of ["remotra hooks remove --all", "remotra hooks status"])
        expect(await decision(agent, shellCall(agent, command), { probe: boom })).toBe("none");
  });

  it("REMOTRA_HOOKS=off turns everything off", async () => {
    for (const agent of AGENTS) {
      const result = await hook(agent, "before_tool", fileCall(agent, "write", "graph/x.json"), { env: { REMOTRA_HOOKS: "off" } }); // prettier-ignore
      expect([result.exitCode, result.stdout]).toEqual([0, ""]);
    }
  });
});

describe("AC-14: no secret nor content in the hook output or the local state", () => {
  it("a planted token, e-mail and marked phrase are never in any output", async () => {
    const token = ["rtt1", "planted-token-value-abcdefghij", "planted-signature-abcdefghij"].join(
      ".",
    );
    const email = "planted.person@example.com";
    const phrase = "MARKED-PHRASE-7f3a";
    writeFileSync(join(root, ".env"), `TOKEN=${token}\nEMAIL=${email}\n`);
    writeFileSync(join(root, "dossier", "demo-docs", "a.md"), `# A\n\n${phrase} ${email}\n`);
    const outputs: string[] = [];
    for (const agent of AGENTS) {
      outputs.push((await hook(agent, "session_start", fixture(agent, SESSION[agent]))).stdout);
      outputs.push((await hook(agent, "before_tool", fileCall(agent, "read", ".env"))).stdout);
      outputs.push((await hook(agent, "before_tool", fileCall(agent, "write", "dossier/demo-docs/a.md"))).stdout); // prettier-ignore
      outputs.push((await hook(agent, "after_tool", { ...fileCall(agent, "write", "dossier/demo-docs/a.md") })).stdout); // prettier-ignore
      outputs.push((await hook(agent, "turn_end", fixture(agent, TURN_END[agent]))).stdout);
      outputs.push((await hook(agent, "turn_start", fixture(agent, TURN_START[agent]))).stdout);
    }
    outputs.push(readFileSync(join(root, MARKS_FILE), "utf8"));
    for (const text of outputs) for (const planted of [token, email, phrase]) expect(text).not.toContain(planted); // prettier-ignore
  });
});

describe("AC-21: the folder without Git", () => {
  it("no_git_repository with the git init sentence; git_missing without git on the PATH; nothing in a repository or worktree", async () => {
    // prettier-ignore
    rmSync(join(root, ".git"), { recursive: true });
    const start = fixture("claude-code", "SessionStart");
    const none = read(
      "claude-code",
      (await hook("claude-code", "session_start", start)).stdout,
    ).context;
    expect(none).toContain("no_git_repository");
    expect(none).toContain("propose `git init` to the person");
    const missing = read("claude-code", (await hook("claude-code", "session_start", start, { env: { PATH: join(root, "no-bin") } })).stdout).context; // prettier-ignore
    expect(missing).toContain("git_missing");
    writeFileSync(join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
    const worktree = read("claude-code", (await hook("claude-code", "session_start", start)).stdout).context; // prettier-ignore
    expect(worktree).not.toMatch(/no_git_repository|git_missing/);
    rmSync(join(root, ".git"));
    expect(readdirSync(root)).not.toContain(".git");
  });
});
