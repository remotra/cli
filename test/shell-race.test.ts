// A document read through `remotra shell` while its file, or a folder on the way, is swapped. The swap happens at an exact
// call, never by timing: between the look at the path and the opening, and between the reading and the last look. What was
// not the same file all along is never given.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "../src/shell/folder.ts";

const step = vi.hoisted(() => ({ opening: () => {}, closing: () => {} }));
vi.mock(import("node:fs/promises"), async (original) => {
  const real = await original();
  const open = async (...args: Parameters<typeof real.open>) => {
    step.opening();
    const handle = await real.open(...args);
    const read = handle.read.bind(handle);
    handle.read = (async (...given: Parameters<typeof read>) => {
      const got = await read(...given);
      step.closing();
      return got;
    }) as typeof handle.read;
    return handle;
  };
  return { ...real, open };
});

let root = "";
const at = (path: string) => join(root, path);
beforeEach(() => {
  root = join(realpathSync(mkdtempSync(join(tmpdir(), "remotra-shell-race-"))), "project");
  mkdirSync(at("dossier/folder"), { recursive: true });
  mkdirSync(join(root, "..", "other"));
  writeFileSync(at("dossier/folder/a.md"), "mine");
  writeFileSync(join(root, "..", "other", "a.md"), "else");
  // the same size and date: only what the file is tells them apart
  const { atime, mtime } = statSync(at("dossier/folder/a.md"));
  utimesSync(at("dossier/folder/a.md"), atime, mtime);
  utimesSync(join(root, "..", "other", "a.md"), atime, mtime);
});
afterEach(() => {
  step.opening = () => {};
  step.closing = () => {};
  rmSync(join(root, ".."), { recursive: true, force: true });
});
/** What a swap gives after the reading. Windows may refuse to swap what is open, and then nothing is given either. */
const REFUSED = ["changing", "missing", ...(process.platform === "win32" ? ["unreadable"] : [])];
const once = (act: () => void) => {
  let done = false;
  return () => {
    if (!done) act();
    done = true;
  };
};
const read = (path = "dossier/folder/a.md") =>
  readFile(root, path).then(
    ({ bytes }) => bytes.toString(),
    (error: { fault?: string }) => error.fault,
  );
const other = (): string => join(root, "..", "other", "a.md");
const swapFile = () => {
  rmSync(at("dossier/folder/a.md"));
  renameSync(other(), at("dossier/folder/a.md"));
};
const swapFolder = () => {
  renameSync(at("dossier/folder"), at("dossier/before"));
  symlinkSync(join(root, "..", "other"), at("dossier/folder"), "junction");
};

describe("a file swapped while it is read", () => {
  it("nothing swapped: it is given", async () => {
    expect(await read()).toBe("mine");
  });

  it("another file of the same size and date, just before the opening", async () => {
    step.opening = once(swapFile);
    expect(await read()).toBe("changing");
  });

  it.skipIf(process.platform === "win32")(
    "a link in its place, just before the opening",
    async () => {
      step.opening = once(() => {
        rmSync(at("dossier/folder/a.md"));
        symlinkSync(other(), at("dossier/folder/a.md"));
      });
      expect(await read()).toBe("missing");
    },
  );

  it("the folder on the way turned into a link, just before the opening", async () => {
    step.opening = once(swapFolder);
    expect(["changing", "missing"]).toContain(await read());
  });

  it("another file, and the folder, after the reading and before the last look", async () => {
    step.closing = once(swapFile);
    expect(REFUSED).toContain(await read());
  });

  it.each(["opening", "closing"] as const)(
    "the kept copy of a passage that grows, past its limit too, at the %s: not a byte of it",
    async (moment) => {
      const digest = createHash("sha256").update("the text of before").digest("hex");
      const copy = `graph/records/snapshots/cd1-${digest}.txt`;
      mkdirSync(at("graph/records/snapshots"), { recursive: true });
      writeFileSync(at(copy), "the text of before");
      expect(await read(copy), "at rest").toBe("the text of before");
      for (const more of ["!", "x".repeat(2 * 1024 * 1024)]) {
        step[moment] = once(() => appendFileSync(at(copy), more));
        expect(await read(copy)).toBe("changing");
        step[moment] = () => {};
        writeFileSync(at(copy), "the text of before");
      }
    },
  );

  it("the folder turned into a link after the reading", async () => {
    step.closing = once(swapFolder);
    expect(REFUSED).toContain(await read());
  });
});
