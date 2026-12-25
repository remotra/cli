// The split document and `reconcile`, from graph engine 2.2.0. Neither edits a project file, relation or review: `split`
// checks the division made by the agent against the earlier inventory and writes only the operation; `reconcile` writes
// the intent in `graph/records/operations/` and only the attachments (`graph/records/attachments/`) of the files moved,
// copied or deleted.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { buildInventory, inventoryDigest, readInventory } from "./addresses.ts";
import { isRecord, normalizeText, splitFrontmatter } from "./markdown.ts";
import {
  type Actor,
  atomicWriteJson,
  containedPath,
  type Attachment,
  digestOf,
  findOperation,
  guardedWrite,
  loadAttachments,
  nowIso,
  operationRel,
  readJson,
  WriteRefusal,
  writeOperation,
} from "./records.ts";
import { LocalGraph } from "./resolve.ts";

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const ARTIFACT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RELPATH_RE = /^(?![/\\])(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\)[^*?[\]#]+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

const validKey = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 200 && KEY_RE.test(v); // prettier-ignore
const validId = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 200 && ARTIFACT_ID_RE.test(v); // prettier-ignore
const validRel = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 1024 && RELPATH_RE.test(v); // prettier-ignore
const onlyKeys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k)); // prettier-ignore
const validActor = (v: unknown): boolean =>
  isRecord(v) &&
  onlyKeys(v, ["kind", "name"]) &&
  (v["kind"] === "agent" || v["kind"] === "operator") &&
  typeof v["name"] === "string" &&
  v["name"].length >= 1 &&
  v["name"].length <= 200;

// ---------------------------------------------------------------------------------------------- split document

/** The keys of one map that the other lacks, in order. */
const missingFrom = (m: Map<string, unknown>, other: Map<string, unknown>): string[] =>
  [...m.keys()].filter((a) => !other.has(a)).toSorted();

export interface SplitPayload {
  operation?: "split";
  api_version?: 1;
  idempotency_key: string;
  document_id: string;
  before: string;
  actor?: Actor;
}

export interface SplitProblem {
  cause: string;
  address?: string;
  detail?: string;
  before?: string | null;
  after?: string | null;
}

export interface SplitResult {
  operation: "split";
  document_id: string;
  idempotent: boolean;
  index: string | null;
  parts: string[];
  units: number;
  problems: SplitProblem[];
  applied: boolean;
  record_path: string | null;
}

/** The payload shape of `split`; `operation` is optional on input and goes into the recorded payload. */
export function splitPayload(input: unknown): SplitPayload & { operation: "split" } {
  const ok =
    isRecord(input) &&
    onlyKeys(input, [
      "api_version",
      "operation",
      "idempotency_key",
      "document_id",
      "before",
      "actor",
    ]) &&
    (input["api_version"] === undefined || input["api_version"] === 1) &&
    (input["operation"] === undefined || input["operation"] === "split") &&
    validKey(input["idempotency_key"]) &&
    validId(input["document_id"]) &&
    typeof input["before"] === "string" &&
    input["before"].length >= 1 &&
    input["before"].length <= 4096 &&
    (input["actor"] === undefined || validActor(input["actor"]));
  if (!ok) throw new WriteRefusal("payload_invalid", 1);
  return { operation: "split", ...(input as unknown as SplitPayload) };
}

/** The same units, the same `cd1` in each section and code and the same `cd2` of the document as the earlier
 * inventory. A difference: `split_inventory_mismatch` (1), with the list, nothing written; files changing during the
 * check: `split_changed` (3). `apply` writes only the operation; no relation or review changes. */
// oxlint-disable-next-line eslint/complexity -- 30, predates the rule; revisit when the function changes
export function split(
  root: string,
  cwd: string,
  input: unknown,
  options: { apply: boolean; beforeRecheck?: () => void },
): SplitResult {
  const payload = splitPayload(input);
  guardFutureSchema(root);
  const docId = payload.document_id;
  const key = payload.idempotency_key;
  if (options.apply) {
    const found = findOperation(root, "split", key, payload);
    if (found)
      return { operation: "split", document_id: docId, idempotent: true, index: (found["index"] as string) ?? null, parts: (found["parts"] as string[]) ?? [], units: 0, problems: [], applied: true, record_path: operationRel("split", key) }; // prettier-ignore
  }
  const before = readInventory(resolve(cwd, payload.before));
  const graph = new LocalGraph(root);
  const first = inventoryDigest(buildInventory(graph));
  if (!graph.facts.registered.has(docId)) throw new WriteRefusal("node_not_found", 1, { document_id: docId }); // prettier-ignore
  const doc = graph.facts.documents.find((d) => d.id === docId);
  const index = graph.node(docId)?.path ?? doc?.path ?? null;
  const parts = [...(doc?.parts ?? [])];
  const form = graph.facts.diagnostics
    .filter(
      (d) =>
        d.code === "split_part_invalid" &&
        (d.entity === docId || d.path === index || parts.includes(d.path ?? "")),
    ) // prettier-ignore
    .map((d) => ({ cause: "form", detail: `split_part_invalid: ${d.path ?? ""}` }));
  const after = buildInventory(graph, docId);
  const bUnits = new Map(before.units.filter((u) => u.document_id === docId).map((u) => [u.address, u])); // prettier-ignore
  const aUnits = new Map(after.units.map((u) => [u.address, u]));
  const problems: SplitProblem[] = [];
  if (!parts.length) problems.push({ cause: "not_split", detail: `${index} não lista parts válidas` }); // prettier-ignore
  problems.push(...form);
  problems.push(...missingFrom(bUnits, aUnits).map((address) => ({ cause: "removed", address })));
  problems.push(...missingFrom(aUnits, bUnits).map((address) => ({ cause: "added", address })));
  for (const address of [...aUnits.keys()].filter((a) => bUnits.has(a)).toSorted()) {
    const b = bUnits.get(address)!;
    const a = aUnits.get(address)!;
    if (a.kind === "document") {
      if ((b.normalized_digest ?? null) !== (a.normalized_digest ?? null))
        problems.push({ cause: "document_changed", address, before: b.normalized_digest ?? null, after: a.normalized_digest ?? null }); // prettier-ignore
    } else if ((b.digest ?? null) !== (a.digest ?? null))
      problems.push({ cause: "unit_changed", address, before: b.digest ?? null, after: a.digest ?? null }); // prettier-ignore
  }
  const item: SplitResult = { operation: "split", document_id: docId, idempotent: false, index, parts, units: aUnits.size, problems, applied: false, record_path: null }; // prettier-ignore
  if (problems.length) throw new WriteRefusal("split_inventory_mismatch", 1, item);
  if (!options.apply) return item;
  options.beforeRecheck?.();
  if (inventoryDigest(buildInventory(new LocalGraph(root))) !== first)
    throw new WriteRefusal("split_changed", 3);
  const [rel] = writeOperation(root, "split", payload, {
    document_id: docId, index, parts, inventory_digest: inventoryDigest(after),
    actor: payload.actor ?? { kind: "operator", name: "graph split" },
  }); // prettier-ignore
  return { ...item, applied: true, record_path: rel };
}

// --------------------------------------------------------------------------------------------------- reconcile

type ReconcileOp =
  | { op: "move"; from: string; to: string; expected_raw_sha256?: string }
  | { op: "copy"; from: string; to: string; new_id?: string; link_origin?: boolean }
  | { op: "delete"; path: string };

export interface ReconcilePayload {
  api_version: 1;
  operation: "reconcile";
  idempotency_key: string;
  operations: ReconcileOp[];
  provenance: { origin: "agent_asserted" | "operator_declared"; reason: string; source_ref?: string }; // prettier-ignore
}

const validProvenance = (v: unknown): boolean =>
  isRecord(v) &&
  onlyKeys(v, ["origin", "reason", "source_ref"]) &&
  (v["origin"] === "agent_asserted" || v["origin"] === "operator_declared") &&
  typeof v["reason"] === "string" &&
  v["reason"].length >= 1 &&
  v["reason"].length <= 2000 &&
  (v["source_ref"] === undefined || (typeof v["source_ref"] === "string" && v["source_ref"].length >= 1 && v["source_ref"].length <= 2048)); // prettier-ignore

// oxlint-disable-next-line eslint/complexity -- 17, predates the rule; revisit when the function changes
function validOperation(v: unknown): boolean {
  if (!isRecord(v)) return false;
  if (v["op"] === "move")
    return onlyKeys(v, ["op", "from", "to", "expected_raw_sha256"]) && validRel(v["from"]) && validRel(v["to"]) && (v["expected_raw_sha256"] === undefined || (typeof v["expected_raw_sha256"] === "string" && SHA256_RE.test(v["expected_raw_sha256"]))); // prettier-ignore
  if (v["op"] === "copy")
    return onlyKeys(v, ["op", "from", "to", "new_id", "link_origin"]) && validRel(v["from"]) && validRel(v["to"]) && (v["new_id"] === undefined || validId(v["new_id"])) && (v["link_origin"] === undefined || typeof v["link_origin"] === "boolean"); // prettier-ignore
  if (v["op"] === "delete") return onlyKeys(v, ["op", "path"]) && validRel(v["path"]);
  return false;
}

/** The payload shape of `reconcile`. */
export function reconcilePayload(input: unknown): ReconcilePayload {
  const ok =
    isRecord(input) &&
    onlyKeys(input, ["api_version", "operation", "idempotency_key", "operations", "provenance"]) &&
    input["api_version"] === 1 &&
    input["operation"] === "reconcile" &&
    validKey(input["idempotency_key"]) &&
    Array.isArray(input["operations"]) &&
    input["operations"].length >= 1 &&
    input["operations"].length <= 500 &&
    input["operations"].every(validOperation) &&
    validProvenance(input["provenance"]);
  if (!ok) throw new WriteRefusal("payload_invalid", 1);
  return input as unknown as ReconcilePayload;
}

/** Normalizes a relative path. */
function normalizeRel(path: string): string {
  if (path.includes("\\")) throw new WriteRefusal("path_separator", 1, { path });
  if (path.startsWith("/")) throw new WriteRefusal("path_absolute", 1, { path });
  const parts = path.split("/").filter((p) => p !== "" && p !== ".");
  if (!parts.length || parts.includes("..")) throw new WriteRefusal("path_escape", 1, { path });
  return parts.join("/");
}

/** Checks that the path resolves inside the repository (a contained path, without refusing a link). */
function checked(root: string, rel: string): string {
  const real = realpathSync(root);
  let current = real;
  for (const part of rel.split("/")) {
    current = join(current, part);
    try {
      current = realpathSync(current);
    } catch {
      // the rest of the path does not exist: there is no link to follow
    }
  }
  if (!(current + sep).startsWith(real + sep) || current === real) throw new WriteRefusal("path_outside_repository", 2, { path: rel }); // prettier-ignore
  return join(root, rel);
}

const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile() || (lstatSync(path).isSymbolicLink() && existsSync(path) && realIsFile(path)); // prettier-ignore
  } catch {
    return false;
  }
};
const realIsFile = (path: string): boolean => {
  try {
    return lstatSync(realpathSync(path)).isFile();
  } catch {
    return false;
  }
};
const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return existsSync(path);
  } catch {
    return false;
  }
};

/** The owner and the `id` declared in the file itself. */
function nativeIdentity(path: string): [string | null, string | null] {
  if (!/\.(md|markdown)$/i.test(path)) return [null, null];
  let fm: Record<string, unknown> | null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
    [fm] = splitFrontmatter(normalizeText(text), path);
  } catch {
    return [null, null];
  }
  if (!fm) return [null, null];
  if ("graph" in fm) {
    const graph = fm["graph"];
    return ["native", isRecord(graph) && typeof graph["id"] === "string" ? graph["id"] : null];
  }
  return typeof fm["id"] === "string" ? ["frontmatter", fm["id"]] : [null, null];
}

const attachmentRel = (id: string): string => `graph/records/attachments/${id}.json`;

/** A record of a future schema blocks any write (2). */
export function guardFutureSchema(root: string): void {
  const limits: [string, number][] = [
    ["attachments", 1],
    ["reviews", 3],
    ["operations", 1],
  ];
  const future: string[] = [];
  const project = readJson(join(root, "graph/project.json"));
  const pv = project?.["schema_version"];
  if (typeof pv === "number" && Number.isInteger(pv) && pv > 2) future.push("graph/project.json");
  for (const [kind, max] of limits) {
    const folder = join(root, "graph/records", kind);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder).toSorted()) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const v = readJson(join(folder, name))?.["schema_version"];
      if (typeof v === "number" && Number.isInteger(v) && v > max) future.push(`graph/records/${kind}/${name}`); // prettier-ignore
    }
  }
  if (future.length) throw new WriteRefusal("schema_future", 2, future.slice(0, 5));
}

interface Intent {
  schema_version: 1;
  operation: "reconcile";
  payload_digest: string;
  updates: { record: Record<string, any>; expected: string | null }[];
  result: Record<string, unknown>[];
  checks?: { path: string; exists: boolean; raw_sha256?: string }[];
}

export interface ReconcileResult {
  results: Record<string, unknown>[];
  record_path: string;
  resumed: boolean;
  wrote: boolean;
  /** The links and relations that still point to the old paths: nothing is edited. */
  textual_references_to_update: Record<string, unknown>[];
}

/** The sha256 of the raw bytes. */
const rawSha = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex"); // prettier-ignore

/** Checks the file system and the attachments against the intent, writes the intent before any attachment (a resume
 * reuses the exact reviews and times) and only then the attachments that are missing. */
// oxlint-disable-next-line eslint/complexity -- 18, predates the rule; revisit when the function changes
function applyIntent(root: string, rel: string, state: Intent): boolean {
  for (const check of state.checks ?? []) {
    const target = checked(root, check.path);
    let present = check.exists ? isFile(target) : exists(target) || isLinkPath(target);
    if (present && check.raw_sha256 && rawSha(target) !== check.raw_sha256) present = false;
    if (present !== check.exists) throw new WriteRefusal("precondition_failed", 3, { path: check.path }); // prettier-ignore
  }
  const seen = new Set<string>();
  for (const item of state.updates) {
    const id = String(item.record["artifact"]["id"]);
    if (seen.has(id)) throw new WriteRefusal("intent_duplicate_record", 1);
    seen.add(id);
    const file = containedPath(root, attachmentRel(id));
    const current = existsSync(file) ? digestOf(readJson(file)) : null;
    if (current !== item.expected && current !== digestOf(item.record)) throw new WriteRefusal("precondition_failed", 3, { path: attachmentRel(id) }); // prettier-ignore
  }
  const path = containedPath(root, rel);
  if (!existsSync(path)) atomicWriteJson(root, rel, state);
  let wrote = false;
  for (const item of state.updates) {
    const file = containedPath(root, attachmentRel(String(item.record["artifact"]["id"])));
    const current = existsSync(file) ? digestOf(readJson(file)) : null;
    if (current !== digestOf(item.record)) {
      guardedWrite(
        root,
        attachmentRel(String(item.record["artifact"]["id"])),
        item.expected,
        item.record,
      );
      wrote = true;
    }
  }
  return wrote;
}

const isLinkPath = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

const validIntent = (v: unknown): v is Intent =>
  isRecord(v) && v["schema_version"] === 1 && v["operation"] === "reconcile" && typeof v["payload_digest"] === "string" && Array.isArray(v["updates"]) && Array.isArray(v["result"]); // prettier-ignore

/** The moves, copies and removals the agent already made. Refuses without writing anything:
 * `reconcile_target_duplicate`, `reconcile_target_owned` and `reconcile_conflict` (with the items in `details`), 3. */
// oxlint-disable-next-line eslint/complexity -- 36, predates the rule; revisit when the function changes
export function reconcile(root: string, input: unknown): ReconcileResult {
  const payload = reconcilePayload(input);
  guardFutureSchema(root);
  const rel = operationRel("reconcile", payload.idempotency_key);
  const intentPath = containedPath(root, rel);
  const existing = existsSync(intentPath) ? readJson(intentPath) : null;
  if (existing) {
    if (!validIntent(existing)) throw new WriteRefusal("operation_invalid", 1, { path: rel });
    if (existing.payload_digest !== digestOf(payload)) throw new WriteRefusal("idempotency_conflict", 3); // prettier-ignore
    const wrote = applyIntent(root, rel, existing);
    const results = existing.result.map((item) => ({ ...item, result: wrote ? "applied_on_resume" : "already_reconciled" })); // prettier-ignore
    return { results, record_path: rel, resumed: true, wrote, textual_references_to_update: affected(root, results) }; // prettier-ignore
  }
  const attachments = loadAttachments(root);
  const byPath = new Map<string, Attachment>();
  for (const a of attachments) if (typeof a.record["artifact"]["path"] === "string") byPath.set(a.record["artifact"]["path"], a); // prettier-ignore
  const plans: [string, string, string | null, ReconcileOp][] = [];
  const checks: NonNullable<Intent["checks"]> = [];
  payload.operations.forEach((op, idx) => {
    const field = `operations[${idx}]`;
    if (op.op === "move") {
      const src = normalizeRel(op.from);
      const dst = normalizeRel(op.to);
      if (exists(checked(root, src))) throw new WriteRefusal("reconcile_source_exists", 3, { field }); // prettier-ignore
      if (!isFile(checked(root, dst))) throw new WriteRefusal("reconcile_target_missing", 3, { field }); // prettier-ignore
      if (op.expected_raw_sha256 && rawSha(checked(root, dst)) !== op.expected_raw_sha256)
        throw new WriteRefusal("reconcile_hash_mismatch", 3, { field }); // without the current hash: the target may be sensitive
      plans.push(["move", src, dst, op]);
      checks.push({ path: src, exists: false }, { path: dst, exists: true, ...(op.expected_raw_sha256 ? { raw_sha256: op.expected_raw_sha256 } : {}) }); // prettier-ignore
    } else if (op.op === "copy") {
      const src = normalizeRel(op.from);
      const dst = normalizeRel(op.to);
      if (!isFile(checked(root, src)) || !isFile(checked(root, dst))) throw new WriteRefusal("reconcile_copy_missing", 3, { field }); // prettier-ignore
      plans.push(["copy", src, dst, op]);
      checks.push({ path: src, exists: true }, { path: dst, exists: true });
    } else {
      const path = normalizeRel(op.path);
      if (exists(checked(root, path))) throw new WriteRefusal("reconcile_delete_exists", 3, { field }); // prettier-ignore
      plans.push(["delete", path, null, op]);
      checks.push({ path, exists: false });
    }
  });
  const targets = plans.map(([, , dst]) => dst).filter((d): d is string => d !== null);
  const duplicated = [...new Set(targets.filter((t) => targets.indexOf(t) !== targets.lastIndexOf(t)))].toSorted(); // prettier-ignore
  if (duplicated.length) throw new WriteRefusal("reconcile_target_duplicate", 3, duplicated);
  const vacated = new Set(plans.filter(([a]) => a === "move" || a === "delete").map(([, src]) => src)); // prettier-ignore
  for (const [action, src, dst] of plans) {
    const moving = byPath.get(src);
    const owner = dst ? byPath.get(dst) : undefined;
    if (action === "move" && moving && owner && owner !== moving && !vacated.has(dst!))
      throw new WriteRefusal("reconcile_target_owned", 3, { path: dst, owner: owner.record["artifact"]["id"] }); // prettier-ignore
  }
  const receipt = { idempotency_key: payload.idempotency_key, payload_digest: digestOf(payload) };
  const results: Record<string, unknown>[] = [];
  const updates: Intent["updates"] = [];
  for (const [action, src, dst, op] of plans) {
    if (action === "move") {
      const att = byPath.get(src);
      const [owner, declared] = nativeIdentity(checked(root, dst!));
      if (att) {
        const record = structuredClone(att.record);
        record["artifact"]["path"] = dst;
        record["revision"] += 1;
        record["recorded_at"] = nowIso();
        record["receipt"] = receipt;
        updates.push({ record, expected: att.digest });
        results.push({ op: "move", from: src, to: dst, identity: record["artifact"]["id"], result: "attachment_path_updated" }); // prettier-ignore
      } else if (attachments.some((a) => a.record["artifact"]["path"] === dst))
        results.push({ op: "move", from: src, to: dst, result: "already_reconciled" });
      else if ((owner === "native" || owner === "frontmatter") && declared)
        results.push({ op: "move", from: src, to: dst, identity: declared, result: "identity_preserved_by_document_id" }); // prettier-ignore
      else
        results.push({ op: "move", from: src, to: dst, result: "technical_identity_changed", note: "arquivo sem identidade registrada; registre attachment se precisar de identidade estável" }); // prettier-ignore
    } else if (action === "copy") {
      const copyOp = op as Extract<ReconcileOp, { op: "copy" }>;
      const [owner, declared] = nativeIdentity(checked(root, dst!));
      const [, srcDeclared] = nativeIdentity(checked(root, src));
      const att = byPath.get(src);
      if ((owner === "native" || owner === "frontmatter") && declared && declared === srcDeclared) {
        results.push({ op: "copy", from: src, to: dst, result: "conflict_duplicate_id", action: `edite o id em ${dst}; cópias não compartilham identidade` }); // prettier-ignore
        continue;
      }
      if (att && (copyOp.new_id || copyOp.link_origin)) {
        const newId = copyOp.new_id || randomUUID();
        const relations = copyOp.link_origin ? [{ key: "copied-from", type: "references", target: { artifact: { id: att.record["artifact"]["id"] } } }] : []; // prettier-ignore
        const metadata = Object.fromEntries(Object.entries(att.record["metadata"] as Record<string, unknown>).filter(([k]) => k !== "relations")); // prettier-ignore
        const record = { schema_version: 1, artifact: { id: newId, path: dst }, metadata: { ...metadata, relations }, provenance: payload.provenance, receipt, revision: 1, recorded_at: nowIso() }; // prettier-ignore
        if (existsSync(containedPath(root, attachmentRel(newId)))) throw new WriteRefusal("duplicate_id", 3, { id: newId }); // prettier-ignore
        updates.push({ record, expected: null });
        results.push({ op: "copy", from: src, to: dst, identity: newId, result: "new_identity_recorded" }); // prettier-ignore
      } else results.push({ op: "copy", from: src, to: dst, result: "new_technical_identity" });
    } else {
      const att = byPath.get(src);
      if (att) {
        const record = structuredClone(att.record);
        record["artifact"]["path"] = null;
        record["metadata"]["lifecycle"] = "archived";
        record["revision"] += 1;
        record["recorded_at"] = nowIso();
        record["receipt"] = receipt;
        updates.push({ record, expected: att.digest });
        results.push({ op: "delete", path: src, identity: record["artifact"]["id"], result: "archived_absent", note: "reviews e evidências preservadas" }); // prettier-ignore
      } else results.push({ op: "delete", path: src, result: "absence_detected_by_sync" });
    }
  }
  if (results.some((r) => String(r["result"]).startsWith("conflict")))
    throw new WriteRefusal("reconcile_conflict", 3, results);
  const state: Intent = { schema_version: 1, operation: "reconcile", payload_digest: digestOf(payload), updates, result: results, ...(checks.length ? { checks } : {}) }; // prettier-ignore
  const wrote = applyIntent(root, rel, state);
  return { results, record_path: rel, resumed: false, wrote, textual_references_to_update: affected(root, results) }; // prettier-ignore
}

/** The relations (and links) whose written target is an old path. */
function affected(root: string, results: Record<string, unknown>[]): Record<string, unknown>[] {
  const paths = new Set(results.map((r) => (r["op"] === "move" ? r["from"] : r["op"] === "delete" ? r["path"] : null)).filter((p): p is string => typeof p === "string")); // prettier-ignore
  if (!paths.size) return [];
  const graph = new LocalGraph(root);
  const out: Record<string, unknown>[] = [];
  for (const edge of graph.edges.values()) {
    const art = edge.declaration.target?.["artifact"];
    const target = isRecord(art) ? art["path"] : undefined;
    if (typeof target === "string" && paths.has(target))
      out.push({ edge: edge.fact.edge_id, type: edge.fact.type, source: edge.source_id, source_path: graph.node(edge.source_id)?.path ?? null, old_target: target, resolution: edge.resolution }); // prettier-ignore
  }
  return out.slice(0, 200);
}
