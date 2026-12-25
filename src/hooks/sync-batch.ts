// The grouped `sync` after edits under `dossier/`, and the pending line of the foreground commands.
// - `after_tool` marks the copy dirty and starts, once per copy, a detached process (`remotra hook sync-batch`) that
//   runs `remotra sync` 20 s after the last edit. The process registers itself and only it stops itself.
// - The foreground `remotra sync` and the detached one share one lock in the local state: with one running, the other
//   waits. The detached sync stores the summary it receives without marking it as shown to anyone.
// - The foreground commands write to stderr only the codes the MCP never shows, once per change, bounded.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInside, removeInside } from "../inside.ts";
import { STATE_DIRECTORY } from "../state.ts";
import { CLI_VERSION } from "../version.ts";
import { ACTIVE_MS, CLI_CODES, adaptersPresent, combine, digestOf, hooksActiveHere, isDue, localItems } from "./attention.ts"; // prettier-ignore
import { recordHere } from "./files.ts";
import { type AttentionItem, type HookMarks, readMarks, writeMarks } from "./state.ts";

export const QUIET_MS = 20_000;
export const BATCH_LOCK = join(STATE_DIRECTORY, "sync-batch.lock");
export const SYNC_LOCK = join(STATE_DIRECTORY, "sync.lock");

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
};

/** Takes a lock file (exclusive create); a lock left by a dead process is taken over. */
export function tryLock(root: string, file: string): boolean {
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      // the state folder is created too (no `remotra init` yet, or a cleaned folder)
      if (createInside(root, file, String(process.pid))) return true;
      const owner = Number(readOr(join(root, file)));
      if (Number.isInteger(owner) && owner > 0 && alive(owner)) return false;
      removeInside(root, file);
    }
  } catch {
    // a folder that refuses the write, or that leads outside the project
  }
  return false;
}

const readOr = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

export function unlock(root: string, file: string): void {
  if (readOr(join(root, file)) === String(process.pid)) removeInside(root, file);
}

/** Whether a live process holds the lock. */
export function locked(root: string, file: string): boolean {
  const owner = Number(readOr(join(root, file)));
  return Number.isInteger(owner) && owner > 0 && alive(owner);
}

/** Starts the detached batch process, unless one is already registered for this copy. */
export function scheduleSync(root: string, cliPath: string | undefined): void {
  if (!cliPath || locked(root, BATCH_LOCK)) return;
  try {
    // its own session (`setsid` on POSIX), no inherited pipe and not waited for: an agent that kills the hook's process
    // group, or waits for its output to close, does not take the sync with it
    const child = spawn(process.execPath, [cliPath, "hook", "sync-batch"], {
      cwd: root,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, REMOTRA_HOOK_ROOT: root },
    });
    child.on("error", () => {}); // a process that cannot start is said by the next turn (`not_run`), never a crash
    child.unref();
  } catch {
    // the same: the next turn hook says the sync did not run
  }
}

/** How long after a restart the sync must have begun before a turn hook says it never ran. */
export const CATCHUP_GRACE_MS = 10_000;

const at = (value: string | null | undefined): number => Date.parse(value ?? "");

const failed = (reason: string) => ({ item: { code: "sync_auto_failed", count: 1, addresses: [reason] }, restart: false }); // prettier-ignore

/** A sync that began after the last edit: a dead one without its end is `interrupted`; one that ended badly, its reason. */
function attempted(auto: NonNullable<HookMarks["auto_sync"]>, started: number) {
  const finished = at(auto.finished_at);
  if (Number.isNaN(finished) || finished < started) return failed("interrupted");
  return auto.result && auto.result !== "ok" ? failed(auto.result) : { item: null, restart: false };
}

/**
 * The automatic sync seen from a turn hook, cheap and without the network. Nothing while the copy is clean, while the
 * last edit is younger than the 20 s wait, or while a detached or foreground sync holds its lock. Otherwise: a sync that
 * began after the last edit and failed or died gives the item `sync_auto_failed` with the reason; with no attempt since
 * the last edit, the hook starts it again once (`restart`), and if that one has not begun 10 s later, `not_run`.
 */
export function autoSyncState(
  root: string,
  marks: HookMarks,
  now: number,
): { item: AttentionItem | null; restart: boolean } {
  const none = { item: null, restart: false };
  if (!marks.dirty_since) return none;
  const lastEdit = Number.isNaN(at(marks.last_edit_at))
    ? at(marks.dirty_since)
    : at(marks.last_edit_at);
  if (Number.isNaN(lastEdit) || now - lastEdit < QUIET_MS) return none;
  if (locked(root, BATCH_LOCK) || locked(root, SYNC_LOCK)) return none;
  const auto = marks.auto_sync ?? {};
  const started = at(auto.started_at);
  if (!Number.isNaN(started) && started >= lastEdit) return attempted(auto, started);
  const catchup = at(auto.catchup_at);
  if (Number.isNaN(catchup) || catchup < lastEdit) return { item: null, restart: true };
  return now - catchup < CATCHUP_GRACE_MS ? none : failed("not_run");
}

/** Records in the marks a step of the automatic sync. */
export function markAutoSync(
  root: string,
  now: number,
  step: NonNullable<HookMarks["auto_sync"]>,
): void {
  const marks = readMarks(root);
  writeMarks(root, { ...marks, auto_sync: { ...marks.auto_sync, ...step } }, now);
}

export interface BatchDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** Runs `remotra sync` (in the process); returns its exit code and the summary it received, if any. */
  readonly sync: () => Promise<{ exitCode: number; attention: StoredLike | null; result?: string }>;
}

export interface StoredLike {
  readonly generation: number | null;
  readonly items: readonly AttentionItem[];
}

/** Waits for the foreground or detached sync lock, then runs `fn` holding it. */
export async function withSyncLock<T>(
  root: string,
  deps: Pick<BatchDeps, "sleep">,
  fn: () => Promise<T>,
  waitMs = 15 * 60_000,
): Promise<T> {
  // prettier-ignore
  let waited = 0;
  // waits only while a live process holds the lock: a lock that cannot be taken for another reason (an unwritable
  // folder) never turns into a 15-minute wait
  while (!tryLock(root, SYNC_LOCK)) {
    if (waited >= waitMs) break;
    if (!locked(root, SYNC_LOCK)) {
      tryLock(root, SYNC_LOCK); // the owner may have just released it
      break;
    }
    await deps.sleep(250);
    waited += 250;
  }
  try {
    return await fn();
  } finally {
    unlock(root, SYNC_LOCK);
  }
}

/** After a sync that ended well: the copy is clean (unless edited meanwhile) and the summary is stored, unshown. */
export function afterSync(
  root: string,
  startedAt: number,
  attention: StoredLike | null,
  now: number,
): void {
  const marks = readMarks(root);
  const lastEdit = Date.parse(marks.last_edit_at ?? "");
  const clean = Number.isNaN(lastEdit) || lastEdit <= startedAt;
  const stored = attention ? { generation: attention.generation, items: attention.items, digest: digestOf(attention.items), received_at: new Date(now).toISOString() } : marks.attention; // prettier-ignore
  writeMarks(root, { ...marks, ...(clean ? { dirty_since: null } : {}), attention: stored }, now);
}

/** After a sync: the server refused this CLI as below its minimum version (marked, with the minimum), or the sync
 * passed (the mark cleared); any other failure leaves the mark as it is. */
export function noteCliVersion(
  root: string,
  outcome: { readonly exitCode: number; readonly data?: Record<string, unknown> | undefined },
  now: number,
): void {
  const marks = readMarks(root);
  const minimum = outcome.data?.["server_code"] === "cli_version_unsupported" ? outcome.data["minimum_version"] : undefined; // prettier-ignore
  if (typeof minimum === "string") writeMarks(root, { ...marks, cli_below_minimum: { version: CLI_VERSION, minimum: minimum.slice(0, 40) } }, now); // prettier-ignore
  else if (outcome.exitCode === 0 && marks.cli_below_minimum) writeMarks(root, { ...marks, cli_below_minimum: null }, now); // prettier-ignore
}

/** The detached process: one per copy, waits for 20 s without edits, then one sync. */
export async function syncBatch(root: string, deps: BatchDeps): Promise<void> {
  if (!tryLock(root, BATCH_LOCK)) return;
  try {
    for (;;) {
      const lastEdit = Date.parse(readMarks(root).last_edit_at ?? "");
      const wait = Number.isNaN(lastEdit) ? 0 : lastEdit + QUIET_MS - deps.now();
      if (wait <= 0) break;
      await deps.sleep(wait);
    }
    await withSyncLock(root, deps, async () => {
      // a `remotra sync` of the agent, waited for here or run during the 20 s, already sent the edits: a second one would
      // only give the copy another `generation` just after the agent got its reference
      if (!readMarks(root).dirty_since) return;
      const started = deps.now();
      markAutoSync(root, started, { started_at: new Date(started).toISOString(), finished_at: null, result: null }); // prettier-ignore
      let outcome = "error";
      try {
        const result = await deps.sync();
        outcome = result.exitCode === 0 ? "ok" : (result.result ?? "failed").replaceAll(/[^a-z0-9_]/g, "").slice(0, 40) || "failed"; // prettier-ignore
        if (result.exitCode === 0) afterSync(root, started, result.attention, deps.now());
      } finally {
        markAutoSync(root, deps.now(), { finished_at: new Date(deps.now()).toISOString(), result: outcome }); // prettier-ignore
      }
    });
  } finally {
    unlock(root, BATCH_LOCK);
  }
}

/** The pending line of a foreground command: only the CLI's codes, suppressed where hooks are active, once per change
 * and bounded; it writes only the local mark. Returns the codes to show, or null. */
export function cliLine(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  now: number,
  platform: NodeJS.Platform,
): AttentionItem[] | null {
  // prettier-ignore
  const marks: HookMarks = readMarks(root);
  const delivered = Date.parse(marks.delivered_at ?? "");
  const active = hooksActiveHere(root, recordHere(root));
  if (active && !Number.isNaN(delivered) && now - delivered < ACTIVE_MS) return null;
  const inactive = adaptersPresent(root) && !active;
  const auto = autoSyncState(root, marks, now).item;
  const items = combine([...localItems({ root, marks, now, env, platform, hooksInactive: inactive }), ...(auto ? [auto] : [])], []).filter((i) => (CLI_CODES as readonly string[]).includes(i.code)); // prettier-ignore
  if (!items.length) return null;
  const digest = digestOf(items);
  const mark = { last_shown_digest: marks.cli_line.last_shown_digest, last_shown_at: marks.cli_line.last_shown_at, shown_count_since: marks.cli_line.shown_count_since ?? 0 }; // prettier-ignore
  if (!isDue(digest, mark, now, true)) {
    writeMarks(root, { ...marks, cli_line: { ...marks.cli_line, shown_count_since: mark.shown_count_since + 1 } }, now); // prettier-ignore
    return null;
  }
  writeMarks(root, { ...marks, cli_line: { last_shown_digest: digest, last_shown_at: new Date(now).toISOString(), shown_count_since: 0 } }, now); // prettier-ignore
  return items;
}
