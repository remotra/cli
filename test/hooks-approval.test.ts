// The guard of the person's approval, in the four agents, from the payloads recorded in `fixtures/hooks/`: an item of the
// inventory going to `verified`, a surface going to `approved` and a document of the Docs going to or from `approved` ask
// for the person's yes, by a passage or by the whole file; any other change of the same files passes; nothing is denied.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli.ts";
import { AGENTS, type Agent } from "../src/hooks/codecs.ts";
import { patchSteps } from "../src/hooks/approvals.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "hooks");
const INVENTORY = "dossier/design-system-demo/inventory.md";
const CONFIG = "dossier/design-system-demo/ds.config.json";
const CORE = "dossier/demo-docs/foundation/core.md";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra approval ção-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "p" }));
  put(INVENTORY, inventory("built", "verified"));
  put(CONFIG, config("proposed"));
  put(CORE, doc("draft"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text: string) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}
const inventory = (button: string, icon: string, note = "first") =>
  `# Inventory\n\nStatus vocabulary: planned · built · verified.\n\n| component | group | layer | source | status | origin |\n|---|---|---|---|---|---|\n| Button | core | L1 | C1 | ${button} | ${note} |\n| Icon | core | L1 | C2 | ${icon} | brief |\n`;
const config = (status: string, name = "Demo") =>
  `${JSON.stringify({ name, surfaces: [{ id: "app", kit: "ui_kits/app", status }] }, null, 2)}\n`;
const doc = (status: string, body = "Text.") =>
  `---\nid: core\nstatus: ${status}\n---\n# Core\n\n${body}\n\nstatus: approved\n`;

const fixture = (agent: Agent, name: string) =>
  JSON.parse(readFileSync(join(FIXTURES, agent, `${name}.json`), "utf8")) as Record<string, unknown>; // prettier-ignore

/** The unified diff of one changed run of lines, as OpenCode shows it, and the same hunk in Codex's patch. */
function hunk(before: string, after: string): string {
  const [a, b] = [before.split("\n"), after.split("\n")];
  let head = 0;
  while (head < a.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < Math.min(a.length, b.length) - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const context = head > 0 ? [` ${a[head - 1]}`] : [];
  const removed = a.slice(head, a.length - tail).map((l) => `-${l}`);
  const added = b.slice(head, b.length - tail).map((l) => `+${l}`);
  return ["@@ -1,1 +1,1 @@", ...context, ...removed, ...added].join("\n");
}

type How = "whole" | "passage";
/** The call of each agent that takes the file from what it is to `after`. */
function call(agent: Agent, path: string, after: string, how: How): Record<string, unknown> {
  const abs = join(root, path);
  const before = readFileSync(abs, "utf8");
  // the changed line alone, as an agent writes a passage
  const [old, now] = [before.split("\n"), after.split("\n")];
  const at = old.findIndex((line, i) => line !== now[i]);
  if (agent === "claude-code") {
    const input = how === "whole" ? { file_path: abs, content: after } : { file_path: abs, old_string: old[at], new_string: now[at] }; // prettier-ignore
    return { ...fixture(agent, "PreToolUse-Write"), cwd: root, tool_name: how === "whole" ? "Write" : "Edit", tool_input: input }; // prettier-ignore
  }
  if (agent === "codex") {
    const added = after.replace(/\n$/, "").split("\n").map((l) => `+${l}`).join("\n"); // prettier-ignore
    const body = how === "whole" ? `*** Add File: ${path}\n${added}` : `*** Update File: ${path}\n${hunk(before, after).replace(/^@@.*$/m, "@@")}`; // prettier-ignore
    return { ...fixture(agent, "PreToolUse-apply_patch"), cwd: root, tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch` } }; // prettier-ignore
  }
  if (agent === "antigravity") {
    const base = fixture(agent, how === "whole" ? "PreToolUse-write_file" : "PreToolUse-edit_file");
    const args = how === "whole" ? { Path: abs, Content: after, Overwrite: true } : { Path: abs, Target: old[at], Replacement: now[at] }; // prettier-ignore
    return { ...base, cwd: root, toolCall: { ...(base["toolCall"] as object), args } };
  }
  const patch = `Index: ${path}\n===\n--- ${path}\n+++ ${path}\n${hunk(before, after)}\n`;
  return { ...fixture(agent, "perm-evaluate-edit"), directory: root, resources: [path], metadata: { files: [{ file: path, patch, status: "modified" }] } }; // prettier-ignore
}

async function answer(
  agent: Agent,
  input: unknown,
  probe?: () => void,
): Promise<{ stdout: string; decision: string }> {
  const result = await run(["hook", "before_tool", "--agent", agent], {
    cwd: root,
    env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" },
    nodeVersion: process.versions.node,
    stdin: async () => (typeof input === "string" ? input : JSON.stringify(input)),
    hook: { scheduleSync: () => {}, ...(probe ? { guardProbe: probe } : {}) },
  });
  expect(result.exitCode).toBe(0);
  if (result.stdout === "") return { stdout: "", decision: "none" };
  const out = JSON.parse(result.stdout) as Record<string, unknown>;
  const specific = out["hookSpecificOutput"] as Record<string, unknown> | undefined;
  // Codex has no `ask`: the line to the person and the reason to the agent stand for it
  const asked = agent === "codex" && out["systemMessage"] && specific?.["additionalContext"] ? "ask" : "none"; // prettier-ignore
  return { stdout: result.stdout, decision: String(specific?.["permissionDecision"] ?? out["decision"] ?? asked) }; // prettier-ignore
}

/** Claude Code's own calls, as it writes a file, a passage and a list of passages. */
const write = (path: string, content: string) => ({ ...fixture("claude-code", "PreToolUse-Write"), cwd: root, tool_input: { file_path: join(root, path), content } }); // prettier-ignore
const edit = (path: string, input: object) => ({ ...fixture("claude-code", "PreToolUse-Write"), cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, path), ...input } }); // prettier-ignore
const multi = (input: object) => ({ ...fixture("claude-code", "PreToolUse-Write"), cwd: root, tool_name: "MultiEdit", tool_input: { file_path: join(root, INVENTORY), ...input } }); // prettier-ignore

const fails = () => {
  throw new Error("planted");
};

const everyWay = AGENTS.flatMap((agent) =>
  (["whole", "passage"] as const).map((how) => [agent, how] as const),
);

describe("AC-11: the person's approval asks for their yes", () => {
  it.each(everyWay)("%s, %s: an approval asks, and nothing is denied", async (agent, how) => {
    const cases: [string, string, string][] = [
      ["an item to verified", INVENTORY, inventory("verified", "verified")],
      ["a surface to approved", CONFIG, config("approved")],
      ["a document to approved", CORE, doc("approved")],
    ];
    for (const [name, path, after] of cases)
      expect([name, (await answer(agent, call(agent, path, after, how))).decision]).toEqual([name, "ask"]); // prettier-ignore
    put(CORE, doc("approved"));
    for (const status of ["draft", "in_review", "superseded"])
      expect([status, (await answer(agent, call(agent, CORE, doc(status), how))).decision]).toEqual([status, "ask"]); // prettier-ignore
  });

  it.each(everyWay)("%s, %s: any other change of the same files passes", async (agent, how) => {
    const cases: [string, string, string][] = [
      ["another state", INVENTORY, inventory("awaiting-visual-check", "verified")],
      ["another cell of the row", INVENTORY, inventory("built", "verified", "second")],
      ["a verified item goes back to work", INVENTORY, inventory("built", "in-progress")],
      ["another key of the configuration", CONFIG, config("proposed", "Other")],
      ["a document's text", CORE, doc("draft", "Other text.")],
      ["a document to review", CORE, doc("in_review")],
    ];
    for (const [name, path, after] of cases)
      expect([name, (await answer(agent, call(agent, path, after, how))).decision]).toEqual([name, "none"]); // prettier-ignore
    put(CORE, doc("approved"));
    const edited = call(agent, CORE, doc("approved", "Other text."), how);
    expect((await answer(agent, edited)).decision).toBe("none");
  });

  it("a new file already approved asks; the same names elsewhere do not", async () => {
    expect((await answer("claude-code", write("dossier/demo-docs/idea/new.md", doc("approved")))).decision).toBe("ask"); // prettier-ignore
    for (const path of ["dossier/demo-dev/specs/a.md", "codebase/inventory.md", "dossier/design-system-demo/docs/inventory.md", "dossier/notes/a.md"])
      expect([path, (await answer("claude-code", write(path, doc("approved") + inventory("verified", "verified")))).decision]).toEqual([path, "none"]); // prettier-ignore
  });

  it("a change it cannot read asks, never denies: no passage, a passage that is not there, a broken file", async () => {
    for (const input of [
      {},
      { old_string: "not there", new_string: "x" },
      { edits: [{ old_string: 1 }] },
    ])
      expect((await answer("claude-code", edit(INVENTORY, input))).decision).toBe("ask");
    expect((await answer("claude-code", edit(CONFIG, { content: "{broken" }))).decision).toBe("ask"); // prettier-ignore
    // an adapter installed by an earlier version sends no patch
    const { metadata: _, ...old } = call("opencode", INVENTORY, inventory("built", "built"), "whole"); // prettier-ignore
    expect((await answer("opencode", old)).decision).toBe("ask");
  });

  it.each(AGENTS)(
    "%s: an error of the guard asks on one of these files, and only there",
    async (agent) => {
      for (const path of [INVENTORY, CONFIG, CORE]) {
        const same = readFileSync(join(root, path), "utf8");
        expect([path, (await answer(agent, call(agent, path, `${same}\n`, "whole"), fails)).decision]).toEqual([path, "ask"]); // prettier-ignore
      }
      put("codebase/a.ts", "a\n");
      expect((await answer(agent, call(agent, "codebase/a.ts", "b\n", "whole"), fails)).decision).toBe("none"); // prettier-ignore
      // an input nobody can read: only what its text names is known
      expect((await answer(agent, `{"broken ${INVENTORY}`)).decision).toBe("ask");
      expect((await answer(agent, `{"broken ${CORE}`)).decision).toBe("ask");
      expect((await answer(agent, '{"broken codebase/a.ts')).decision).toBe("none");
    },
  );

  it("several passages in one call, every occurrence, and Windows line endings", async () => {
    put(INVENTORY, inventory("built", "built").replaceAll("\n", "\r\n"));
    const edits = [{ old_string: "first", new_string: "second" }, { old_string: "| C2 | built |", new_string: "| C2 | verified |" }]; // prettier-ignore
    expect((await answer("claude-code", multi({ edits }))).decision).toBe("ask");
    expect((await answer("claude-code", multi({ old_string: "| built |", new_string: "| verified |", replace_all: true }))).decision).toBe("ask"); // prettier-ignore
    expect((await answer("claude-code", multi({ edits: edits.slice(0, 1) }))).decision).toBe("none"); // prettier-ignore
  });

  it("the output never carries the text of the change", async () => {
    const mark = "planted sentence";
    for (const agent of AGENTS) {
      const { stdout } = await answer(agent, call(agent, CORE, doc("approved", mark), "whole"));
      expect(stdout).not.toBe("");
      expect(stdout).not.toContain(mark);
    }
  });
});

describe("the passages of a patch", () => {
  it("each hunk, with its context, before and after", () => {
    const patch = "--- a\n+++ a\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n@@ -9 +9 @@\n+nine\n\\ No newline at end of file\n"; // prettier-ignore
    expect(patchSteps(patch)).toEqual([
      { from: "one\ntwo", to: "one\n2" },
      { from: "", to: "nine" },
    ]);
  });
});
