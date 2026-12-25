// The grouped sync after edits and the pending line of the foreground commands, with an injected clock: the detached
// process's wait, the lock shared with the foreground sync, the summary stored unshown, and the line on stderr (only
// the CLI's codes, suppressed where hooks are active, once per change, short, never in `--json`).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli.ts";
import { MAX_BYTES, MAX_LINES, render } from "../src/hooks/attention.ts";
import { LAUNCH_FILE, MARKS_FILE, INSTALL_FILE, readMarks, writeJsonFile } from "../src/hooks/state.ts"; // prettier-ignore
import { BATCH_LOCK, SYNC_LOCK, afterSync, noteCliVersion, scheduleSync, syncBatch, tryLock, unlock, withSyncLock } from "../src/hooks/sync-batch.ts"; // prettier-ignore
import { hooksActiveHere } from "../src/hooks/attention.ts";
import { installedCli, writeProfiles } from "./helpers.ts";

let root: string;
let clock: number;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-hooks-sync-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "p" }));
  mkdirSync(join(root, "dossier", "demo-docs"), { recursive: true });
  clock = Date.parse("2026-12-16T03:00:00Z");
  // the person already said no to the hooks here, so `hooks_undecided` stays out of these lines
  writeJsonFile(root, INSTALL_FILE, { agents: [], declined_at: new Date(clock).toISOString() });
});
// on Windows a folder is not taken out while a process that was just started in it still ends
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const env = () => ({ PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" });

async function afterTool(path: string, scheduled: string[]) {
  return run(["hook", "after_tool", "--agent", "claude-code"], {
    cwd: root, env: env(), nodeVersion: process.versions.node,
    stdin: async () => JSON.stringify({ session_id: "s", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: join(root, path) } }), // prettier-ignore
    hook: { now: () => clock, scheduleSync: (r) => scheduled.push(r) },
  }); // prettier-ignore
}

describe("AC-06: an edit fires one sync", () => {
  it("ten writes under dossier/ in 15 s give one detached sync, 20 s after the last; a write elsewhere fires nothing", async () => {
    // prettier-ignore
    const scheduled: string[] = [];
    const syncs: number[] = [];
    // the edits keep coming while the detached process waits: the sleep advances the clock and writes an edit
    let pendingEdits = 10;
    const sleep = async (ms: number) => {
      const step = Math.min(ms, 1500);
      clock += step;
      if (pendingEdits > 0) {
        pendingEdits--;
        await afterTool(`dossier/demo-docs/f${pendingEdits}.md`, scheduled);
      }
    };
    await afterTool("dossier/demo-docs/first.md", scheduled);
    await syncBatch(root, { now: () => clock, sleep, sync: async () => (syncs.push(clock), { exitCode: 0, attention: null }) }); // prettier-ignore
    expect(syncs.length).toBe(1);
    const lastEdit = Date.parse(readMarks(root).last_edit_at!);
    expect(syncs[0]! - lastEdit).toBeGreaterThanOrEqual(20_000);
    expect(syncs[0]! - lastEdit).toBeLessThan(21_500);
    expect(readMarks(root).dirty_since).toBeNull();
    const before = scheduled.length;
    await afterTool("src/app.ts", scheduled);
    expect(scheduled.length).toBe(before);
    expect(readMarks(root).dirty_since).toBeNull();
  });

  // the independent review of the critical controls (`_work/agent-hooks-review-codex.md`, finding 5; rehearsal finding
  // 14): an edit by the shell (`printf >>`) also marks the copy and schedules the sync; a shell call that changed
  // nothing under dossier/ schedules nothing
  it("a shell call that changed dossier/ marks the copy and schedules one sync; one that changed nothing, none", async () => {
    spawnSync("git", ["init", "-q"], { cwd: root });
    const shell = (command: string, scheduled: string[]) =>
      run(["hook", "after_tool", "--agent", "claude-code"], {
        cwd: root, env: env(), nodeVersion: process.versions.node,
        stdin: async () => JSON.stringify({ session_id: "s", cwd: root, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command } }), // prettier-ignore
        hook: { now: () => clock, scheduleSync: (r) => scheduled.push(r) },
      }); // prettier-ignore
    const scheduled: string[] = [];
    await shell("ls", scheduled);
    expect(scheduled.length).toBe(0);
    writeFileSync(join(root, "dossier", "demo-docs", "a.md"), "edited by the shell\n");
    await shell("printf 'edited by the shell\\n' >> dossier/demo-docs/a.md", scheduled);
    expect(scheduled.length, "AC-06: a shell edit under dossier/ schedules the sync").toBe(1);
    expect(readMarks(root).dirty_since).toBe(new Date(clock).toISOString());
    clock += 1000;
    await shell("git status", scheduled);
    expect(scheduled.length).toBe(1);
    writeFileSync(join(root, "src.ts"), "outside\n");
    await shell("echo x > src.ts", scheduled);
    expect(scheduled.length).toBe(1);
  });

  // the delta review (`_work/agent-hooks-review-codex-delta.md`, the new finding): an edit followed by a commit in the
  // SAME shell call leaves the tree clean and the changed-files view equal to the last one; the move of HEAD to a commit
  // with another dossier/ tree is what shows it
  it("a shell edit committed in the same call schedules the sync; HEAD moving without a dossier/ change does not", async () => {
    const gitIn = (...args: string[]) => spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }); // prettier-ignore
    const commit = (message: string) => { gitIn("add", "-A"); gitIn("commit", "-q", "-m", message); }; // prettier-ignore
    const shell = (command: string, scheduled: string[]) =>
      run(["hook", "after_tool", "--agent", "claude-code"], {
        cwd: root, env: env(), nodeVersion: process.versions.node,
        stdin: async () => JSON.stringify({ session_id: "s", cwd: root, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command } }), // prettier-ignore
        hook: { now: () => clock, scheduleSync: (r) => scheduled.push(r) },
      }); // prettier-ignore
    const file = join(root, "dossier", "demo-docs", "a.md");
    gitIn("init", "-q");
    writeFileSync(file, "first\n");
    commit("first");
    const scheduled: string[] = [];
    // the first look has no old HEAD: quiet, however many commits exist
    await shell("ls", scheduled);
    expect(scheduled.length, "the first look is no change").toBe(0);
    // the edit and the commit in one call: the tree is clean again and the view is the empty one
    const base = scheduled.length;
    writeFileSync(file, "second\n");
    commit("second");
    await shell("echo second > dossier/demo-docs/a.md && git commit -am second", scheduled);
    expect(
      scheduled.length,
      "AC-06: an edit committed in the same shell call schedules the sync",
    ).toBe(base + 1);
    // a commit outside dossier/ changes no dossier/ tree
    writeFileSync(join(root, "src.ts"), "outside\n");
    commit("outside");
    await shell("git commit -am outside", scheduled);
    expect(scheduled.length, "a commit outside dossier/ schedules nothing").toBe(base + 1);
    // a reset to an older commit, and a checkout of a detached HEAD, change the dossier/ tree the same way
    gitIn("tag", "tip");
    gitIn("reset", "-q", "--hard", "HEAD~2");
    await shell("git reset --hard HEAD~2", scheduled);
    expect(scheduled.length, "a reset that changes dossier/ schedules the sync").toBe(base + 2);
    gitIn("checkout", "-q", "--detach", "HEAD");
    await shell("git checkout --detach", scheduled);
    expect(scheduled.length, "a detached HEAD at the same commit changes nothing").toBe(base + 2);
    gitIn("checkout", "-q", "--detach", "tip");
    await shell("git checkout", scheduled);
    expect(
      scheduled.length,
      "a checkout of a commit with another dossier/ tree, on a detached HEAD",
    ).toBe(base + 3);
  });

  it("a shell call asks Git nothing: a filter the repository names does not run, and a folder without Git is seen too", async () => {
    const ran = join(root, "ran");
    spawnSync("git", ["init", "-q"], { cwd: root });
    spawnSync("git", ["config", "filter.x.clean", `touch '${ran}'; cat`], { cwd: root });
    writeFileSync(join(root, ".gitattributes"), "*.md filter=x\n");
    const file = join(root, "dossier", "demo-docs", "a.md");
    writeFileSync(file, "one\n");
    spawnSync("git", ["-c", "filter.x.clean=", "add", "."], { cwd: root });
    const scheduled: string[] = [];
    const shell = () =>
      run(["hook", "after_tool", "--agent", "claude-code"], {
        cwd: root, env: env(), nodeVersion: process.versions.node,
        stdin: async () => JSON.stringify({ session_id: "s", cwd: root, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" } }), // prettier-ignore
        hook: { now: () => clock, scheduleSync: (r) => scheduled.push(r) },
      }); // prettier-ignore
    await shell();
    // the same size at another time: what Git would have to read, by the filter, to tell
    utimesSync(file, new Date(clock + 5000), new Date(clock + 5000));
    await shell();
    expect(existsSync(ran), "the repository's filter did not run").toBe(false);
    expect(scheduled.length).toBe(1);
    rmSync(join(root, ".git"), { recursive: true });
    writeFileSync(file, "without Git\n");
    await shell();
    expect(scheduled.length, "an edit is seen without Git").toBe(2);
  });

  it("in a repository with no commit yet, the first commit with dossier/ in it, in the same call as the edit, is seen", async () => {
    const gitIn = (...args: string[]) => spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root }); // prettier-ignore
    const shell = (command: string, scheduled: string[]) =>
      run(["hook", "after_tool", "--agent", "claude-code"], {
        cwd: root, env: env(), nodeVersion: process.versions.node,
        stdin: async () => JSON.stringify({ session_id: "s", cwd: root, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command } }), // prettier-ignore
        hook: { now: () => clock, scheduleSync: (r) => scheduled.push(r) },
      }); // prettier-ignore
    gitIn("init", "-q");
    const scheduled: string[] = [];
    await shell("ls", scheduled);
    expect(scheduled.length, "the first look is no change").toBe(0);
    writeFileSync(join(root, "dossier", "demo-docs", "a.md"), "first\n");
    gitIn("add", "-A");
    gitIn("commit", "-q", "-m", "first");
    await shell("echo first > dossier/demo-docs/a.md && git commit -qam first", scheduled);
    expect(scheduled.length, "the first commit, with dossier/ in it").toBe(1);
    expect(readMarks(root).dirty_since).toBe(new Date(clock).toISOString());
  });

  it("one detached process per copy: with one registered and alive, no other starts", () => {
    const outside = mkdtempSync(join(tmpdir(), "remotra-fake-batch-"));
    const marker = join(outside, "ran");
    const fake = join(outside, "cli.mjs");
    writeFileSync(fake, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(marker)}, "x");\n`); // prettier-ignore
    mkdirSync(join(root, "graph", ".local", "remotra-cli"), { recursive: true });
    expect(tryLock(root, BATCH_LOCK)).toBe(true);
    scheduleSync(root, fake);
    unlock(root, BATCH_LOCK);
    scheduleSync(root, fake);
    const until = Date.now() + 5000;
    while (!existsSync(marker) && Date.now() < until) spawnSync(process.execPath, ["-e", "setTimeout(()=>{},50)"]); // prettier-ignore
    expect(readFileSync(marker, "utf8")).toBe("x");
    rmSync(outside, { recursive: true, force: true });
  });

  it("with a sync running, another waits for the lock; the foreground sync waits too", async () => {
    mkdirSync(join(root, "graph", ".local", "remotra-cli"), { recursive: true });
    expect(tryLock(root, SYNC_LOCK)).toBe(true);
    const order: string[] = [];
    let waits = 0;
    const second = withSyncLock(root, { sleep: async () => { waits++; if (waits === 3) { order.push("first ends"); unlock(root, SYNC_LOCK); } } }, async () => { order.push("second runs"); }); // prettier-ignore
    await second;
    expect(order).toEqual(["first ends", "second runs"]);
    expect(existsSync(join(root, SYNC_LOCK))).toBe(false);
  });

  // the detached sync waited for the agent's own to end and ran right after it, with nothing to
  // send, just as the agent used the reference it had received
  it("the agent's own sync already sent the edits: the detached one does not run", async () => {
    await afterTool("dossier/demo-docs/a.md", []);
    clock += 25_000;
    expect(tryLock(root, SYNC_LOCK)).toBe(true); // the agent's `remotra sync`, still waiting for the index
    let syncs = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      afterSync(root, clock, null, clock);
      unlock(root, SYNC_LOCK);
    };
    await syncBatch(root, { now: () => clock, sleep, sync: async () => { syncs++; return { exitCode: 0, attention: null }; } }); // prettier-ignore
    expect(syncs, "nothing was left to send").toBe(0);
    expect(existsSync(join(root, SYNC_LOCK))).toBe(false);
  });

  it("the summary the detached sync receives is not marked as shown: the next turn start brings it", async () => {
    await afterTool("dossier/demo-docs/a.md", []);
    clock += 25_000;
    await syncBatch(root, { now: () => clock, sleep: async (ms) => void (clock += ms), sync: async () => ({ exitCode: 0, attention: { generation: 2, items: [{ code: "reviews_due", count: 1, addresses: ["x#y"] }] } }) }); // prettier-ignore
    const marks = readMarks(root);
    expect(marks.attention?.items[0]?.code).toBe("reviews_due");
    expect(Object.keys(marks.sessions)).toEqual([]);
    const turn = await run(["hook", "turn_start", "--agent", "claude-code"], { cwd: root, env: env(), nodeVersion: process.versions.node, stdin: async () => JSON.stringify({ session_id: "s", cwd: root }), hook: { now: () => clock, scheduleSync: () => {} } }); // prettier-ignore
    expect(turn.stdout).toContain("reviews_due");
  });
});

/** A turn start of an agent, with the detached sync replaced by a spy. */
async function turnStart(agent: "codex" | "opencode", scheduled: string[], session = "s") {
  const stdin = agent === "opencode" ? { sessionID: session, directory: root } : { session_id: session, cwd: root, hook_event_name: "UserPromptSubmit" }; // prettier-ignore
  return run(["hook", "turn_start", "--agent", agent], { cwd: root, env: env(), nodeVersion: process.versions.node, stdin: async () => JSON.stringify(stdin), hook: { now: () => clock, scheduleSync: (r) => scheduled.push(r) } }); // prettier-ignore
}

// The rehearsal: in Codex and OpenCode the detached sync never ran, and nothing said so (findings 43 and 54). The turn
// hooks start the overdue sync again, and an automatic sync that failed, was interrupted or never ran is said once.
describe("the overdue automatic sync: run again by the turn hooks, and never silent", () => {
  it("an edit older than 20 s with no detached process alive: the next turn starts the sync again, once", async () => {
    await afterTool("dossier/demo-docs/a.md", []);
    clock += 25_000; // the detached process was killed: no lock, no attempt
    const scheduled: string[] = [];
    const turn = await turnStart("codex", scheduled);
    expect(scheduled).toEqual([root]);
    expect(turn.stdout).not.toContain("sync_auto_failed");
    await turnStart("codex", scheduled, "other");
    expect(scheduled).toEqual([root]);
  });

  it("the restarted sync that never ran either is said to the agent, with the reason", async () => {
    await afterTool("dossier/demo-docs/a.md", []);
    clock += 25_000;
    await turnStart("opencode", []);
    clock += 15_000;
    const turn = await turnStart("opencode", [], "s2");
    expect(turn.stdout).toContain("sync_auto_failed");
    expect(turn.stdout).toContain("not_run");
  });

  it("a detached sync that failed (no authorization) is said once, with the reason, and not started again", async () => {
    await afterTool("dossier/demo-docs/a.md", []);
    await syncBatch(root, { now: () => clock, sleep: async (ms) => void (clock += ms), sync: async () => ({ exitCode: 2, attention: null, result: "unauthorized" }) }); // prettier-ignore
    const scheduled: string[] = [];
    const turn = await turnStart("codex", scheduled);
    expect(turn.stdout).toContain("sync_auto_failed");
    expect(turn.stdout).toContain("unauthorized");
    expect(scheduled).toEqual([]);
    expect((await turnStart("codex", scheduled)).stdout).toBe("");
  });

  it("a detached sync killed in the middle is `interrupted`", async () => {
    await afterTool("dossier/demo-docs/a.md", []);
    clock += 25_000;
    writeJsonFile(root, MARKS_FILE, { ...readMarks(root), auto_sync: { started_at: new Date(clock - 1000).toISOString() } }); // prettier-ignore
    const turn = await turnStart("codex", []);
    expect(turn.stdout).toContain("interrupted");
  });

  it("scheduling never throws in the hook when the process cannot start", () => {
    expect(() => scheduleSync(root, join(root, "missing", "cli.mjs"))).not.toThrow();
  });
});

/** A foreground `find` in the project (it reads the folder, never the network). */
async function find(json = false) {
  return run(["find", "nada", ...(json ? ["--json"] : [])], { cwd: root, env: env(), nodeVersion: process.versions.node, hook: { now: () => clock } }); // prettier-ignore
}

describe("AC-13 and AC-19: the pending line of the foreground commands", () => {
  beforeEach(() => writeProfiles(root));

  it("on stderr when there is something new, once; nothing when there is nothing; `--json` byte for byte the same", async () => {
    // prettier-ignore
    spawnSync("git", ["init", "-q"], { cwd: root });
    const quiet = await find();
    expect(quiet.stderr).toBeUndefined();
    const jsonBefore = (await find(true)).stdout;
    writeJsonFile(root, MARKS_FILE, {
      ...readMarks(root),
      dirty_since: new Date(clock).toISOString(),
    });
    const first = await find();
    expect(first.stderr).toMatch(/^Before this, this is pending: facts_unsent\./);
    expect(first.stdout).not.toContain("pending");
    expect((await find()).stderr).toBeUndefined();
    const jsonAfter = await find(true);
    expect([jsonAfter.stdout, jsonAfter.stderr]).toEqual([jsonBefore, undefined]);
  });

  it("the bounded repetition: the same line again after 15 commands or 30 minutes", async () => {
    spawnSync("git", ["init", "-q"], { cwd: root });
    writeJsonFile(root, MARKS_FILE, {
      ...readMarks(root),
      dirty_since: new Date(clock).toISOString(),
    });
    let shown = 0;
    for (let n = 0; n < 16; n++) shown += (await find()).stderr ? 1 : 0;
    expect(shown).toBe(1);
    shown += (await find()).stderr ? 1 : 0;
    expect(shown).toBe(2);
    clock += 31 * 60_000;
    expect((await find()).stderr).toBeDefined();
  });

  it("suppressed where hooks are active and delivered within a day; back when the mark is old or the hooks inactive", async () => {
    // prettier-ignore
    spawnSync("git", ["init", "-q"], { cwd: root });
    const cli = installedCli();
    writeJsonFile(root, LAUNCH_FILE, { cli_path: cli });
    writeJsonFile(root, INSTALL_FILE, {
      agents: [{ agent: "claude-code", groups: ["context"], files: [] }],
    });
    writeJsonFile(root, MARKS_FILE, { ...readMarks(root), dirty_since: new Date(clock).toISOString(), delivered_at: new Date(clock - 60_000).toISOString() }); // prettier-ignore
    expect((await find()).stderr).toBeUndefined();
    // the hooks inactive here with the mark still recent (`remotra hooks remove` leaves it): the line is back
    // (review finding HKS-03, M6)
    rmSync(join(root, LAUNCH_FILE));
    expect((await find()).stderr, "AC-19: with the hooks inactive, the line comes back").toContain("facts_unsent"); // prettier-ignore
    writeJsonFile(root, LAUNCH_FILE, { cli_path: cli });
    writeJsonFile(root, MARKS_FILE, { ...readMarks(root), cli_line: { last_shown_digest: null, last_shown_at: null } }); // prettier-ignore
    expect((await find()).stderr).toBeUndefined();
    clock += 25 * 60 * 60_000;
    expect((await find()).stderr).toContain("facts_unsent");
  });

  it("the new machine and the folder without Git: hooks_inactive and no_git_repository reach the agent without hooks; short", async () => {
    // prettier-ignore
    mkdirSync(join(root, ".claude"));
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "node -e x remotra-hook session_start --agent claude-code" }] }] } })); // prettier-ignore
    const first = await find();
    expect(first.stderr).toContain("hooks_inactive");
    expect(first.stderr).toContain("no_git_repository");
    expect(first.stderr!.split("\n").filter(Boolean).length).toBeLessThanOrEqual(MAX_LINES);
    expect(Buffer.byteLength(first.stderr!)).toBeLessThanOrEqual(MAX_BYTES);
    expect(existsSync(join(root, ".git"))).toBe(false);
  });

  // the line carries the sentence to the agent, not only the code
  it("AC-20: hooks_inactive carries the sentence to the agent, in the project's language, inside the short line", async () => {
    const sentences = {
      "pt-BR": "Os hooks do Remotra não estão ativos nesta máquina: mostre à pessoa `remotra hooks plan --agent <id>` e pergunte se ela quer instalar.",
      en: "Remotra hooks are not active on this machine: show the person `remotra hooks plan --agent <id>` and ask whether they want to install them.",
      "es-419": "Los hooks de Remotra no están activos en esta máquina: muéstrale a la persona `remotra hooks plan --agent <id>` y pregúntale si quiere instalarlos.",
    }; // prettier-ignore
    mkdirSync(join(root, ".claude"));
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "node -e x remotra-hook session_start --agent claude-code" }] }] } })); // prettier-ignore
    for (const [lang, sentence] of Object.entries(sentences)) {
      writeJsonFile(root, MARKS_FILE, { ...readMarks(root), cli_line: { last_shown_digest: null, last_shown_at: null } }); // prettier-ignore
      const out = await run(["find", "nada"], { cwd: root, env: { ...env(), LANG: `${lang.replace("-", "_")}.UTF-8` }, nodeVersion: process.versions.node, hook: { now: () => clock } }); // prettier-ignore
      expect(out.stderr, `AC-20: ${lang} line carries the hooks_inactive sentence`).toContain(
        sentence,
      );
      expect(out.stderr!.split("\n").filter(Boolean).length).toBeLessThanOrEqual(MAX_LINES);
      expect(Buffer.byteLength(out.stderr!), "AC-19: at most 600 bytes").toBeLessThanOrEqual(
        MAX_BYTES,
      );
    }
  });
});

// the independent review (review finding HKS-05, item 1): an address of many multi-byte characters
describe("AC-19: the summary's size with long non-ASCII addresses", () => {
  it("never past 600 bytes, never a broken character, and the status line kept", () => {
    for (let pad = 0; pad < 3; pad++) {
      const address = `${"a".repeat(pad)}${"ção".repeat(120)}#seção`;
      const text = render([{ code: "reviews_due", count: 3, addresses: [address, address, address] }]); // prettier-ignore
      expect(Buffer.byteLength(text), "AC-19: at most 600 bytes").toBeLessThanOrEqual(MAX_BYTES);
      expect(text).not.toContain("\uFFFD");
      expect(text, "AC-19: the status line kept").toContain("Ask the Remotra MCP for `status`");
    }
  });
});

// the independent review (review finding HKS-05, item 3; behaviour 13): a CLI below the server's minimum counts as inactive
describe("behaviour 13: the CLI below the minimum version makes the hooks inactive here", () => {
  it("the refusal marks this version; a sync that passes clears it; another failure leaves it", () => {
    const cli = installedCli();
    writeJsonFile(root, LAUNCH_FILE, { cli_path: cli });
    writeJsonFile(root, INSTALL_FILE, { agents: [{ agent: "claude-code", groups: ["context"], files: [] }] }); // prettier-ignore
    expect(hooksActiveHere(root)).toBe(true);
    noteCliVersion(root, { exitCode: 3, data: { server_code: "cli_version_unsupported", minimum_version: "9.0.0" } }, clock); // prettier-ignore
    expect(hooksActiveHere(root), "behaviour 13: a CLI below the minimum is inactive").toBe(false);
    noteCliVersion(root, { exitCode: 4, data: { server_code: "offline" } }, clock);
    expect(hooksActiveHere(root)).toBe(false);
    noteCliVersion(root, { exitCode: 0 }, clock);
    expect(hooksActiveHere(root)).toBe(true);
  });
});
