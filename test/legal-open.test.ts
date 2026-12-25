// `remotra legal open | close` (the author's decision on finding 70): the person opens legal/ to the Antigravity
// agent for a few minutes, from their own terminal; an agent running it through its shell (no terminal) is refused.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/cli.ts";
import { LEGAL_OPEN_FILE } from "../src/hooks/legal.ts";
import { readLine } from "../src/read-line.ts";

let root: string;
let clock: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-legal-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "a3000000-0000-4000-8000-0000000000a2" })); // prettier-ignore
  mkdirSync(join(root, "dossier", "demo-docs", "legal"), { recursive: true });
  clock = Date.parse("2026-12-17T10:00:00Z");
  prompts = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What the person types at the code prompt: by default, the code the command showed (read back from what it wrote). */
type Answer = (shown: string) => string | null;
const typesTheCode: Answer = (shown) => /\b([A-Z0-9]{4})\b/.exec(shown)?.[1] ?? "";
let prompts: string[] = [];

const legal = (args: string[], terminal: boolean, cwd = root, answer: Answer = typesTheCode) => {
  let shown = "";
  return run(["legal", ...args], {
    cwd,
    env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" },
    nodeVersion: process.versions.node,
    personTerminal: terminal,
    write: (text) => {
      shown += text;
      prompts.push(text);
    },
    readLine: async () => answer(shown),
    hook: { now: () => clock },
  });
};

const marker = () => join(root, LEGAL_OPEN_FILE);
const window = () => JSON.parse(readFileSync(marker(), "utf8")) as { opened_at: string; expires_at: string }; // prettier-ignore

/** An Antigravity write under legal/, through `remotra hook`, at the test's clock. */
async function antigravityWrite(): Promise<string> {
  const input = { hookEventName: "PreToolUse", conversationId: "c1", cwd: root, toolCall: { name: "write_file", args: { Path: join(root, "dossier/demo-docs/legal/terms.md"), Content: "x" } } }; // prettier-ignore
  const out = await run(["hook", "before_tool", "--agent", "antigravity"], {
    cwd: root,
    env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" },
    nodeVersion: process.versions.node,
    stdin: async () => JSON.stringify(input),
    hook: { now: () => clock, scheduleSync: () => {} },
  });
  return out.stdout ? (JSON.parse(out.stdout) as { decision: string }).decision : "none";
}

describe("Q-AH-14 (a): remotra legal open is for the person, in their own terminal", () => {
  it("without a terminal (an agent's shell), it refuses, says who it is for, and writes nothing", async () => {
    const result = await legal(["open"], false);
    expect(result.exitCode).toBe(EXIT.notExecuted);
    expect(result.stdout).toMatch(/for the person, in their own terminal/);
    expect(existsSync(marker())).toBe(false);
    expect(await antigravityWrite()).toBe("deny");
  });

  // the independent review of the critical controls (`_work/agent-hooks-review-codex.md`, finding 4): `script` gives the
  // agent a pseudo-terminal, so a terminal on stdin is not the person; the person types back a random code the command
  // shows, which the agent only reads after its command has ended
  it("a terminal without the typed code (a pseudo-terminal from script, input closed, a wrong code) refuses and writes nothing", async () => {
    for (const answer of [
      () => null,
      () => "",
      () => "ZZZZ",
      (shown: string) => `${typesTheCode(shown) ?? ""}X`,
    ] as Answer[]) {
      const result = await legal(["open"], true, root, answer);
      expect(result.exitCode, "Q-AH-14: legal open opens only with the code the person typed").toBe(EXIT.notExecuted); // prettier-ignore
      expect(result.stdout).toMatch(/code/);
      expect(existsSync(marker())).toBe(false);
    }
    expect(await antigravityWrite()).toBe("deny");
  });

  it("the code is shown before it is asked, and the answer is read trimmed and in any case", async () => {
    const result = await legal(
      ["open"],
      true,
      root,
      (shown) => ` ${(typesTheCode(shown) ?? "").toLowerCase()} \n`,
    );
    expect(result.exitCode).toBe(EXIT.ok);
    expect(prompts.join("")).toMatch(/type the code [A-Z0-9]{4}/);
    expect(prompts.join("")).not.toMatch(/[01ILO]{4}/);
  });

  it("in the person's terminal, it opens legal/ for 10 minutes by default, and the Antigravity write passes until then", async () => {
    const result = await legal(["open"], true);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).toMatch(/10 min/);
    expect(Date.parse(window().expires_at) - clock).toBe(10 * 60_000);
    expect(readFileSync(join(root, "graph", ".local", "remotra-cli", ".gitignore"), "utf8")).toBe("*\n"); // prettier-ignore
    expect(await antigravityWrite()).toBe("none");
    clock += 10 * 60_000 + 1;
    expect(await antigravityWrite()).toBe("deny");
  });

  it("--minutes from 1 to 60; outside that, the usage and no window", async () => {
    expect((await legal(["open", "--minutes", "60"], true)).exitCode).toBe(EXIT.ok);
    expect(Date.parse(window().expires_at) - clock).toBe(60 * 60_000);
    rmSync(marker());
    for (const bad of ["61", "0", "-5", "abc", "1.5", ""]) {
      const result = await legal(["open", "--minutes", bad], true);
      expect([bad, result.exitCode]).toEqual([bad, EXIT.notExecuted]);
      expect(result.stdout).toMatch(/remotra legal open/);
      expect(existsSync(marker())).toBe(false);
    }
  });

  it("close ends the window at once (from anywhere: closing never opens anything)", async () => {
    await legal(["open", "--minutes", "30"], true);
    expect(await antigravityWrite()).toBe("none");
    const closed = await legal(["close"], false);
    expect(closed.exitCode).toBe(EXIT.ok);
    expect(existsSync(marker())).toBe(false);
    expect(await antigravityWrite()).toBe("deny");
    expect((await legal(["close"], true)).exitCode).toBe(EXIT.ok);
  });

  it("--json carries the window; outside a project, it says so; the usage and --help", async () => {
    const json = JSON.parse((await legal(["open", "--json"], true)).stdout) as Record<
      string,
      unknown
    >;
    expect(json).toMatchObject({ ok: true, result: "opened", minutes: 10, expires_at: new Date(clock + 600_000).toISOString() }); // prettier-ignore
    const outside = mkdtempSync(join(tmpdir(), "remotra-legal-none-"));
    try {
      const result = await legal(["open"], true, outside);
      expect(result.exitCode).toBe(EXIT.notExecuted);
      expect(result.stdout).toMatch(/remotra\.json/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
    expect((await legal([], true)).stdout).toMatch(/remotra legal open \[--minutes N\]/);
    expect((await legal(["--help"], false)).exitCode).toBe(EXIT.ok);
  });
});

// The author's rehearsal: in a real terminal, the code typed right was refused, because the real reader
// lost the line (`read-line.test.ts`). Here the command runs with that reader over a stream, as the executable wires
// it; the person reads the code on the screen and types it back, and only this test plays the person.

/** `remotra legal open` with the real reader; `types` is what the person types after reading the code (null closes
 * the input without a line). */
const throughReader = (types: (code: string) => string | null) => {
  const input = new PassThrough();
  return run(["legal", "open"], {
    cwd: root,
    env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" },
    nodeVersion: process.versions.node,
    personTerminal: true,
    write: (text) => {
      const code = typesTheCode(text);
      if (!code) return;
      const typed = types(code);
      // the person answers after the prompt, while the command waits
      setImmediate(() => (typed === null ? input.end() : input.write(`${typed}\n`)));
    },
    readLine: () => readLine(input),
    hook: { now: () => clock },
  });
};

/** A code one letter off the shown one. */
const oneOff = (code: string) => (code.startsWith("A") ? "B" : "A") + code.slice(1);

describe("Q-AH-16 (a): legal open with the real reader, the person typing on the input", () => {
  it("the code typed right opens legal/", async () => {
    const result = await throughReader((code) => code);
    expect(result.exitCode, "Q-AH-16: the code typed right opens legal/").toBe(EXIT.ok);
    expect(result.stdout).toMatch(/10 min/);
    expect(Date.parse(window().expires_at) - clock).toBe(10 * 60_000);
    expect(await antigravityWrite()).toBe("none");
  });

  it("a wrong code, or the input closed without a line, keeps legal/ closed", async () => {
    for (const types of [oneOff, () => null]) {
      const result = await throughReader(types);
      expect(result.exitCode).toBe(EXIT.notExecuted);
      expect(result.stdout).toMatch(/The code does not match/);
      expect(existsSync(marker())).toBe(false);
    }
    expect(await antigravityWrite()).toBe("deny");
  });
});
