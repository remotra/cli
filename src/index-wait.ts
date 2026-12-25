// Waiting for the index after `remotra sync`. The index is computed outside the request, in a container; the CLI polls
// the computation state (`GET /v1/facts/index`) every 2 s, growing to 5 s, shows the progress and ends with the index
// published, with the index failed, or after 10 minutes with the index still being computed. A request stuck in the
// queue for more than 1 minute asks the server to put the message back (`POST /v1/facts/index/requeue`, idempotent by
// `generation`); the database is the source of truth, and the queue only triggers.
import { randomUUID } from "node:crypto";
import type { MessageKey } from "./messages.ts";
import { CLI_VERSION } from "./version.ts";

export const WAIT_LIMIT_MS = 10 * 60_000;
export const FIRST_POLL_MS = 2_000;
export const LAST_POLL_MS = 5_000;
export const REQUEUE_AFTER_MS = 60_000;

/** The published index of the working copy, as the server reports it (`IndexFreshness`). */
export interface IndexFreshness {
  readonly generation: number | null;
  readonly freshness: "verified" | "potentially_stale";
  readonly missing: readonly string[];
  readonly reason: string | null;
}

/** The state of the computation (`IndexJobStatus`). */
export interface IndexJobStatus {
  readonly generation_requested: number | null;
  readonly state: "queued" | "computing" | "published" | "failed" | null;
  readonly phase: "load" | "build" | "write" | null;
  readonly progress: { readonly done: number; readonly total: number } | null;
  readonly since: string | null;
  readonly index: IndexFreshness;
}

export interface WaitInput {
  readonly api: string;
  readonly token: () => string;
  readonly projectId: string;
  readonly checkoutRef: string;
  readonly generation: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Shows the progress line; `null` when nothing should go to the output (`--json`). */
  readonly progress: ((line: { key: MessageKey; params: Record<string, string> }) => void) | null;
  /** Each poll, as it came (`null` when the server did not answer). */
  readonly observe?: (status: IndexJobStatus | null) => void;
}

export type WaitOutcome =
  | { readonly kind: "published"; readonly status: IndexJobStatus }
  | { readonly kind: "failed"; readonly status: IndexJobStatus }
  | { readonly kind: "timeout"; readonly status: IndexJobStatus | null };

const PHASE_KEYS = {
  load: "sync_index_load",
  build: "sync_index_build",
  write: "sync_index_write",
} as const satisfies Record<NonNullable<IndexJobStatus["phase"]>, MessageKey>;

/** The progress line for a state, or `null` when there is nothing to show. */
export function progressLine(
  status: IndexJobStatus,
): { key: MessageKey; params: Record<string, string> } | null {
  if (status.state === "queued") return { key: "sync_index_queued", params: {} };
  if (status.state === "computing" && status.phase) {
    const done = status.progress?.done ?? 0;
    const total = status.progress?.total ?? 1;
    return { key: PHASE_KEYS[status.phase], params: { done: String(done), total: String(total) } };
  }
  return null;
}

async function readStatus(input: WaitInput): Promise<IndexJobStatus | "unauthorized" | null> {
  const url = new URL("/v1/facts/index", input.api);
  url.searchParams.set("project_id", input.projectId);
  url.searchParams.set("checkout_ref", input.checkoutRef);
  try {
    const response = await fetch(url, { headers: { authorization: `Bearer ${input.token()}` } });
    if (response.status === 401) return "unauthorized";
    if (!response.ok) return null;
    return (await response.json()) as IndexJobStatus;
  } catch {
    // no network for a moment: the next poll tries again, until the deadline
    return null;
  }
}

async function requeue(input: WaitInput): Promise<void> {
  try {
    await fetch(new URL("/v1/facts/index/requeue", input.api), {
      method: "POST",
      headers: { authorization: `Bearer ${input.token()}`, "content-type": "application/json" },
      body: JSON.stringify({
        contract_version: "cli/1",
        cli_version: CLI_VERSION,
        client_request_id: randomUUID(),
        purpose: "remotra sync",
        project_id: input.projectId,
        checkout_ref: input.checkoutRef,
        generation: input.generation,
      }),
    });
  } catch {
    // o pedido de repor é só um empurrão; a próxima consulta vê se andou
  }
}

/** Waits for the index of the uploaded `generation` (or a newer one) to be published, to fail, or for the deadline to pass. */
// oxlint-disable-next-line eslint/complexity -- 20, predates the rule; revisit when the function changes
export async function waitForIndex(input: WaitInput): Promise<WaitOutcome> {
  const started = input.now();
  let interval = FIRST_POLL_MS;
  let lastRequeue = started;
  let last: IndexJobStatus | null = null;
  let shown = "";
  for (;;) {
    const status = await readStatus(input);
    input.observe?.(status === "unauthorized" ? null : status);
    if (status === "unauthorized") return { kind: "timeout", status: last };
    if (status) {
      last = status;
      const { index } = status;
      if (index.freshness === "verified" && (index.generation ?? 0) >= input.generation)
        return { kind: "published", status };
      if (status.state === "failed" && status.generation_requested === input.generation)
        return { kind: "failed", status };
      const line = progressLine(status);
      const signature = line
        ? `${line.key}:${line.params.done ?? ""}:${line.params.total ?? ""}`
        : "";
      if (line && signature !== shown) {
        shown = signature;
        input.progress?.(line);
      }
      if (status.state === "queued" && input.now() - lastRequeue >= REQUEUE_AFTER_MS) {
        lastRequeue = input.now();
        await requeue(input);
      }
    }
    if (input.now() - started + interval > WAIT_LIMIT_MS) return { kind: "timeout", status: last };
    await input.sleep(interval);
    interval = Math.min(LAST_POLL_MS, Math.round(interval * 1.5));
  }
}
