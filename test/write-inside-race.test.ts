// A folder of the project swapped for a link while the CLI writes: at each step of the write (before the new file is
// created, before it takes its name, before a lock is created), the folder on the way becomes a link to a folder
// outside, and nothing there changes. The swap happens at an exact call, never by timing.
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; // prettier-ignore
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInside, OutsideProject, removeInside, writeInside } from "../src/inside.ts";

const windows = process.platform === "win32";
const step = vi.hoisted(() => ({
  at: null as string | null,
  swap: () => {},
  otherVolume: false,
  /** Runs the swap once, right before the named call. */
  before<A extends unknown[], R>(name: string, call: (...args: A) => R) {
    return (...args: A): R => {
      if (step.at === name) {
        step.at = null;
        step.swap();
      }
      return call(...args);
    };
  },
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const changed = {
    openSync: step.before("openSync", fs.openSync),
    renameSync: step.before("renameSync", fs.renameSync),
    closeSync: step.before("closeSync", fs.closeSync),
  };
  // Node on Windows, in some versions, gives the volume's number in two sizes: by the open file and by the path
  const fstatSync = (...args: Parameters<typeof fs.fstatSync>) => {
    const stat = fs.fstatSync(...args)!;
    if (step.otherVolume) Object.assign(stat, { dev: typeof stat.dev === "bigint" ? stat.dev + (7n << 32n) : stat.dev + 7 * 2 ** 32 }); // prettier-ignore
    return stat;
  };
  Object.assign(changed, { fstatSync });
  return { ...fs, ...changed, default: { ...fs, ...changed } };
});

let world: string;
let root: string;
let outside: string;
beforeEach(() => {
  world = mkdtempSync(join(tmpdir(), "remotra-race-"));
  root = join(world, "project");
  outside = join(world, "beside");
  mkdirSync(join(root, "folder"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "file.json"), "the person's own\n");
  step.swap = () => {
    renameSync(join(root, "folder"), join(root, "aside"));
    symlinkSync(outside, join(root, "folder"));
  };
});
afterEach(() => {
  step.at = null;
  step.otherVolume = false;
  rmSync(world, { recursive: true, force: true });
});

const untouched = () => {
  expect(readdirSync(outside), "nothing outside the project changes").toEqual(["file.json"]);
  expect(readFileSync(join(outside, "file.json"), "utf8")).toBe("the person's own\n");
};

describe("a folder swapped for a link during the write", () => {
  it.each(windows ? ["openSync", "renameSync"] : ["openSync", "closeSync", "renameSync"])("before %s: refused, nothing outside changes", (at) => {
    step.at = at;
    expect(() => writeInside(root, "folder/file.json", "new\n"), "refused, not written").toThrow(OutsideProject);
    untouched();
  }); // prettier-ignore

  it.runIf(windows)("with the new file still open, Windows refuses the swap itself, and the write goes on inside", () => {
    // the refusal is of whoever tries to move the folder, never of the CLI, which moves none: no one reads this error
    const swap = step.swap;
    let refused: string | undefined;
    step.swap = () => {
      try {
        swap();
      } catch (error) {
        refused = (error as { code?: string }).code;
      }
    };
    step.at = "closeSync";
    writeInside(root, "folder/file.json", "new\n");
    expect(refused, "Windows does not move a folder with an open file").toBe("EPERM");
    expect(lstatSync(join(root, "folder")).isDirectory(), "the folder is still the project's").toBe(true);
    expect(readdirSync(join(root, "folder"))).toEqual(["file.json"]);
    expect(readFileSync(join(root, "folder", "file.json"), "utf8")).toBe("new\n");
    untouched();
  }); // prettier-ignore

  it("before a lock is created: refused, and nothing is left outside", () => {
    step.at = "openSync";
    expect(() => createInside(root, "folder/a.lock", "1"), "refused, not written").toThrow(
      OutsideProject,
    );
    untouched();
  });

  it("without a swap: written, created once and deleted", () => {
    writeInside(root, "folder/file.json", "new\n");
    expect(readFileSync(join(root, "folder", "file.json"), "utf8")).toBe("new\n");
    expect([createInside(root, "folder/a.lock", "1"), createInside(root, "folder/a.lock", "2")]).toEqual([true, false]); // prettier-ignore
    removeInside(root, "folder/a.lock");
    expect(readdirSync(join(root, "folder"))).toEqual(["file.json"]);
  });

  it("a chain, a loop, another case, an accented name, a neighbour with the same start: no link leads outside", () => {
    const refused = (rel: string) => expect(() => writeInside(root, rel, "1", { owned: true })).toThrow(OutsideProject); // prettier-ignore
    symlinkSync("loop", join(root, "loop"));
    symlinkSync(outside, join(root, "folder", "out"));
    symlinkSync("folder/out", join(root, "chain"));
    mkdirSync(join(root, "caf\u00e9"));
    symlinkSync(outside, join(root, "caf\u00e9", "out"));
    mkdirSync(join(world, "project-other"));
    symlinkSync("../project-other", join(root, "neighbour"));
    for (const rel of ["loop", "loop/x", "chain/x", "caf\u00e9/out/x", "neighbour/x"]) refused(rel);
    // the same names in another spelling: the same folder on some disks, and a new one of the project on the others
    const attempt = (rel: string) => {
      try {
        writeInside(root, rel, "1");
        return "written inside";
      } catch (error) {
        return error instanceof OutsideProject ? "refused" : String(error);
      }
    };
    for (const rel of ["FOLDER/OUT/x", "cafe\u0301/out/x"])
      expect(["written inside", "refused"]).toContain(attempt(rel));
    expect(readdirSync(join(world, "project-other"))).toEqual([]);
    untouched();
  });

  it("a hard link to a file outside is replaced, and the file outside stays", () => {
    linkSync(join(outside, "file.json"), join(root, "folder", "file.json"));
    writeInside(root, "folder/file.json", "new\n", { owned: true });
    expect(readFileSync(join(root, "folder", "file.json"), "utf8")).toBe("new\n");
    untouched();
  });

  it("a volume's number read in two sizes is not a swap", () => {
    step.otherVolume = true;
    writeInside(root, "folder/file.json", "new\n");
    expect(createInside(root, "folder/a.lock", "1"), "the honest write goes on").toBe(true);
    expect(readFileSync(join(root, "folder", "file.json"), "utf8")).toBe("new\n");
  });

  it.each(["../beside/file.json", "/etc/file", "", "folder/../../beside/file.json"])("the written path %s never leaves", (rel) => {
    expect(() => writeInside(root, rel, "new\n")).toThrow(OutsideProject);
    expect(() => removeInside(root, rel)).toThrow(OutsideProject);
    untouched();
  }); // prettier-ignore
});
