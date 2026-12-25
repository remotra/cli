// The notes on disk: two notes written at the same time both stay; a note that cannot be read is said, never left out; a
// folder outside the project is refused before anything is created there; the options the command does not know and the
// control characters; the dates and stages written the wrong way.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; // prettier-ignore
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/cli.ts";
import { prepareFacts } from "../src/graph/outline.ts";
import { noteCommand } from "../src/note.ts";

let work: string;
let root: string;
const NOW = Date.parse("2026-12-22T10:00:00Z");

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "remotra-note-files-"));
  root = join(work, "projeto é");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "a3000000-0000-4000-8000-0000000000a3", stage: "design" })); // prettier-ignore
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const note = (args: string[], lang = "en_US.UTF-8") =>
  run(["note", ...args], { cwd: root, env: { PATH: process.env["PATH"] ?? "", LANG: lang }, nodeVersion: process.versions.node, hook: { now: () => NOW } }); // prettier-ignore
const folder = () => join(root, "dossier", "notes");
const file = (id: string) => join(folder(), `${id}.md`);
const add = (text: string, ...more: string[]) => note([text, "--when", "design", "--title", "T", ...more]); // prettier-ignore
const listed = async (...args: string[]) =>
  JSON.parse((await note(["list", ...args, "--json"])).stdout) as { open_total: number; items: { id: string; state: string; when: string; title: string }[]; unreadable: string[] }; // prettier-ignore

/** A folder that has no hard links. */
const refused = () => {
  throw Object.assign(new Error("no links here"), { code: "EPERM" });
};
/** Changes the text of a note, as an editor or Git would. */
const change = (id: string, edit: (text: string) => string) =>
  writeFileSync(file(id), edit(readFileSync(file(id), "utf8")));
/** Points the dossier of the project somewhere. */
const dossier = (value: string) => {
  mkdirSync(join(root, "graph"), { recursive: true });
  writeFileSync(join(root, "graph", "project.json"), JSON.stringify({ roots: { dossier: value } })); // prettier-ignore
};

/** A project with the two roots of the anatomy. */
const dossierWithCode = () => {
  mkdirSync(join(root, "graph"), { recursive: true });
  writeFileSync(join(root, "graph", "project.json"), JSON.stringify({ schema_version: 2, project_id: "a3000000-0000-4000-8000-0000000000a3", roots: { dossier: "dossier", codebase: "codebase" } })); // prettier-ignore
};

/** The claim of another process: a folder beside the note, with one file named after it. */
const claimedBy = (id: string, holder: string) => {
  mkdirSync(`${file(id)}.claim`);
  writeFileSync(join(`${file(id)}.claim`, holder), "");
};
/**
 * Runs `done` with the clock of the test: time only passes in the pauses of the command, and `other` acts in each one, as
 * another command would. The speed of the machine changes nothing.
 */
const closingAgainst = (id: string, other: (now: number) => void) => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const pauses = vi.spyOn(Atomics, "wait").mockImplementation((...args: unknown[]) => {
    now += args[3] as number;
    other(now);
    return "timed-out";
  });
  try {
    return { out: noteCommand(["note", "done", id], { cwd: root, now: NOW }), waited: now };
  } finally {
    clock.mockRestore();
    pauses.mockRestore();
  }
};
/** Another command holds the claim and hands it over: the next holder is there before the last one leaves. */
const handOver = (id: string, n: number) => {
  writeFileSync(join(`${file(id)}.claim`, `${process.pid}-${n.toString(16).padStart(12, "0")}`), ""); // prettier-ignore
  rmSync(join(`${file(id)}.claim`, `${process.pid}-${(n - 1).toString(16).padStart(12, "0")}`));
};
/**
 * Runs `command` while other programs remove what `gone` picks: each path disappears once, after its folder was listed and
 * right before the command makes the `call` on it. With `back`, it is there again when the command has paused, as when an
 * editor saves by replacing the file. No real time passes, and the speed of the machine changes nothing.
 */
const whileGoing = async <T>(
  gone: RegExp,
  command: () => T | Promise<T>,
  { call = "lstatSync" as "lstatSync" | "readFileSync", back = false } = {},
) => {
  // prettier-ignore
  const original = fs[call] as (...args: unknown[]) => unknown;
  const read = fs.readFileSync;
  const went = new Map<string, Buffer>();
  const spy = vi.spyOn(fs, call).mockImplementation(((path: unknown, ...rest: unknown[]) => {
    const name = String(path);
    if (gone.test(name) && !went.has(name) && existsSync(name)) {
      went.set(name, read(name));
      rmSync(name);
    }
    return original(path, ...rest);
  }) as never);
  const pauses = vi.spyOn(Atomics, "wait").mockImplementation(() => {
    if (back) for (const [path, bytes] of went) if (!existsSync(path)) writeFileSync(path, bytes);
    return "timed-out";
  });
  syncBuiltinESMExports();
  try {
    const out = await command();
    return { out, went: [...went.keys()].map((path) => path.slice(root.length + 1).replaceAll("\\", "/")), pauses: pauses.mock.calls.length }; // prettier-ignore
  } finally {
    spy.mockRestore();
    pauses.mockRestore();
    syncBuiltinESMExports();
  }
};
/** Renames a folder in the middle of the reading: its files were listed, and one of them is about to be looked at. */
const whileRenaming = (from: string, to: readonly string[]) => {
  const names = [from, ...to];
  const look = fs.lstatSync;
  let at = 0;
  const spy = vi.spyOn(fs, "lstatSync").mockImplementation(((path: unknown, ...rest: []) => {
    if (at < to.length && String(path).startsWith(join(root, `${names[at]!}/`))) {
      renameSync(join(root, names[at]!), join(root, names[at + 1]!));
      at += 1;
    }
    return look(String(path), ...rest);
  }) as typeof fs.lstatSync);
  const pauses = vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
  syncBuiltinESMExports();
  try {
    return prepareFacts(root);
  } finally {
    spy.mockRestore();
    pauses.mockRestore();
    syncBuiltinESMExports();
  }
};
/** Five documents of a folder. */
const documents = (inside: string) => Array.from({ length: 5 }, (_, i) => `${inside}/d${i}.md`);
/** Fourteen files of a folder of the documents: more than the tries. */
const fourteen = (inside: string) => Array.from({ length: 14 }, (_, i) => `dossier/app-docs/${inside}/f${String(i).padStart(2, "0")}.md`); // prettier-ignore
/** Writes a file of the project, with the folders it needs. */
const put = (path: string, content: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
};
/** An open note, as the command writes it, with the id a person may give. */
const noteText = (id: string, when = "design") => `---\ngraph:\n  schema_version: 1\n  id: ${id}\n  kind: note\n  note: {state: open, when: ${when}, origin: "x"}\n---\n# T ${id}\n\nx\n`; // prettier-ignore
const misplaced = (path: string) => `${path} is not a note, but it is in the notes folder or has the name of one: its sections do not go to Remotra and cannot be cited. Move the file to another folder, with another name if that is the case, and run remotra sync again.\n`; // prettier-ignore
const refusedLine = (path: string, code: string) => `The system refused ${path} (${code}). No note changed. Check that the folder exists and that you can read and write in it, and run the command again.\n`; // prettier-ignore

/** One `remotra note` call in its own process: it waits for the start instant, so the processes run together. */
const WRITER = `
  const { noteCommand } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "note.ts")).href)});
  const [cwd, startAt, ...args] = process.argv.slice(1);
  while (Date.now() < Number(startAt));
  const out = noteCommand(["note", ...args], { cwd, now: ${NOW} });
  process.stdout.write(JSON.stringify({ exitCode: out.exitCode, result: out.result, data: out.data }));
`;

/** Runs the commands in separate processes, released at the same instant. */
const together = (commands: string[][]) => {
  const startAt = String(Date.now() + 1_500);
  return Promise.all(
    commands.map(
      (args) =>
        new Promise<{ exitCode: number; result: string; data: { id: string; state: string } }>(
          (resolve, reject) => {
            const child = spawn(process.execPath, ["--input-type=module", "--eval", WRITER, "--", root, startAt, ...args]); // prettier-ignore
            let out = "";
            let err = "";
            child.stdout.on("data", (d) => (out += d));
            child.stderr.on("data", (d) => (err += d));
            child.on("close", () => (out ? resolve(JSON.parse(out)) : reject(new Error(err))));
          },
        ),
    ),
  );
};

describe("two notes written at the same time", () => {
  it("another note that takes the id between the choice and the write is not replaced: the next id is used", () => {
    let taken = 0;
    const out = noteCommand(["note", "a minha", "--when", "design", "--title", "Mine"], {
      cwd: root,
      now: NOW,
      // the other process, exactly between the check and the write
      beforeCreate: (path) => {
        if (taken++ < 2) writeFileSync(path, `a do outro processo ${taken}`);
      },
    });
    expect(out).toMatchObject({ exitCode: 0, data: { id: "note-20261222-3" } });
    expect(readFileSync(file("note-20261222-1"), "utf8"), "AC-03: the other note is kept").toBe("a do outro processo 1"); // prettier-ignore
    expect(readFileSync(file("note-20261222-2"), "utf8")).toBe("a do outro processo 2");
    expect(readFileSync(file("note-20261222-3"), "utf8")).toContain("id: note-20261222-3");
    expect(readFileSync(file("note-20261222-3"), "utf8")).toContain("a minha");
  });

  it("eight processes at the same instant: eight ids, eight texts", async () => {
    const texts = Array.from({ length: 8 }, (_, i) => `texto número ${i}`);
    const outs = await together(texts.map((t) => [t, "--when", "design", "--title", "T"]));
    expect(outs.map((o) => o.exitCode)).toEqual(texts.map(() => 0));
    expect(new Set(outs.map((o) => o.data.id)).size, "AC-03: one id for each").toBe(8);
    for (const [i, o] of outs.entries())
      expect(readFileSync(file(o.data.id), "utf8"), "AC-03: each text in its own file").toContain(texts[i]!); // prettier-ignore
    expect(readdirSync(folder()).toSorted(), "nothing else is left in the folder").toHaveLength(8);
  });

  it("a folder without hard links (a memory stick, some network folders) writes the same, without replacing", () => {
    let first = true;
    const out = noteCommand(["note", "sem link", "--when", "design", "--title", "T"], {
      cwd: root,
      now: NOW,
      link: refused,
      beforeCreate: (path) => {
        if (first) writeFileSync(path, "a do outro");
        first = false;
      },
    });
    expect(out).toMatchObject({ exitCode: 0, data: { id: "note-20261222-2" } });
    expect(readFileSync(file("note-20261222-1"), "utf8")).toBe("a do outro");
    expect(readFileSync(file("note-20261222-2"), "utf8")).toContain("sem link");
    expect(readdirSync(folder())).toHaveLength(2);
  });

  it("a crash before the note is in place leaves no note file, and the next note is written and listed", async () => {
    expect(() =>
      noteCommand(["note", "a que caiu", "--when", "design", "--title", "T"], {
        cwd: root,
        now: NOW,
        beforeCreate: () => {
          throw new Error("the machine went down");
        },
      }),
    ).toThrow("the machine went down");
    expect(readdirSync(folder()).filter((n) => n.endsWith(".md"))).toEqual([]);
    expect((await add("a seguinte")).exitCode).toBe(0);
    expect((await listed()).items.map((i) => i.id)).toEqual(["note-20261222-1"]);
  });

  it("a half note left by a crash is said, keeps its id, and hides no other", async () => {
    mkdirSync(folder(), { recursive: true });
    writeFileSync(file("note-20261222-1"), "---\ngraph:\n  schema_ver");
    expect((await add("a seguinte")).stdout).toContain("note-20261222-2");
    const out = await listed();
    expect(out.items.map((i) => i.id)).toEqual(["note-20261222-2"]);
    expect(out.unreadable).toEqual(["dossier/notes/note-20261222-1.md"]);
  });

  it("done and drop of the same note at the same instant: one closes it, and the other is told what is there", async () => {
    for (let round = 0; round < 3; round++) {
      const id = JSON.parse((await add(`rodada ${round}`, "--json")).stdout).id as string;
      const outs = await together([["done", id], ["drop", id, "--reason", "não precisa"], ["done", id], ["drop", id, "--reason", "outra"]]); // prettier-ignore
      expect(
        outs.filter((o) => o.exitCode !== 0),
        "no command is refused",
      ).toEqual([]);
      expect(outs.map((o) => o.result).toSorted(), "one close wins").toEqual(["closed", "unchanged", "unchanged", "unchanged"]); // prettier-ignore
      const winner = outs.find((o) => o.result === "closed")!;
      expect(readFileSync(file(id), "utf8")).toContain(`state: ${winner.data.state}`);
      for (const o of outs) expect(o.data.state).toBe(winner.data.state);
    }
    expect(readdirSync(folder()).filter((n) => !n.endsWith(".md"))).toEqual([]);
  });

  // the one that comes late finds the note closed and reads the project, while the winner takes its claim away
  it.each([["done"], ["drop", "--reason", "x"]])(
    "a late %s, with the claim of the winner going away while it looks: told what is there",
    async (sub, ...more) => {
      await add("um");
      await note(["done", "note-20261222-1"]);
      const closed = readFileSync(file("note-20261222-1"), "utf8");
      claimedBy("note-20261222-1", `${process.pid}-0123456789ab`);
      const { out, went } = await whileGoing(/\.claim[\\/]/, () =>
        noteCommand(["note", sub, "note-20261222-1", ...more], { cwd: root, now: NOW, waitMs: 60 }),
      );
      expect(went, "the claim went away in the middle").toEqual([`dossier/notes/note-20261222-1.md.claim/${process.pid}-0123456789ab`]); // prettier-ignore
      expect(out, "AC-03: never a refusal of the system").toMatchObject({ exitCode: 0, result: "unchanged", data: { state: "done" } }); // prettier-ignore
      expect(readFileSync(file("note-20261222-1"), "utf8")).toBe(closed);
      expect(readdirSync(folder())).toEqual(["note-20261222-1.md"]);
    },
  );

  it.each(["lstatSync", "readFileSync"] as const)(
    "a temporary file that goes away while the project is read is absent: no error, nothing told (before %s)",
    async (call) => {
      dossierWithCode();
      await add("um");
      put("dossier/app-docs/stays.md", "# Fica\n");
      const going = ["dossier/app-docs/draft.md", "dossier/app-docs/draft.txt"];
      for (const path of going) put(path, "x");
      const facts = await whileGoing(/draft\.(?:md|txt)$/, () => prepareFacts(root), { call });
      expect(facts.went).toEqual(going);
      expect([...facts.out.outlines.keys()]).toEqual(["dossier/app-docs/stays.md", "dossier/notes/note-20261222-1.md"]); // prettier-ignore
      expect(facts.out.read_failed, "absent, not unread").toEqual([]);
      for (const path of going) put(path, "x");
      const list = await whileGoing(/draft\.(?:md|txt)$/, () => listed(), { call });
      expect(list.out).toMatchObject({ open_total: 1, unreadable: [] });
    },
  );

  // a document taken for absent goes to the server as removed
  it.each(["lstatSync", "readFileSync"] as const)(
    "a document whose name is empty for an instant, while an editor replaces the file, is read (before %s)",
    async (call) => {
      dossierWithCode();
      put("dossier/app-docs/spec.md", "# Spec\n");
      const whole = prepareFacts(root).outlines.get("dossier/app-docs/spec.md");
      const facts = await whileGoing(/spec\.md$/, () => prepareFacts(root), { call, back: true });
      expect(facts.went, "the name was empty in the middle").toEqual(["dossier/app-docs/spec.md"]);
      expect(facts.out.outlines.get("dossier/app-docs/spec.md"), "never told as removed").toEqual(whole); // prettier-ignore
      expect(facts.out.read_failed).toEqual([]);
    },
  );

  it("a folder of documents that gets another name in the middle is read by the new one, and none of them is told as removed alone", () => {
    dossierWithCode();
    for (const path of documents("dossier/app-docs/old")) put(path, "# D\n");
    const facts = whileRenaming("dossier/app-docs/old", ["dossier/app-docs/new"]);
    expect([...facts.outlines.keys()]).toEqual(documents("dossier/app-docs/new"));
    expect(facts.read_failed).toEqual([]);
  });

  it("a folder that never stops moving, and the dossier itself, are told as not read: nothing of them counts as removed", () => {
    dossierWithCode();
    put("dossier/app-docs/z.md", "# Z\n");
    for (const path of documents("dossier/app-docs/a")) put(path, "# D\n");
    const moving = whileRenaming("dossier/app-docs/a", ["dossier/app-docs/b", "dossier/app-docs/c", "dossier/app-docs/d"]); // prettier-ignore
    expect(moving.read_failed, "each file it had listed").toEqual(documents("dossier/app-docs/c"));
    expect([...moving.outlines.keys()]).toEqual(["dossier/app-docs/z.md"]);
    const gone = whileRenaming("dossier", ["elsewhere"]);
    expect(gone.read_failed, "a root that left while it was read").toEqual(["dossier"]);
  });

  it("many files that go away at once: the pauses have an end, the rest is told as not read, and never the name of a secret", async () => {
    dossierWithCode();
    const many = Array.from({ length: 14 }, (_, i) => `dossier/app-docs/f${String(i).padStart(2, "0")}.md`); // prettier-ignore
    for (const path of [...many, "dossier/app-docs/id_rsa.md"]) put(path, "x");
    const facts = await whileGoing(/(?:f\d\d|id_rsa)\.md$/, () => prepareFacts(root));
    expect(facts.pauses, "the pauses have an end").toBe(2);
    expect(facts.out.read_failed, "the name of a secret never leaves").toEqual(many.slice(2));
  });

  it("a file that the profile leaves out never has its name told, however many go away at once", async () => {
    dossierWithCode();
    put("graph/profiles/docs.json", JSON.stringify({ profile_format: 1, stage: "docs", source: { methodology: "docs", version: "1.0.0" }, profile_version: "1", applies_to: ["*-docs/**"], exclude: ["*-docs/_work/**"] })); // prettier-ignore
    for (const path of fourteen("_work")) put(path, "x");
    const alone = await whileGoing(/f\d\d\.md$/, () => prepareFacts(root));
    expect(alone.went, "they did go away").toHaveLength(14);
    expect(JSON.stringify([alone.out.read_failed, alone.out.warnings]), "not even its name").not.toContain("_work"); // prettier-ignore
    for (const path of fourteen("a")) put(path, "x");
    const both = await whileGoing(/a[\\/]f\d\d\.md$/, () => prepareFacts(root));
    expect(both.went, "they did go away too").toHaveLength(14);
    expect(both.out.read_failed, "what the profile reads still is told").toEqual(fourteen("a").slice(2)); // prettier-ignore
  });

  it("the claim of a process that died does not hold the note", async () => {
    await add("um");
    claimedBy("note-20261222-1", "999999999-0123456789ab");
    const { out, waited } = closingAgainst("note-20261222-1", () => {});
    expect(out.exitCode).toBe(0);
    expect(waited, "at once").toBe(0);
    expect(readdirSync(folder())).toEqual(["note-20261222-1.md"]);
  });

  // a claim that a crash left, one from another machine or one whose number is another program's today used to hold the note
  // forever
  it.each<[string, (id: string) => void]>([
    ["an empty folder", (id) => mkdirSync(`${file(id)}.claim`)],
    ["an empty file", (id) => writeFileSync(`${file(id)}.claim`, "")],
    ["a file with a number", (id) => writeFileSync(`${file(id)}.claim`, String(process.pid))],
    ["the number of a program that runs", (id) => claimedBy(id, `${process.pid}-0123456789ab`)],
    ["a name nobody writes", (id) => claimedBy(id, "outra-maquina")],
    ["two holders", (id) => (claimedBy(id, "1-0123456789ab"), writeFileSync(join(`${file(id)}.claim`, "x"), ""))], // prettier-ignore
  ])("a claim that nobody moves never holds the note: %s", async (_name, leave) => {
    await add("um");
    for (const [id, args] of [["note-20261222-1", ["done"]], ["note-20261222-2", ["drop"]]] as const) {
      if (id.endsWith("2")) await add("dois");
      leave(id);
      const out = noteCommand(["note", ...args, id, ...(args[0] === "drop" ? ["--reason", "x"] : [])], { cwd: root, now: NOW, waitMs: 60 }); // prettier-ignore
      expect(out, "AC-03: closed, whatever the claim").toMatchObject({ exitCode: 0, result: "closed" }); // prettier-ignore
    }
    expect(readdirSync(folder())).toEqual(["note-20261222-1.md", "note-20261222-2.md"]);
  }); // prettier-ignore

  it("a claim that keeps changing hands is waited for and then said, and nothing changes", async () => {
    await add("um");
    const id = "note-20261222-1";
    const before = readFileSync(file(id), "utf8");
    claimedBy(id, `${process.pid}-000000000000`);
    let holders = 0;
    // each holder keeps it until just before the five seconds: slow, and never still for the whole wait
    const { out, waited } = closingAgainst(id, (now) => {
      if (now >= 4_980 * (holders + 1)) handOver(id, (holders += 1));
    });
    expect(out, "never taken while it moves").toMatchObject({ exitCode: 3, result: "note_busy" });
    expect(waited, "and never waited for without an end").toBe(16_000);
    expect(holders).toBe(3);
    expect(readFileSync(file(id), "utf8")).toBe(before);
    expect(readdirSync(`${file(id)}.claim`), "the claim is still the other command's").toEqual([`${process.pid}-000000000003`]); // prettier-ignore
    expect(readdirSync(folder())).toEqual([`${id}.md`, `${id}.md.claim`]);
  });

  it("the wait counts from the last time the claim moved, and then it is taken", async () => {
    await add("um");
    const id = "note-20261222-1";
    claimedBy(id, `${process.pid}-000000000000`);
    let moved = 0;
    const { out, waited } = closingAgainst(id, (now) => {
      if (!moved && now >= 4_980) handOver(id, (moved = 1));
    });
    expect(out).toMatchObject({ exitCode: 0, result: "closed" });
    expect(waited).toBe(4_980 + 5_000);
    expect(readdirSync(folder())).toEqual([`${id}.md`]);
  });

  it("of two closes only one is ever valid, even when the first one stops in the middle and another takes its place", async () => {
    await add("um");
    let second: unknown;
    const first = noteCommand(["note", "done", "note-20261222-1"], {
      cwd: root,
      now: NOW,
      // the first one has read the note as open and stops here, for longer than anybody waits
      beforeReplace: () => {
        second ??= noteCommand(["note", "drop", "note-20261222-1", "--reason", "x"], { cwd: root, now: NOW, waitMs: 30 }); // prettier-ignore
      },
    });
    expect(second).toMatchObject({ result: "closed", data: { state: "dropped" } });
    expect(first, "AC-03: one close wins").toMatchObject({ result: "unchanged", data: { state: "dropped" } }); // prettier-ignore
    expect(readFileSync(file("note-20261222-1"), "utf8")).toContain("state: dropped");
    expect(readdirSync(folder())).toEqual(["note-20261222-1.md"]);
  });

  it("six closes at the same instant over a dead claim, round after round: one wins each time", async () => {
    for (let round = 0; round < 4; round++) {
      const id = JSON.parse((await add(`rodada ${round}`, "--json")).stdout).id as string;
      claimedBy(id, "999999999-0123456789ab");
      const outs = await together(Array.from({ length: 6 }, (_, i) => (i % 2 ? ["done", id] : ["drop", id, "--reason", `r${i}`]))); // prettier-ignore
      expect(
        outs.filter((o) => o.result === "closed"),
        "AC-03: one close wins",
      ).toHaveLength(1);
      expect(
        outs.filter((o) => o.exitCode !== 0),
        "no command is refused",
      ).toEqual([]);
    }
    expect(readdirSync(folder()).filter((n) => !n.endsWith(".md"))).toEqual([]);
  });
});

describe("a note that cannot be read is said", () => {
  const HARMLESS: Record<string, (t: string) => string> = {
    "with Windows line endings": (t) => t.replaceAll("\n", "\r\n"),
    "with the note over several lines": (t) => t.replace(/ {2}note: \{state: open, when: design, (.*)\}/, "  note:\n    state: open\n    when: design\n    $1"), // prettier-ignore
    "with a comment at the end of the line": (t) => t.replace(/^( {2}note: .*)$/m, "$1  # guardada na reunião"), // prettier-ignore
    "with a state the command does not know": (t) => t.replace("state: open", "state: Open"),
    "without a state": (t) => t.replace("state: open, ", ""),
  };
  it.each(Object.entries(HARMLESS))(
    "%s: it is listed as open, and the facts say the same",
    async (_name, edit) => {
      await add("um");
      change("note-20261222-1", edit);
      const out = await listed("--open");
      expect(out, "the list shows it").toMatchObject({ open_total: 1, items: [{ id: "note-20261222-1", state: "open", when: "design", title: "T" }], unreadable: [] }); // prettier-ignore
      expect(prepareFacts(root).outlines.get("dossier/notes/note-20261222-1.md")?.note).toEqual({ state: "open", when: "design" }); // prettier-ignore
    },
  );

  it("a date without quotes is the same date in the list and in the facts", async () => {
    await note(["um", "--when", "2026-12-20", "--title", "T"]);
    change("note-20261222-1", (t) => t.replace('"2026-12-20"', "2026-12-20"));
    expect((await listed("--due")).items.map((i) => i.when)).toEqual(["2026-12-20"]);
    expect(prepareFacts(root).outlines.get("dossier/notes/note-20261222-1.md")?.note).toEqual({ state: "open", when: "2026-12-20" }); // prettier-ignore
  });

  it.each([
    ["cut in the middle", (t: string) => t.slice(0, 60)],
    ["with a header that is not YAML", (t: string) => t.replace("note: {", "note: {{")],
    ["without its header", () => "me lembra disso\n"],
    ["empty", () => ""],
    ["with another kind", (t: string) => t.replace("kind: note", "kind: document")],
  ])("%s: the list says so, in every filter, and never that there is none", async (_name, edit) => {
    await add("um");
    change("note-20261222-1", edit);
    const LINE = "dossier/notes/note-20261222-1.md could not be read as a note, and it may be an open one: its header is missing or broken, or the file or folder does not open. Fix it and tell the person.\n"; // prettier-ignore
    for (const args of [
      ["list"],
      ["list", "--open"],
      ["list", "--due"],
      ["list", "--when", "dev"],
    ]) {
      const out = await note(args);
      expect(out.stdout, "the unreadable note is said").toBe(LINE);
      expect(out.exitCode).toBe(0);
    }
    expect((await listed()).unreadable).toEqual(["dossier/notes/note-20261222-1.md"]);
  });

  it("the readable ones come first, and the line is in the three languages", async () => {
    await add("um");
    await add("dois");
    change("note-20261222-2", () => "");
    const pt = (await note(["list"], "pt_BR.UTF-8")).stdout.split("\n");
    expect(pt[0]).toContain("note-20261222-1 · open");
    expect(pt[1]).toBe("dossier/notes/note-20261222-2.md não pôde ser lido como pendência, e pode ser uma em aberto: o cabeçalho falta ou está quebrado, ou o arquivo ou a pasta não abre. Conserte-o e avise a pessoa."); // prettier-ignore
    expect((await note(["list"], "es_MX.UTF-8")).stdout).toContain("dossier/notes/note-20261222-2.md no se pudo leer como pendiente, y puede ser uno abierto: el encabezado falta o está roto, o el archivo o la carpeta no se abre. Arréglalo y avísale a la persona."); // prettier-ignore
  });

  it("a symbolic link and a folder with the name of a note are said, never followed", async () => {
    await add("um");
    writeFileSync(join(work, "fora.md"), readFileSync(file("note-20261222-1")));
    symlinkSync(join(work, "fora.md"), file("note-20261222-7"));
    mkdirSync(file("note-20261222-8"));
    const out = await listed();
    expect(out.items.map((i) => i.id)).toEqual(["note-20261222-1"]);
    expect(out.unreadable).toEqual(["dossier/notes/note-20261222-7.md", "dossier/notes/note-20261222-8.md"]); // prettier-ignore
  });

  it("done closes a note with Windows line endings or a comment, and changes only that line", async () => {
    await add("um");
    await add("dois");
    change("note-20261222-1", HARMLESS["with Windows line endings"]!);
    change("note-20261222-2", (t) => t.replace(/^( {2}note: .*)$/m, "$1  # guardada em {2026}"));
    for (const id of ["note-20261222-1", "note-20261222-2"]) {
      const before = readFileSync(file(id), "utf8").split("\n");
      expect((await note(["done", id])).stdout).toBe(`Note ${id} closed: done.\n`);
      const after = readFileSync(file(id), "utf8").split("\n");
      expect(after.filter((line, i) => line !== before[i])).toHaveLength(1);
    }
    expect(readFileSync(file("note-20261222-1"), "utf8")).toMatch(/note: \{state: done, .*\}\r\n/);
    expect(readFileSync(file("note-20261222-2"), "utf8")).toMatch(/closed_at: "2026-12-22"\} {2}# guardada em \{2026\}\n/); // prettier-ignore
  });

  it("what the command writes it reads back, whatever the characters of the origin and of the reason", async () => {
    const odd = 'a b c\u0085d\u007fe\u009bf﻿g\u001b[2Jh "i" \\ # {j}, k: l';
    await add("um", "--origin", odd);
    expect(await listed()).toMatchObject({ open_total: 1, unreadable: [] });
    // the source engine's YAML reader refuses these raw, so the header has them escaped
    const header = readFileSync(file("note-20261222-1"), "utf8").split("\n---\n")[0]!;
    // oxlint-disable-next-line no-control-regex -- the control character is what must not be there
    expect(header, "escaped in the header").not.toMatch(/[\u0000-\u0009\u007f-\u009f\u2028\u2029\ufeff]/); // prettier-ignore
    expect((await note(["drop", "note-20261222-1", "--reason", odd])).exitCode).toBe(0);
    expect(await listed()).toMatchObject({ items: [{ state: "dropped" }], unreadable: [] });
  });
});

describe("nothing is created outside the project", () => {
  it.each([
    "../outside-doss",
    "docs/../../outside-doss",
    "..",
    "./../outside-doss",
    "..\\outside-doss",
  ])(
    "a dossier at %s is refused before anything is created, by the write and by the list",
    async (value) => {
      dossier(value);
      const before = readdirSync(work);
      const inside = readdirSync(root);
      const out = await add("um", "--json");
      expect(out.exitCode).toBe(2);
      expect(JSON.parse(out.stdout)).toMatchObject({ result: "note_outside_project" });
      expect(readdirSync(work), "AC-03: nothing outside the project").toEqual(before);
      expect(readdirSync(root), "and nothing inside").toEqual(inside);
      expect((await note(["list"])).exitCode).toBe(2);
    },
  );

  it.each([
    [".", "notes"],
    ["docs/../base", "base/notes"],
    ["/base/", "base/notes"],
  ])("a dossier at %s, inside the project, is still accepted", async (value, where) => {
    dossier(value);
    expect((await add("um")).exitCode).toBe(0);
    expect(readdirSync(join(root, where))).toEqual(["note-20261222-1.md"]);
  });

  it("a link above the notes folder that leads outside is refused before the folder is created", async () => {
    mkdirSync(join(work, "fora"));
    symlinkSync(join(work, "fora"), join(root, "base"));
    dossier("base/doss");
    expect((await add("um")).exitCode).toBe(2);
    expect(readdirSync(join(work, "fora"))).toEqual([]);
  });
});

describe("the small ones", () => {
  it.each([
    [["um", "--when", "design", "--title", "T", "--tags=foo"], "--tags=foo"],
    [["um", "--when", "design", "--title", "T", "--owner", "ana"], "--owner"],
    [["um", "--when=design", "--title", "T"], "--when=design"],
    [["um", "--when", "design", "--title", "T", "--due"], "--due"],
    [["done", "note-20261222-1", "--reason", "x"], "--reason"],
    [["drop", "note-20261222-1", "--reason", "x", "--by", "SLC-09"], "--by"],
    [["list", "--opne"], "--opne"],
    [["list", "--title", "x"], "--title"],
  ])(
    "an option the command does not take is refused, and nothing changes: %j",
    async (args, option) => {
      await add("um");
      const before = readFileSync(file("note-20261222-1"), "utf8");
      const out = await note(args);
      expect(out.exitCode).toBe(2);
      expect(out.stdout).toBe(`remotra note does not take ${option} here. Nothing was written or changed; run remotra note --help to see the options.\n`); // prettier-ignore
      expect(readdirSync(folder())).toEqual(["note-20261222-1.md"]);
      expect(readFileSync(file("note-20261222-1"), "utf8")).toBe(before);
    },
  );

  it("a control character of a note never reaches the terminal, and --json keeps the value", async () => {
    await note(["um", "--when", "design", "--title", "A\u001b[2Jevil\u009b1m‮"]);
    const out = (await note(["list"])).stdout;
    // oxlint-disable-next-line no-control-regex -- the control character is what must not be there
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
    expect(out).toContain("A?[2Jevil?1m? ·");
    expect((await listed()).items[0]!.title).toBe("A\u001b[2Jevil\u009b1m‮");
    expect((await note(["x", "--when", "\u001b[2J", "--title", "T"])).stdout).toContain("«?[2J»");
  });

  it.each(["A\rB", "A B", "A\u0085B"])(
    "a title on more than one line is refused: %j",
    async (title) => {
      expect((await note(["um", "--when", "design", "--title", title])).stdout).toContain("needs --title"); // prettier-ignore
      expect(existsSync(folder())).toBe(false);
    },
  );
});

// refused at the write, where it used to become a milestone or an address that never comes due
describe("a badly written date or stage is refused", () => {
  it.each([
    "2026-1-5",
    "20261230",
    "05-01-2027",
    "2027",
    "2026-12",
    "2026-13-01",
    "12",
    "Design",
    "DOCS",
    "Dev",
  ])("--when %s: the line with the right forms, and nothing written", async (when) => {
    const out = await note(["um", "--when", when, "--title", "T"]);
    expect(out.exitCode, "refused").toBe(1);
    expect(out.stdout).toContain(`The --when «${when}» is not one of the four forms: a date (2026-12-30), a stage (docs, design or dev)`); // prettier-ignore
    expect(existsSync(folder()), "nothing written").toBe(false);
  });

  it.each([
    "2026-12-30",
    "docs",
    "design",
    "dev",
    "SLC-09",
    "DESIGN-1",
    "Designer",
    "brief#features",
    "q1-2027",
    "before-launch",
    "v2",
  ])("--when %s is still accepted", async (when) => {
    expect((await note(["um", "--when", when, "--title", "T"])).exitCode).toBe(0);
  });

  it("a note already saved with such a value stays as it was: open, listed, sent as the source engine reads it, never due, and it closes", async () => {
    for (const when of ["2026-1-5", "Design"]) await add(when);
    writeFileSync(file("note-20261222-1"), readFileSync(file("note-20261222-1"), "utf8").replace("when: design", "when: 2026-1-5")); // prettier-ignore
    writeFileSync(file("note-20261222-2"), readFileSync(file("note-20261222-2"), "utf8").replace("when: design", "when: Design")); // prettier-ignore
    expect((await listed("--open")).items.map((i) => [i.when, (i as { due?: boolean }).due])).toEqual([["2026-1-5", false], ["Design", false]]); // prettier-ignore
    const outlines = prepareFacts(root).outlines;
    expect([1, 2].map((n) => outlines.get(`dossier/notes/note-20261222-${n}.md`)?.note?.when)).toEqual(["2026-1-5", "Design"]); // prettier-ignore
    expect((await note(["done", "note-20261222-1"])).exitCode).toBe(0);
  });
});

// The list only knew the name the command gives
describe("a note under any name is in the list, or said", () => {
  it("another name, a copy, another ending, a subfolder, moved out of the folder, outside the dossier: all listed and counted, as the facts count them", async () => {
    dossierWithCode();
    await add("um");
    put("dossier/notes/lembrete.md", noteText("lembrete"));
    put("dossier/notes/note-20261222-1 2.md", noteText("note-20261222-1"));
    put("dossier/notes/note-20261222-3.markdown", noteText("note-20261222-3"));
    put("dossier/notes/old/note-20261222-4.md", noteText("note-20261222-4"));
    put("dossier/app-docs/old/note-20261222-5.md", noteText("note-20261222-5"));
    put("dossier/app-docs/idea/outra.md", noteText("outra"));
    put("codebase/docs/mais-uma.md", noteText("mais-uma"));
    const out = await listed();
    expect(out.items.map((i) => i.id).toSorted(), "AC-03: every open note is listed").toEqual(["lembrete", "mais-uma", "note-20261222-1", "note-20261222-1", "note-20261222-3", "note-20261222-4", "note-20261222-5", "outra"]); // prettier-ignore
    expect(out.open_total).toBe(8);
    expect(out.unreadable).toEqual([]);
    const facts = [...prepareFacts(root).outlines.values()];
    expect(facts.filter((o) => o.note?.state === "open"), "the same count as the facts").toHaveLength(8); // prettier-ignore
  });

  it("what cannot be read under another name is said: broken, without a header, a backup, a cloud placeholder, a link to a folder, a closed folder", async () => {
    put("dossier/notes/lembrete.md", noteText("lembrete").replace("note: {", "note: {{"));
    put("dossier/notes/solta.MD", "me lembra disso\n");
    put("dossier/notes/old/note-20261222-4.md.bak", noteText("note-20261222-4"));
    put("dossier/notes/.note-20261222-6.md.icloud", "x");
    put("dossier/app-docs/idea/quebrada.md", noteText("quebrada").replace("note: {", "note: {{"));
    put("fora/note.md", noteText("fora"));
    symlinkSync(join(root, "fora"), join(folder(), "ligada"));
    const closed = [join(folder(), "fechada"), join(root, "dossier", "app-docs", "trancada")];
    // on Windows `chmod` closes no folder, and these two are only empty ones
    const closes = process.platform !== "win32";
    for (const path of closed) {
      mkdirSync(path);
      chmodSync(path, 0o000);
    }
    try {
      const out = await listed();
      expect(out.unreadable, "AC-03: said, never left out").toEqual(["dossier/app-docs/idea/quebrada.md", "dossier/app-docs/trancada", "dossier/notes/.note-20261222-6.md.icloud", "dossier/notes/fechada", "dossier/notes/lembrete.md", "dossier/notes/ligada", "dossier/notes/old/note-20261222-4.md.bak", "dossier/notes/solta.MD"].filter((path) => closes || !/(fechada|trancada)$/.test(path))); // prettier-ignore
      expect((await note(["list"])).stdout).not.toContain("No notes.");
    } finally {
      for (const path of closed) chmodSync(path, 0o755);
    }
  });

  it("a folder of the code that does not open is not a note", async () => {
    dossierWithCode();
    await add("um");
    const closed = join(root, "codebase", "build-de-outro");
    mkdirSync(closed, { recursive: true });
    chmodSync(closed, 0o000);
    try {
      expect(await listed()).toMatchObject({ open_total: 1, unreadable: [] });
    } finally {
      chmodSync(closed, 0o755);
    }
  });

  it("a picture kept with a note, what a crash left and the part of a note are not notes", async () => {
    await add("um");
    put("dossier/notes/note-20261222-1-foto.png", "x");
    put("dossier/notes/mapa.pdf", "x");
    put("dossier/notes/note-20261222-1.md.0123456789ab.tmp", "x");
    put("dossier/notes/longa.md", noteText("longa").replace("---\ngraph:", "---\nparts: [parte.md]\ngraph:")); // prettier-ignore
    put("dossier/notes/parte.md", "---\nparent: longa.md\n---\n## Mais\n\nx\n");
    expect(await listed()).toMatchObject({ open_total: 2, unreadable: [], not_notes: [] });
  });

  it("done and drop reach a note by its id or by the path of the list, and a copy with the same id after the first", async () => {
    await add("um");
    put("dossier/notes/lembrete.md", noteText("lembrete"));
    put("dossier/notes/note-20261222-1 2.md", noteText("note-20261222-1"));
    expect((await note(["done", "lembrete"])).stdout).toBe("Note lembrete closed: done.\n");
    expect((await note(["done", "note-20261222-1"])).exitCode).toBe(0);
    expect(readFileSync(file("note-20261222-1"), "utf8")).toContain("state: done");
    expect((await listed()).open_total).toBe(1);
    expect((await note(["done", "note-20261222-1"])).stdout).toContain("closed: done");
    expect((await listed()).open_total, "nothing left open").toBe(0);
    put("dossier/notes/outra vez.md", noteText("lembrete"));
    expect((await note(["drop", "dossier/notes/outra vez.md", "--reason", "x"])).exitCode).toBe(0);
    expect((await note(["done", "../../fora"])).stdout).toContain("does not exist");
  });

  // on a disk that does not tell capitals apart (a Mac, Windows), `Notes/` and `notes/` are one folder; on another, two
  it("a `Notes` folder with a capital follows the rule, and each note of it is listed once", async () => {
    dossierWithCode();
    put("dossier/Notes/note-20261222-1.md", noteText("note-20261222-1"));
    put("dossier/Notes/solta.md", "# T\n\n<!-- anchor: demitir-o-joao -->\n## demitir o joao\n");
    const out = await listed();
    expect(
      out.items.map((i) => i.id),
      "listed once",
    ).toEqual(["note-20261222-1"]);
    expect(out.open_total).toBe(1);
    expect(out.unreadable).toEqual(["dossier/Notes/solta.md"]);
    const facts = prepareFacts(root);
    expect(JSON.stringify([...facts.outlines.values(), facts.warnings]), "AC-04: the marker left the machine").not.toMatch(/demitir/); // prettier-ignore
    expect((await note(["done", "note-20261222-1"])).exitCode).toBe(0);
  });

  it("the id of an archived note is not given again", async () => {
    put("dossier/notes/old/note-20261222-1.md", noteText("note-20261222-1"));
    expect((await add("um")).stdout).toContain("note-20261222-2");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "the id of an archived note is not given again when another folder there cannot be read",
    async () => {
      put("dossier/notes/old/note-20261222-1.md", noteText("note-20261222-1"));
      const closed = join(folder(), "closed");
      mkdirSync(closed);
      chmodSync(closed, 0o000);
      try {
        expect((await add("um")).stdout, "the archived id stays taken").toContain(
          "note-20261222-2",
        );
      } finally {
        chmodSync(closed, 0o755);
      }
    },
  );
});

// The rule of the folder stays, and the person is told
describe("a file kept where the notes are that is not a note is named, and the person is asked to move it", () => {
  const SECRET = "demitir-o-joao";
  const meeting = `---\nid: meeting\n---\n# Ata\n\n<!-- anchor: ${SECRET} -->\n## ${SECRET}\n\nx\n`;

  it("an ordinary document in the folder, one named like a note elsewhere, and the part of a split document: the list and the facts name the same files", async () => {
    dossierWithCode();
    put("dossier/notes/meeting.md", meeting);
    put("dossier/app-docs/research/note-20261001-1.md", meeting.replace("id: meeting", "id: other")); // prettier-ignore
    // it also starts a relation from a name that only the part has: the name is of the part's text
    put("dossier/app-docs/spec.md", `---\nparts: [../notes/spec-journal.md]\ngraph:\n  schema_version: 1\n  id: SPEC-X\n  kind: spec\n  relations:\n    - {key: k1, type: references, source_selector: {kind: anchor, value: ${SECRET}}, target: {artifact: {id: meeting}}}\n---\n# Spec\n\n<!-- anchor: goal -->\n## Goal\n\nx\n\n[a](other.md)\n`); // prettier-ignore
    put("dossier/notes/spec-journal.md", `---\nparent: ../app-docs/spec.md\n---\n## ${SECRET}\n\n<!-- anchor: ${SECRET} -->\n\n[b](${SECRET}.md)\n`); // prettier-ignore
    const named = ["dossier/app-docs/research/note-20261001-1.md", "dossier/notes/meeting.md", "dossier/notes/spec-journal.md"]; // prettier-ignore
    const out = await note(["list"]);
    expect(out.stdout, "named, nothing of the text").toBe(named.map(misplaced).join("")); // prettier-ignore
    expect(JSON.parse((await note(["list", "--json"])).stdout)).toMatchObject({ open_total: 0, unreadable: [], not_notes: named }); // prettier-ignore
    const facts = prepareFacts(root);
    expect(facts.not_notes).toEqual(named);
    // the document that owns the part keeps its own section and its own relation; the part gives nothing
    const spec = facts.outlines.get("dossier/app-docs/spec.md")!;
    expect([spec.sections.map((x) => x.anchor), spec.cohesive?.parts]).toEqual([["goal", null], ["dossier/notes/spec-journal.md"]]); // prettier-ignore
    expect(facts.relations.map((r) => r.target)).toEqual(["dossier/app-docs/other.md"]);
    expect(JSON.stringify([...facts.outlines.values(), facts.relations, facts.warnings, facts.reviews])).not.toContain(SECRET); // prettier-ignore
    // and it is not taken for a note that could not be read
    expect(facts.outlines.get("dossier/notes/meeting.md")!.profile!.type).toBe("document");
  });

  // Windows takes no such name
  it.skipIf(process.platform === "win32")(
    "the line is in the three languages, and a control character of the name does not reach the terminal",
    async () => {
      put("dossier/notes/ata\u001b[2J.md", meeting);
      expect((await note(["list"], "pt_BR.UTF-8")).stdout).toBe("dossier/notes/ata?[2J.md não é uma pendência, mas está na pasta das pendências ou tem o nome de uma: as seções dele não vão ao Remotra e não podem ser citadas. Mude o arquivo para outra pasta, com outro nome se for o caso, e rode remotra sync de novo.\n"); // prettier-ignore
      expect((await note(["list"], "es_MX.UTF-8")).stdout).toBe("dossier/notes/ata?[2J.md no es un pendiente, pero está en la carpeta de los pendientes o tiene el nombre de uno: sus secciones no van al Remotra y no se pueden citar. Mueve el archivo a otra carpeta, con otro nombre si es el caso, y vuelve a ejecutar remotra sync.\n"); // prettier-ignore
    },
  );

  it.each([
    ["the fields of a note under another kind", "---\ngraph:\n  id: x\n  kind: document\n  note: {state: open, when: design}\n---\n# T\n"], // prettier-ignore
    ["a kind almost right", "---\ngraph:\n  id: x\n  kind: notes\n---\n# T\n"],
    ["the fields of a note without the graph", "---\ntitle: x\nwhen: design\n---\n# T\n"],
    ["no header", "# T\n"],
    ["an empty header", "---\n---\n# T\n"],
  ])("what may still be a note is said as unreadable, not as something else: %s", async (_name, content) => {
    put("dossier/notes/x.md", content);
    expect(await listed()).toMatchObject({ unreadable: ["dossier/notes/x.md"], not_notes: [] });
    expect(prepareFacts(root).outlines.get("dossier/notes/x.md")!.profile!.type, "and the facts say it is a note").toBe("note"); // prettier-ignore
  }); // prettier-ignore
});

// Windows has no permission to take from a folder with `chmod`
describe.skipIf(process.platform === "win32")("a notes folder the system refuses", () => {
  it("no permission to read or to write: one line, the path of the project and the code, nothing changed", async () => {
    await add("um");
    const before = readFileSync(file("note-20261222-1"), "utf8");
    chmodSync(folder(), 0o000);
    try {
      for (const args of [
        ["list"],
        ["dois", "--when", "design", "--title", "T"],
        ["done", "note-20261222-1"],
      ]) {
        // prettier-ignore
        const out = await note(args);
        expect(out.exitCode).toBe(2);
        expect(out.stdout).toMatch(
          /^The system refused dossier\/notes[^ ]* \(EACCES\)\. No note changed\. /,
        );
        expect(out.stdout, "never the path of the machine").not.toContain(work);
      }
      expect(JSON.parse((await note(["list", "--json"])).stdout)).toMatchObject({ ok: false, result: "note_folder_refused", path: "dossier/notes", system_code: "EACCES" }); // prettier-ignore
    } finally {
      chmodSync(folder(), 0o555);
    }
    expect((await note(["done", "note-20261222-1"])).stdout).toBe(refusedLine("dossier/notes/note-20261222-1.md", "EACCES")); // prettier-ignore
    chmodSync(folder(), 0o755);
    expect(readFileSync(file("note-20261222-1"), "utf8")).toBe(before);
    chmodSync(join(root, "dossier"), 0o000);
    try {
      expect((await note(["list"])).stdout, "a closed dossier is not an empty one").toContain("(EACCES)"); // prettier-ignore
    } finally {
      chmodSync(join(root, "dossier"), 0o755);
    }
  });
});

describe("a file in the place of the notes folder", () => {
  it("one line in the three languages, the path of the project and the code", async () => {
    await add("um");
    rmSync(folder(), { recursive: true });
    writeFileSync(folder(), "um arquivo");
    expect((await note(["list"])).stdout).toBe(refusedLine("dossier/notes", "ENOTDIR"));
    expect((await add("um")).stdout).toBe(refusedLine("dossier/notes", "EEXIST"));
    expect((await note(["list"], "pt_BR.UTF-8")).stdout).toBe("O sistema recusou dossier/notes (ENOTDIR). Nenhuma pendência mudou. Confira se a pasta existe e se você pode ler e gravar nela, e rode o comando de novo.\n"); // prettier-ignore
    expect((await note(["list"], "es_MX.UTF-8")).stdout).toBe("El sistema rechazó dossier/notes (ENOTDIR). No cambió ningún pendiente. Comprueba que la carpeta exista y que puedas leer y escribir en ella, y ejecuta el comando de nuevo.\n"); // prettier-ignore
  });
});
