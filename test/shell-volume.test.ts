// On Windows, some versions of Node give the number of the volume in two sizes, by the look at a path and by the open file.
// A document read through `remotra shell` is compared by the file's own number, so it is not taken for a changed one.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readFile } from "../src/shell/folder.ts";

vi.mock(import("node:fs/promises"), async (original) => {
  const real = await original();
  const lstat = async (...args: Parameters<typeof real.lstat>) => {
    const stats = (await real.lstat(...args)) as unknown as { dev: bigint };
    stats.dev = BigInt.asUintN(32, stats.dev) + 0x1_0000_0000n;
    return stats;
  };
  return { ...real, lstat: lstat as unknown as typeof real.lstat };
});

let root = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-shell-volume-"));
  mkdirSync(join(root, "dossier"));
  writeFileSync(join(root, "dossier", "a.md"), "# A\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("two numbers for the same volume are not two files", async () => {
  expect((await readFile(root, "dossier/a.md")).bytes.toString()).toBe("# A\n");
});
