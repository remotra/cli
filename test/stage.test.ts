// The project's current stage on this machine: the one the server said at the last `remotra sync` or the one of
// `remotra.json`, whichever is further along; and what `remotra note list` makes of it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentStage } from "../src/stage.ts";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "remotra-stage-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, value: unknown) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value));
}
const STATE = "graph/.local/remotra-cli/state.json";

describe("currentStage", () => {
  it.each([
    ["remotra.json behind the server", "docs", "design", "design"],
    ["the state behind remotra.json", "design", "docs", "design"],
    ["an earlier server says nothing", "docs", undefined, "docs"],
    ["remotra.json without a valid stage", "launch", "design", "design"],
    ["neither has one", undefined, "launch", null],
  ])("%s", (_, manifest, state, expected) => {
    put("remotra.json", { project_id: "p", stage: manifest });
    put(STATE, { project_id: "p", stage: state });
    expect(currentStage(root)).toBe(expected);
  });

  it("the state of another project says nothing; an unreadable or missing file is no stage", () => {
    put("remotra.json", { project_id: "p", stage: "docs" });
    put(STATE, { project_id: "other", stage: "dev" });
    expect(currentStage(root)).toBe("docs");
    put(STATE, "{broken");
    expect(currentStage(root)).toBe("docs");
    put("remotra.json", "{broken");
    expect(currentStage(root)).toBeNull();
    rmSync(join(root, "remotra.json"));
    expect(currentStage(root)).toBeNull();
  });
});
