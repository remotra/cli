// The project's current stage, as this machine knows it: the one the server said at the last `remotra sync`, kept in the
// local state, or the one of `remotra.json`, whichever is further along. A stage never goes back, and either of the two may
// be behind: `remotra.json` until the agent writes the file the server offers, the state until the next `sync`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIRECTORY } from "./state.ts";

export const STAGES = ["docs", "design", "dev"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (value: unknown): value is Stage =>
  (STAGES as readonly unknown[]).includes(value);

function field(path: string): { stage?: unknown; project_id?: unknown } {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null ? value : {};
  } catch {
    return {};
  }
}

/** The current stage, or `null` when neither place has a valid one. The state of another project says nothing here. */
export function currentStage(root: string): Stage | null {
  const manifest = field(join(root, "remotra.json"));
  const state = field(join(root, STATE_DIRECTORY, "state.json"));
  const known = [manifest.stage, state.project_id === manifest.project_id ? state.stage : null];
  return STAGES.findLast((stage) => known.includes(stage)) ?? null;
}
