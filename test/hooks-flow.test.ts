// The typical session of the token-cost criterion, on the CLI side, with an injected clock: open, a compaction in the middle, 20 turns,
// 30 edits under dossier/, 10 foreground commands, 3 changes of the pending set (each one stored by the detached sync).
// With the Claude Code adapter: the context the hooks inject sums up to 6 KB, and the CLI line is 0 bytes. Without an
// adapter: the CLI line sums up to 1 KB, the CLI's share of the 4 KB budget (the MCP's share, 3 KB, is measured in
// `apps/mcp/test/integration/hooks-flow.test.ts`), and it only carries the CLI's codes. No hook opens the network.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/cli.ts";
import { CLI_CODES, MAX_BYTES, MAX_LINES } from "../src/hooks/attention.ts";
import { INSTALL_FILE, LAUNCH_FILE, MARKS_FILE, readMarks, writeJsonFile } from "../src/hooks/state.ts"; // prettier-ignore
import { afterSync } from "../src/hooks/sync-batch.ts";
import { installedCli, writeProfiles } from "./helpers.ts";

export const FLOW = { turns: 20, edits: 30, commands: 10, changes: 3, compactionAt: 10 } as const;
const CONTEXT_BUDGET = 6 * 1024;
const CLI_LINE_BUDGET = 1024;

let root: string;
let clock: number;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-hooks-flow-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "flow" }));
  mkdirSync(join(root, "dossier", "app-docs"), { recursive: true });
  mkdirSync(join(root, ".git"));
  writeProfiles(root);
  clock = Date.parse("2026-12-16T09:00:00Z");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const env = () => ({ PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" });

async function hook(event: string, input: Record<string, unknown>) {
  const result = await run(["hook", event, "--agent", "claude-code"], {
    cwd: root, env: env(), nodeVersion: process.versions.node,
    stdin: async () => JSON.stringify({ session_id: "flow", cwd: root, ...input }),
    hook: { now: () => clock, scheduleSync: () => {} },
  }); // prettier-ignore
  if (!result.stdout) return 0;
  const out = JSON.parse(result.stdout) as { hookSpecificOutput?: { additionalContext?: string } };
  return Buffer.byteLength(out.hookSpecificOutput?.additionalContext ?? "");
}

/** A foreground command (`remotra find`): the bytes of its pending line on stderr, and the codes in it. */
async function command() {
  const result = await run(["find", "decisão"], { cwd: root, env: env(), nodeVersion: process.versions.node, hook: { now: () => clock } }); // prettier-ignore
  return { bytes: Buffer.byteLength(result.stderr ?? ""), line: result.stderr ?? "" };
}

/** The summary the detached sync stores at each change of the pending set: one more address each time. */
const change = (n: number) =>
  afterSync(root, clock, { generation: n, items: [{ code: "reviews_due", count: n, addresses: Array.from({ length: n }, (_, i) => `doc-${i}#s`) }] }, clock); // prettier-ignore

/** One edit under dossier/: through the guard and the after-tool hook, or, without hooks, the dirty mark alone. */
async function edit(withAdapter: boolean, n: number): Promise<number> {
  const file_path = join(root, "dossier", "app-docs", `f${n}.md`);
  if (!withAdapter) {
    writeJsonFile(root, MARKS_FILE, { ...readMarks(root), dirty_since: readMarks(root).dirty_since ?? new Date(clock).toISOString() }); // prettier-ignore
    return 0;
  }
  const before = await hook("before_tool", { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path } }); // prettier-ignore
  return before + (await hook("after_tool", { hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path } })); // prettier-ignore
}

/** Runs the typical session; returns the bytes injected by the hooks and printed on the CLI's stderr. */
async function session(withAdapter: boolean) {
  let injected = 0;
  let cliBytes = 0;
  const lines: string[] = [];
  const changesAt = new Set([4, 11, 17]);
  if (withAdapter) injected += await hook("session_start", { hook_event_name: "SessionStart", source: "startup" }); // prettier-ignore
  let edits = 0;
  let commands = 0;
  for (let turn = 1; turn <= FLOW.turns; turn++) {
    clock += 60_000;
    if (changesAt.has(turn)) change([...changesAt].indexOf(turn) + 1);
    if (withAdapter && turn === FLOW.compactionAt) injected += await hook("session_start", { hook_event_name: "SessionStart", source: "compact" }); // prettier-ignore
    if (withAdapter)
      injected += await hook("turn_start", { hook_event_name: "UserPromptSubmit", prompt: "x" });
    // one or two edits per turn, 30 in the session; each one marks the copy dirty
    for (let e = 0; e < (turn <= 10 ? 2 : 1) && edits < FLOW.edits; e++, edits++)
      injected += await edit(withAdapter, edits);
    if (turn % 2 === 0 && commands < FLOW.commands) {
      const out = await command();
      cliBytes += out.bytes;
      if (out.line) lines.push(out.line);
      commands++;
    }
    if (withAdapter)
      injected += await hook("turn_end", { hook_event_name: "Stop", stop_hook_active: false });
  }
  expect([edits, commands]).toEqual([FLOW.edits, FLOW.commands]);
  return { injected, cliBytes, lines };
}

describe("AC-19: the token cost of a typical session, on the CLI side", () => {
  it("with the Claude Code adapter: up to 6 KB of injected context, 0 bytes of CLI line, no network", async () => {
    const cli = installedCli();
    writeJsonFile(root, LAUNCH_FILE, { cli_path: cli });
    writeJsonFile(root, INSTALL_FILE, { agents: [{ agent: "claude-code", groups: ["context", "turn", "sync", "guards"], files: [] }] }); // prettier-ignore
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network blocked"));
    const { injected, cliBytes } = await session(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    console.log(`AC-19 with adapter: ${injected} bytes injected, ${cliBytes} bytes of CLI line`);
    expect(injected).toBeGreaterThan(0);
    expect(injected).toBeLessThanOrEqual(CONTEXT_BUDGET);
    expect(cliBytes).toBe(0);
  });

  it("without an adapter: the CLI line sums up to 1 KB, only the CLI's codes, each line short", async () => {
    const { cliBytes, lines } = await session(false);
    console.log(`AC-19 without adapter: ${cliBytes} bytes of CLI line in ${lines.length} lines`);
    expect(cliBytes).toBeLessThanOrEqual(CLI_LINE_BUDGET);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.split("\n").filter(Boolean).length).toBeLessThanOrEqual(MAX_LINES);
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(MAX_BYTES);
      const codes = /pending: ([a-z_, ]+)\./.exec(line)![1]!.split(", ");
      for (const code of codes) expect(CLI_CODES).toContain(code);
    }
  });
});
