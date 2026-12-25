// `remotra review` and `remotra graph`: they write the graph engine's records in `graph/` with no server and no token;
// `remotra graph` runs `remotra sync` at the end of a successful `apply`. One line per result; never the content of a
// file nor the reason. The exception is `--diff --show`: the unified diff lines of each side, only when the person
// asks for them.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeInside } from "./inside.ts";
import { isRecord } from "./graph/markdown.ts";
import { buildInventory, inventoryDigest } from "./graph/addresses.ts";
import { reconcile, split } from "./graph/operations.ts";
import { prettyJson, WriteRefusal } from "./graph/records.ts";
import { LocalGraph } from "./graph/resolve.ts";
import {
  baselineStage,
  collectSnapshots,
  type EdgeRef,
  eraseCopy,
  readdress,
  review,
  reviewDiff,
} from "./graph/write.ts";
import type { MessageKey } from "./messages.ts";

export interface CommandOutcome {
  readonly exitCode: number;
  readonly key: MessageKey;
  readonly params?: Record<string, string | number>;
  readonly data?: Record<string, unknown>;
  readonly result: string;
  readonly extra?: { readonly key: MessageKey; readonly params: Record<string, string> };
  /** The text requested with `--show` (the diff), printed after the line; never printed without the request. */
  readonly show?: string;
}

/** The options that take a value; the rest are positional or flags without a value. */
const VALUED = new Set(["--reason", "--basis", "--actor", "--expect", "--declared-by", "--key", "--erase-copy", "--digest", "--idempotency-key", "--stage", "--only", "--input", "--evidence-ref", "--id", "--out"]); // prettier-ignore

export function parseArgs(args: readonly string[]): {
  positional: string[];
  options: Map<string, string>;
  flags: Set<string>;
} {
  // prettier-ignore
  const positional: string[] = [];
  const options = new Map<string, string>();
  const flags = new Set<string>();
  for (let n = 0; n < args.length; n++) {
    const arg = args[n]!;
    if (VALUED.has(arg)) options.set(arg, args[++n] ?? "");
    else if (arg.startsWith("--")) flags.add(arg);
    else positional.push(arg);
  }
  return { positional, options, flags };
}

const refused = (
  error: unknown,
  key: MessageKey,
  extra: Record<string, string> = {},
): CommandOutcome => {
  if (!(error instanceof WriteRefusal)) throw error;
  return {
    exitCode: error.exitCode,
    key,
    params: { code: error.code, ...extra },
    result: "refused",
    data: { code: error.code, details: error.details },
  };
};

const noGraph = (cwd: string): CommandOutcome | null =>
  existsSync(join(cwd, "graph/project.json")) || existsSync(join(cwd, "graph/graph.py"))
    ? null
    : { exitCode: 2, key: "graph_missing", result: "no_graph" };

// oxlint-disable-next-line eslint/complexity -- 36, predates the rule; revisit when the function changes
export function reviewCommand(args: readonly string[], cwd: string): CommandOutcome {
  const missing = noGraph(cwd);
  if (missing) return missing;
  const { positional, options, flags } = parseArgs(args.slice(args.indexOf("review") + 1));
  const usage: CommandOutcome = { exitCode: 2, key: "review_usage", result: "usage" };
  if (flags.has("--gc")) {
    try {
      const gc = collectSnapshots(cwd, flags.has("--apply"));
      const count = flags.has("--apply") ? gc.removed.length : gc.unreferenced.length;
      return { exitCode: 0, key: flags.has("--apply") ? "gc_done" : "gc_planned", params: { count }, result: flags.has("--apply") ? "collected" : "planned", data: { ...gc } }; // prettier-ignore
    } catch (error) {
      return refused(error, "write_refused");
    }
  }
  const address = options.get("--erase-copy");
  if (address !== undefined) {
    if (!address) return usage;
    try {
      const erase = eraseCopy(cwd, address, {
        apply: flags.has("--apply"),
        ...(options.has("--digest") ? { digest: options.get("--digest")! } : {}),
        ...(options.has("--reason") ? { reason: options.get("--reason")! } : {}),
        ...(options.has("--idempotency-key") ? { key: options.get("--idempotency-key")! } : {}),
      });
      const count = erase.digests.length;
      const key: MessageKey = erase.nothing ? "erase_nothing" : erase.applied ? "erase_done" : "erase_planned"; // prettier-ignore
      return { exitCode: 0, key, params: { count }, result: erase.nothing ? "nothing" : erase.applied ? "erased" : "planned", data: { ...erase } }; // prettier-ignore
    } catch (error) {
      return refused(error, "write_refused");
    }
  }
  let edge: EdgeRef;
  if (positional.length === 1) edge = positional[0]!;
  else if (positional.length === 0 && options.get("--declared-by") && options.get("--key"))
    edge = { declared_by: options.get("--declared-by")!, key: options.get("--key")! };
  else return usage;
  if (flags.has("--diff")) {
    try {
      const view = reviewDiff(cwd, edge);
      const changed = view.ends.filter((e) => e.changed).length;
      const key: MessageKey = !view.has_review ? "review_never" : view.basis_diff ? "review_diff_ready" : "review_diff_full"; // prettier-ignore
      const { diffs, ...data } = view;
      if (!flags.has("--show"))
        return { exitCode: 0, key, params: { changed }, result: "diff", data };
      const shown = [...diffs.entries()].map(([name, text]) => [name, text.endsWith("\n") ? text : `${text}\n`] as const); // prettier-ignore
      return { exitCode: 0, key, params: { changed }, result: "diff", data: { ...data, diffs: Object.fromEntries(shown) }, show: shown.map(([, t]) => t).join("") }; // prettier-ignore
    } catch (error) {
      return refused(error, "write_refused");
    }
  }
  const reason = options.get("--reason");
  const basis = options.get("--basis") ?? "full";
  if (!reason || (basis !== "full" && basis !== "diff")) return usage;
  try {
    const receipt = review(cwd, {
      edge, basis, reason,
      actor: { kind: "agent", name: options.get("--actor") || "remotra-cli" },
      ...(options.has("--expect") ? { expect: options.get("--expect")! } : {}),
      ...(options.has("--evidence-ref") ? { evidenceRef: options.get("--evidence-ref")! } : {}),
    }); // prettier-ignore
    return {
      exitCode: 0,
      key: receipt.idempotent ? "review_unchanged" : "review_recorded",
      params: { edge: receipt.edge_id.slice(0, 12) },
      result: receipt.idempotent ? "unchanged" : "recorded",
      data: { ...receipt },
    };
  } catch (error) {
    return refused(error, "write_refused");
  }
}

function readInput(cwd: string, file: string | undefined): unknown {
  if (!file) throw new WriteRefusal("input_missing", 2);
  try {
    return JSON.parse(readFileSync(resolve(cwd, file), "utf8")) as unknown;
  } catch {
    throw new WriteRefusal("input_invalid", 2);
  }
}

/** `remotra graph split|readdress|baseline plan|apply` and `reconcile`; `sync` runs only at the end of a written `apply`. */
// oxlint-disable-next-line eslint/complexity -- 44, predates the rule; revisit when the function changes
export async function graphCommand(
  args: readonly string[],
  cwd: string,
  sync: () => Promise<CommandOutcome>,
): Promise<CommandOutcome> {
  const missing = noGraph(cwd);
  if (missing) return missing;
  const { positional, options } = parseArgs(args.slice(args.indexOf("graph") + 1));
  const [operation = "", mode] = positional;
  const usage: CommandOutcome = { exitCode: 2, key: "graph_usage", result: "usage" };
  if (operation === "addresses") {
    try {
      return addressesCommand(cwd, options.get("--id") ?? null, options.get("--out"));
    } catch (error) {
      return refused(error, "graph_refused", { operation });
    }
  }
  const apply = operation === "reconcile" || mode === "apply";
  if (operation === "reconcile" ? positional.length !== 1 : !["baseline", "readdress", "split"].includes(operation) || (mode !== "plan" && mode !== "apply")) return usage; // prettier-ignore
  let outcome: CommandOutcome;
  try {
    if (operation === "split") {
      const result = split(cwd, cwd, readInput(cwd, options.get("--input")), { apply });
      outcome = {
        exitCode: 0,
        key: apply ? "split_applied" : "split_planned",
        params: { document: result.document_id, count: result.units },
        result: apply ? (result.idempotent ? "unchanged" : "applied") : "planned",
        data: { ...result },
      };
    } else if (operation === "reconcile") {
      const result = reconcile(cwd, readInput(cwd, options.get("--input")));
      outcome = {
        exitCode: 0,
        key: result.resumed ? "reconcile_resumed" : "reconcile_applied",
        params: { count: result.results.length },
        result: result.resumed && !result.wrote ? "unchanged" : "applied",
        data: { operation, ...result },
      };
    } else if (operation === "baseline") {
      const stage = options.get("--stage");
      if (!stage) return usage;
      const only = options.has("--only") ? readInput(cwd, options.get("--only")) : undefined;
      if (
        only !== undefined &&
        !(
          Array.isArray(only) &&
          only.every(
            (o) =>
              isRecord(o) && typeof o["declared_by"] === "string" && typeof o["key"] === "string",
          )
        )
      )
        // prettier-ignore
        throw new WriteRefusal("input_invalid", 2);
      const result = baselineStage(cwd, stage, {
        apply,
        ...(only ? { only: only as { declared_by: string; key: string }[] } : {}),
        ...(options.has("--idempotency-key") ? { key: options.get("--idempotency-key")! } : {}),
      });
      outcome = {
        exitCode: 0,
        key: apply ? "graph_applied" : "graph_planned",
        params: { operation, count: apply ? result.written.length : result.edges.length },
        result: apply ? (result.idempotent ? "unchanged" : "applied") : "planned",
        data: { operation, ...result },
      };
    } else {
      const input = readInput(cwd, options.get("--input"));
      if (
        !isRecord(input) ||
        typeof input["idempotency_key"] !== "string" ||
        !Array.isArray(input["changes"])
      )
        throw new WriteRefusal("payload_invalid", 1);
      const result = readdress(cwd, input as unknown as Parameters<typeof readdress>[1], apply);
      const failed = result.results.find((r) => r.result !== "ok");
      outcome = failed
        ? { exitCode: 1, key: "graph_refused", params: { operation, code: failed.result }, result: "refused", data: { operation, ...result } } // prettier-ignore
        : {
            exitCode: 0,
            key: apply ? "graph_applied" : "graph_planned",
            params: { operation, count: result.results.length },
            result: apply ? (result.idempotent ? "unchanged" : "applied") : "planned",
            data: { operation, ...result },
          };
    }
  } catch (error) {
    if (error instanceof WriteRefusal && error.code === "split_inventory_mismatch") {
      const details = error.details as { document_id: string; problems: unknown[] };
      return { exitCode: 1, key: "split_mismatch", params: { document: details.document_id, count: details.problems.length }, result: "refused", data: { code: error.code, ...details } }; // prettier-ignore
    }
    return refused(error, "graph_refused", { operation });
  }
  if (!apply || outcome.exitCode !== 0) return outcome;
  // the final sync: without a token (or without `remotra init`), the operation stays written and the sync waits for later
  const synced = await sync();
  const data = { ...outcome.data, sync: { exit_code: synced.exitCode, result: synced.result } };
  if (synced.exitCode === 0) return { ...outcome, data };
  return {
    ...outcome,
    data,
    extra: { key: "graph_sync_skipped", params: { code: synced.result } },
  };
}

/** `remotra graph addresses [--id ID] [--out F]`: the address inventory in the format of the graph engine's `addresses --out`,
 * the `before` input of `remotra graph split` (taken before splitting). Only reads the folder; writes only `--out`. */
function addressesCommand(cwd: string, id: string | null, out: string | undefined): CommandOutcome {
  const inventory = buildInventory(new LocalGraph(cwd), id);
  const digest = inventoryDigest(inventory);
  const counts = { units: inventory.units.length, relations: inventory.relations.length, inventory_digest: digest }; // prettier-ignore
  if (out) {
    // the person names the file: anywhere on the machine, but a path inside the project never leaves it through a link
    const path = resolve(cwd, out);
    const rel = relative(resolve(cwd), path);
    const inProject = rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    if (!inProject) mkdirSync(dirname(path), { recursive: true });
    writeInside(inProject ? cwd : dirname(path), inProject ? rel : basename(path), prettyJson(inventory)); // prettier-ignore
    return { exitCode: 0, key: "addresses_written", params: { count: counts.units, path: out }, result: "written", data: { ...counts, out: path } }; // prettier-ignore
  }
  return { exitCode: 0, key: "addresses_listed", params: { count: counts.units }, result: "listed", data: { ...counts, inventory } }; // prettier-ignore
}
