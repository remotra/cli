// Writing the graph engine's records in `graph/records/` (engine 2.2.0): the JSON the way the engine writes it (keys in
// order, indent of 2, final newline), atomic; the snapshots (named by content, never of a file that Git ignores, never
// following a symbolic link, never rewriting an erased digest); the operation records; and the v3 review record.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { OutsideProject, writeInside } from "../inside.ts";
import { runGit } from "../program.ts";
import { canonicalJson, compareCodePoints, isRecord, sha256Hex } from "./markdown.ts";
import type { EdgeCurrent } from "./resolve.ts";

export const REVIEW_SCHEMA_VERSION = 3;
export const NORMALIZATION_PROFILE = "cd2-md-v2";
const DIGEST_RE = /^cd1:([0-9a-f]{64})$/;
const NORMALIZED_RE = /^cd2:[0-9a-f]{64}$/;
const LINK_RE = /^cdl:[0-9a-f]{64}$/;
const SNAPSHOT_NAME_RE = /^cd1-([0-9a-f]{64})\.txt$/;
const GIT_TIMEOUT_MS = 15_000;

/** A graph engine refusal: the diagnostic code and the exit code (1 contract, 2 not executed, 3 conflict). */
export class WriteRefusal extends Error {
  readonly code: string;
  readonly exitCode: 1 | 2 | 3;
  readonly details: unknown;
  constructor(code: string, exitCode: 1 | 2 | 3, details: unknown = null) {
    super(code);
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

/** The sha256 of the canonical JSON, in hexadecimal. */
export const digestOf = (value: unknown): string => sha256Hex(canonicalJson(value));

/** UTC, without fractions of a second, with `Z`. */
export const nowIso = (): string => `${new Date().toISOString().slice(0, 19)}Z`;

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).toSorted(compareCodePoints)) out[key] = sorted(value[key]);
  return out;
};

/** The JSON as the engine writes it: sorted keys, indent of 2, non-ASCII not escaped, and the final newline. */
export const prettyJson = (value: unknown): string => `${JSON.stringify(sorted(value), null, 2)}\n`;

/** The path inside the root, refusing a symbolic link in any folder of the path. */
export function containedPath(root: string, rel: string): string {
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".."))
    throw new WriteRefusal("path_invalid", 2, rel);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) throw new WriteRefusal("symlink_in_path", 3, rel);
  }
  const real = resolve(root);
  if (!resolve(current).startsWith(real + sep)) throw new WriteRefusal("path_outside", 2, rel);
  return current;
}

/** Writes a record atomically inside the project, refusing a symbolic link in any part of the path. */
export function atomicWrite(root: string, rel: string, data: string | Buffer): void {
  containedPath(root, rel);
  try {
    writeInside(root, rel, data);
  } catch (error) {
    // a folder of the path became a link after the check
    if (error instanceof OutsideProject) throw new WriteRefusal("symlink_in_path", 3, rel);
    throw error;
  }
}

export const atomicWriteJson = (root: string, rel: string, value: unknown): void =>
  atomicWrite(root, rel, prettyJson(value));

export function readJson(path: string): Record<string, unknown> | null {
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

export interface Attachment {
  file: string;
  record: Record<string, any>;
  digest: string;
}

/** The minimum of loading attachments: the readable ones, with the name equal to `artifact.id` and one path per
 * attachment (the second with the same path is left out, as in the engine). */
// oxlint-disable-next-line eslint/complexity -- 16, predates the rule; revisit when the function changes
export function loadAttachments(root: string): Attachment[] {
  const folder = join(root, "graph/records/attachments");
  if (!existsSync(folder)) return [];
  const out: Attachment[] = [];
  const seen = new Set<string>();
  for (const name of readdirSync(folder).toSorted()) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const path = join(folder, name);
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) continue;
    const record = readJson(path);
    const art = record?.["artifact"];
    if (!record || record["schema_version"] !== 1 || !isRecord(art) || !isRecord(record["metadata"]) || typeof record["revision"] !== "number") continue; // prettier-ignore
    if (art["id"] !== name.slice(0, -5)) continue;
    const apath = art["path"];
    if (typeof apath === "string") {
      if (seen.has(apath)) continue;
      seen.add(apath);
    }
    out.push({ file: `graph/records/attachments/${name}`, record, digest: digestOf(record) });
  }
  return out;
}

/** Target → source of the moves that `reconcile` recorded in `graph/records/operations/`, in the order of the file
 * names (the first one recorded wins). */
// oxlint-disable-next-line eslint/complexity -- 16, predates the rule; revisit when the function changes
export function operationMoves(root: string): Map<string, string> {
  const previous = new Map<string, string>();
  const folder = join(root, "graph/records/operations");
  if (!existsSync(folder)) return previous;
  for (const name of readdirSync(folder).toSorted()) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const path = join(folder, name);
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) continue;
    const record = readJson(path);
    if (record?.["operation"] !== "reconcile" || !Array.isArray(record["result"])) continue;
    for (const item of record["result"] as unknown[])
      if (
        isRecord(item) &&
        item["op"] === "move" &&
        typeof item["from"] === "string" &&
        typeof item["to"] === "string" &&
        !previous.has(item["to"])
      )
        // prettier-ignore
        previous.set(item["to"], item["from"]);
  }
  return previous;
}

/** The earlier paths of a file, from the most recent to the first. */
export function formerNames(path: string, previous: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const seen = new Set([path]);
  let current = path;
  while (previous.has(current)) {
    const next = previous.get(current)!;
    if (seen.has(next)) break;
    seen.add(next);
    out.push(next);
    current = next;
  }
  return out;
}

/** The record is written only if what is on disk is what was expected. */
export function guardedWrite(
  root: string,
  rel: string,
  expected: string | null,
  record: unknown,
): void {
  const path = containedPath(root, rel);
  const current = existsSync(path) ? readJson(path) : null;
  const digest = current ? digestOf(current) : null;
  if (digest !== expected) throw new WriteRefusal("precondition_failed", 3, { path });
  atomicWriteJson(root, rel, record);
}

export const reviewRel = (edgeId: string): string => `graph/records/reviews/${edgeId}.json`;
export const reviewPath = (root: string, edgeId: string): string =>
  containedPath(root, reviewRel(edgeId));

export function readReview(root: string, edgeId: string): Record<string, unknown> | null {
  const path = reviewPath(root, edgeId);
  return existsSync(path) ? readJson(path) : null;
}

/** Every readable review record: `edge_id` → record. */
export function readAllReviews(root: string): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  const folder = join(root, "graph/records/reviews");
  if (!existsSync(folder)) return out;
  for (const name of readdirSync(folder).toSorted()) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const path = join(folder, name);
    if (lstatSync(path).isSymbolicLink()) continue;
    const record = readJson(path);
    if (record && record["edge_id"] === name.slice(0, -5)) out.set(name.slice(0, -5), record);
  }
  return out;
}

// ----------------------------------------------------------------------------------------------- the snapshots

const hexOf = (digest: string): string | null => DIGEST_RE.exec(digest)?.[1] ?? null;
export const snapshotRel = (digest: string): string =>
  `graph/records/snapshots/cd1-${hexOf(digest)}.txt`;

/** There is a `.git` (folder or file) at the root or above it, by the given path or the real one. */
export function inGitRepository(root: string): boolean {
  const bases = [resolve(root)];
  try {
    bases.push(realpathSync(root));
  } catch {
    // sem o caminho real, só o dado
  }
  for (const base of bases) {
    let folder = base;
    for (;;) {
      if (existsSync(join(folder, ".git")) || isLink(join(folder, ".git"))) return true;
      const up = dirname(folder);
      if (up === folder) break;
      folder = up;
    }
  }
  return false;
}

const isLink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Outside Git nothing is ignored; inside, `git check-ignore`, and when in doubt it is ignored. */
export function gitIgnored(
  root: string,
  rel: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!inGitRepository(root)) return false;
  const result = runGit(["check-ignore", "-q", "--", rel], {
    cwd: root,
    stdio: "ignore",
    timeout: GIT_TIMEOUT_MS,
    env,
  });
  return result.error !== undefined || result.status !== 1;
}

const verified = (path: string, hex: string): boolean => {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && !stat.isSymbolicLink() && hashBytes(readFileSync(path)) === hex;
  } catch {
    return false;
  }
};

/** Writes the copy atomically and idempotently; `true` only when the file exists and matches. Soft failure: a symbolic
 * link or folder in the path, or an I/O error, gives `false` without writing and without following the link. */
export function writeSnapshot(root: string, digest: string, text: string): boolean {
  try {
    const hex = hexOf(digest);
    if (!hex || sha256Hex(text) !== hex) return false;
    containedPath(root, "graph/records/snapshots");
    const path = containedPath(root, snapshotRel(digest));
    if (isLink(path) || (existsSync(path) && !lstatSync(path).isFile())) return false;
    if (verified(path, hex)) return true;
    atomicWrite(root, snapshotRel(digest), Buffer.from(text, "utf8"));
    return verified(path, hex);
  } catch {
    return false;
  }
}

/** The text of the copy, or the reason (`missing`, `corrupt`). */
export function readSnapshot(
  root: string,
  digest: unknown,
): { text: string | null; reason: "ok" | "missing" | "corrupt" } {
  const hex = typeof digest === "string" ? hexOf(digest) : null;
  if (!hex) return { text: null, reason: "missing" };
  let path: string;
  try {
    path = containedPath(root, snapshotRel(digest as string));
  } catch {
    return { text: null, reason: "corrupt" };
  }
  if (!existsSync(path) && !isLink(path)) return { text: null, reason: "missing" };
  try {
    const data = readFileSync(path);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    if (isLink(path) || hashBytes(data) !== hex) return { text: null, reason: "corrupt" };
    return { text, reason: "ok" };
  } catch {
    return { text: null, reason: "corrupt" };
  }
}

const hashBytes = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

// -------------------------------------------------------------------------------------- the operation records

export function operationFiles(root: string): [string, Record<string, unknown>][] {
  const folder = join(root, "graph/records/operations");
  if (!existsSync(folder)) return [];
  const out: [string, Record<string, unknown>][] = [];
  for (const name of readdirSync(folder).toSorted()) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const path = join(folder, name);
    if (isLink(path) || !lstatSync(path).isFile()) continue;
    const record = readJson(path);
    if (record) out.push([`graph/records/operations/${name}`, record]);
  }
  return out;
}

/** Digest → the `snapshot_erase` operation that erased the copy. */
export function erasedDigests(
  root: string,
): Map<string, { operation: string; recorded_at: unknown }> {
  const out = new Map<string, { operation: string; recorded_at: unknown }>();
  for (const [rel, record] of operationFiles(root)) {
    if (record["operation"] !== "snapshot_erase") continue;
    for (const d of Array.isArray(record["digests"]) ? record["digests"] : [])
      if (typeof d === "string" && !out.has(d)) out.set(d, { operation: rel, recorded_at: record["recorded_at"] }); // prettier-ignore
  }
  return out;
}

export function baselineOf(root: string, stage: string): [string, Record<string, unknown>] | null {
  for (const [rel, record] of operationFiles(root))
    if (record["operation"] === "baseline" && record["stage"] === stage) return [rel, record];
  return null;
}

/** The name is the digest of `[operation, key]`. */
export const operationRel = (operation: string, key: string): string =>
  `graph/records/operations/${digestOf([operation, key])}.json`;

/** The record with the same key; the same payload is idempotent, another is a conflict (3). */
export function findOperation(
  root: string,
  operation: string,
  key: string,
  payload: unknown,
): Record<string, unknown> | null {
  // prettier-ignore
  const path = containedPath(root, operationRel(operation, key));
  if (!existsSync(path)) return null;
  const record = readJson(path);
  if (record?.["payload_digest"] !== digestOf(payload))
    throw new WriteRefusal("idempotency_conflict", 3);
  return record;
}

/** The new record, never over another. */
export function writeOperation(
  root: string,
  operation: string,
  payload: { idempotency_key: string },
  fields: Record<string, unknown>,
): [string, Record<string, unknown>] {
  const record = { schema_version: 1, operation, idempotency_key: payload.idempotency_key, payload_digest: digestOf(payload), recorded_at: nowIso(), ...fields }; // prettier-ignore
  const rel = operationRel(operation, payload.idempotency_key);
  const path = containedPath(root, rel);
  if (existsSync(path) || isLink(path))
    throw new WriteRefusal("precondition_failed", 3, { path: rel });
  atomicWriteJson(root, rel, record);
  return [rel, record];
}

// ----------------------------------------------------------------------------------------- the v3 review record

export interface Actor {
  kind: "agent" | "operator";
  name: string;
}

/** The copies of the ends come before the record (a crash between the two leaves an orphan for the collection, never a
 * dangling reference); an erased digest is never rewritten (`snapshot_reason: erased`). */
// oxlint-disable-next-line eslint/complexity -- 16, predates the rule; revisit when the function changes
export function buildReviewRecord(
  root: string,
  edgeId: string,
  current: EdgeCurrent,
  options: {
    basis: "full" | "diff" | "baseline" | "carried";
    actor: Actor;
    reason: string;
    receipt: { idempotency_key: string; payload_digest: string };
    existing: Record<string, unknown> | null;
    carriedFrom?: { edge_id: string; record_digest: string; operation: string };
    gitIgnored?: (rel: string) => boolean;
  },
): Record<string, unknown> {
  const erased = erasedDigests(root);
  const ignored = options.gitIgnored ?? ((rel: string) => gitIgnored(root, rel));
  const ends: Record<string, Record<string, unknown>> = {};
  for (const end of ["source", "target"] as const) {
    const digest = current[`${end}_digest`]!;
    const text = current[`${end}_text`];
    const path = current[`${end}_path`];
    const ref: Record<string, unknown> = { node_id: current[`${end}_id`], digest };
    if (erased.has(digest)) {
      ref["snapshot"] = false;
      ref["snapshot_reason"] = "erased";
    } else
      ref["snapshot"] = text !== null && (path === null || !ignored(path)) && writeSnapshot(root, digest, text); // prettier-ignore
    const normalized = current[`${end}_normalized_digest`];
    if (typeof normalized === "string" && NORMALIZED_RE.test(normalized)) ref["normalized_digest"] = normalized; // prettier-ignore
    const link = current[`${end}_link_digest`];
    if (typeof link === "string" && LINK_RE.test(link)) ref["link_normalized_digest"] = link;
    ends[end] = ref;
  }
  const existing = options.existing;
  const record: Record<string, unknown> = {
    schema_version: REVIEW_SCHEMA_VERSION,
    edge_id: edgeId,
    declared_by: current.declared_by,
    definition_digest: current.definition_digest,
    source: ends["source"],
    target: ends["target"],
    context: current.context,
    digest_algorithm: "cd1",
    basis: options.basis,
    previous_record_digest: existing ? digestOf(existing) : null,
    extraction_profile: current.extraction_profile,
    actor: options.actor,
    reason: options.reason,
    receipt: options.receipt,
    revision: existing && typeof existing["revision"] === "number" ? existing["revision"] + 1 : 1,
    recorded_at: nowIso(),
  };
  if (Object.values(ends).some((ref) => "normalized_digest" in ref)) record["normalization"] = NORMALIZATION_PROFILE; // prettier-ignore
  if (options.carriedFrom) record["carried_from"] = options.carriedFrom;
  return record;
}

export const SNAPSHOT_FILE_RE = SNAPSHOT_NAME_RE;
