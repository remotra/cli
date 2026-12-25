// A spy over file reads proves the hook itself never opens a `.env` while it denies reading
// one, in the four agents.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// hoisted with the mocks, which run before the module body
const { opened, record, wrap } = vi.hoisted(() => {
  const seen: string[] = [];
  const note = (path: unknown) => {
    if (typeof path === "string" || path instanceof URL) seen.push(String(path));
  };
  const spy =
    <F extends (...args: never[]) => unknown>(fn: F) =>
    (...args: Parameters<F>) => {
      note(args[0]);
      return fn(...args);
    };
  return { opened: seen, record: note, wrap: spy };
});

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const spied = { ...fs, readFileSync: wrap(fs.readFileSync), openSync: wrap(fs.openSync), createReadStream: wrap(fs.createReadStream), readFile: wrap(fs.readFile), open: wrap(fs.open) }; // prettier-ignore
  return { ...spied, default: spied };
});
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const spied = { ...fs, readFile: (p: Parameters<typeof fs.readFile>[0], ...rest: [never]) => (record(p), fs.readFile(p, ...rest)), open: (p: Parameters<typeof fs.open>[0], ...rest: [never]) => (record(p), fs.open(p, ...rest)) }; // prettier-ignore
  return { ...spied, default: spied };
});

const { run } = await import("../src/cli.ts");
const { AGENTS } = await import("../src/hooks/codecs.ts");

const root = mkdtempSync(join(tmpdir(), "remotra-envspy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("AC-08: the hook never opens a .env", () => {
  it("denies the read and opens no .env file", async () => {
    writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "p" }));
    mkdirSync(join(root, "config"));
    for (const name of [".env", "config/.env.local", ".env.production"]) writeFileSync(join(root, name), "SECRET=1\n"); // prettier-ignore
    const inputs: Record<string, (path: string) => unknown> = {
      "claude-code": (p) => ({ session_id: "s", cwd: root, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: p } }), // prettier-ignore
      codex: (p) => ({ session_id: "s", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: `cat ${p}` } }), // prettier-ignore
      antigravity: (p) => ({ conversationId: "s", cwd: root, hookEventName: "PreToolUse", toolCall: { name: "read_file", args: { Path: p } } }), // prettier-ignore
      opencode: (p) => ({ sessionID: "s", directory: root, action: "read", resources: [p] }),
    };
    for (const agent of AGENTS)
      for (const name of [".env", "config/.env.local", ".env.production"]) {
        const result = await run(["hook", "before_tool", "--agent", agent], { cwd: root, env: { PATH: "" }, nodeVersion: process.versions.node, stdin: async () => JSON.stringify(inputs[agent]!(join(root, name))), hook: { scheduleSync: () => {} } }); // prettier-ignore
        expect([agent, name, result.stdout]).toEqual([agent, name, expect.stringMatching(/deny/)]);
      }
    expect(opened.filter((p) => /\.env/.test(p))).toEqual([]);
    // the control: the spy sees the reads the hook does make (the session start reads `remotra.json`)
    await run(["hook", "session_start", "--agent", "claude-code"], { cwd: root, env: { PATH: "" }, nodeVersion: process.versions.node, stdin: async () => JSON.stringify({ session_id: "s", cwd: root, source: "startup" }), hook: { scheduleSync: () => {} } }); // prettier-ignore
    expect(opened.some((p) => p.endsWith("remotra.json"))).toBe(true);
  });
});
