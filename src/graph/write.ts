// The writes of `remotra review` and `remotra graph` (graph engine 2.2.0): the review (with the diff-basis problems), the
// change since the last review (the measure only, never the text: what changed and whether the diff is available),
// erasing the copy of an excerpt, the garbage collection, the baseline and the re-addressing. Nothing here computes
// review state.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { removeInside } from "../inside.ts";
import { aliasCode, canonicalJson, foldKey, isRecord, linesText, sha256Hex, spanText, stripAnchorLines } from "./markdown.ts"; // prettier-ignore
import { markersFor } from "./profiles.ts";
import {
  type Actor,
  baselineOf,
  buildReviewRecord,
  containedPath,
  digestOf,
  erasedDigests,
  findOperation,
  guardedWrite,
  NORMALIZATION_PROFILE,
  nowIso,
  operationRel,
  readAllReviews,
  readReview,
  readSnapshot,
  reviewPath,
  reviewRel,
  SNAPSHOT_FILE_RE,
  snapshotRel,
  WriteRefusal,
  writeOperation,
} from "./records.ts";
import { type EdgeCurrent, type LocalEdge, LocalGraph } from "./resolve.ts";
import { unifiedDiff } from "./udiff.ts";

export const BASELINE_ACTOR: Actor = { kind: "operator", name: "graph baseline" };
export const BASELINE_REASON = "linha de base da migração";
const LEGACY_NORMALIZATION_PROFILE = "cd2-md-v1";

export type EdgeRef = string | { declared_by: string; key: string };

const recordDigest = (record: Record<string, unknown> | null): string | null => (record ? digestOf(record) : null); // prettier-ignore
const end = (
  record: Record<string, unknown>,
  name: "source" | "target",
): Record<string, unknown> => (isRecord(record[name]) ? record[name] : {});

function findEdge(graph: LocalGraph, ref: EdgeRef): LocalEdge {
  const edge = graph.find(ref);
  if (!edge) throw new WriteRefusal("edge_not_found", 1);
  return edge;
}

/** What the review checks (the `expected` of the `inspect --edge` model) and the key that identifies it. */
export function reviewExpectation(
  edgeId: string,
  current: EdgeCurrent,
  existing: Record<string, unknown> | null,
) {
  // prettier-ignore
  const expected = {
    definition_digest: current.definition_digest,
    source_digest: current.source_digest,
    target_digest: current.target_digest,
    context_digest: digestOf(current.context),
  };
  const key = `review-${digestOf([edgeId, expected, recordDigest(existing)]).slice(0, 32)}`;
  return { expected, key };
}

// ---------------------------------------------------------------------------------------- the change (--diff)

export interface EndChange {
  end: "source" | "target";
  from_digest: string | null;
  to_digest: string | null;
  changed: boolean;
  diff_available: boolean;
  reason: string | null;
  truncated: boolean;
  lines_added: number;
  lines_removed: number;
}

/** Per end, the change since the review, from the snapshot; the measure only, never the text. */
function endChanges(
  graph: LocalGraph,
  record: Record<string, unknown>,
  current: EdgeCurrent,
): { changes: EndChange[]; diffs: Map<string, string> } {
  // prettier-ignore
  const erased = erasedDigests(graph.root);
  const changes: EndChange[] = [];
  const diffs = new Map<string, string>();
  for (const name of ["source", "target"] as const) {
    const recorded = (end(record, name)["digest"] as string | undefined) ?? null;
    const now = current[`${name}_digest`];
    const item: EndChange = { end: name, from_digest: recorded, to_digest: now, changed: recorded !== now, diff_available: true, reason: null, truncated: false, lines_added: 0, lines_removed: 0 }; // prettier-ignore
    if (recorded !== now) {
      if ((recorded && erased.has(recorded)) || end(record, name)["snapshot_reason"] === "erased")
        Object.assign(item, { diff_available: false, reason: "snapshot_erased" });
      else if (record["schema_version"] === 1)
        Object.assign(item, { diff_available: false, reason: "record_v1" }); // prettier-ignore
      else {
        const old = readSnapshot(graph.root, recorded);
        const text = current[`${name}_text`];
        if (old.text === null)
          Object.assign(item, { diff_available: false, reason: `snapshot_${old.reason}` }); // prettier-ignore
        else if (text === null)
          Object.assign(item, { diff_available: false, reason: `current_text_unavailable/${current[`${name}_text_reason`]}` }); // prettier-ignore
        else {
          const diff = unifiedDiff(old.text, text, name, recorded!, now!);
          diffs.set(name, diff.text);
          Object.assign(item, { truncated: diff.truncated, lines_added: diff.added, lines_removed: diff.removed }); // prettier-ignore
        }
      }
    }
    changes.push(item);
  }
  return { changes, diffs };
}

/** Why the change cannot be attested by diff; empty when it can. */
function diffProblems(
  graph: LocalGraph,
  existing: Record<string, unknown> | null,
  current: EdgeCurrent,
): { cause: string; end?: string }[] {
  // prettier-ignore
  if (!existing) return [{ cause: "no_previous_review" }];
  const problems: { cause: string; end?: string }[] = [];
  if (existing["definition_digest"] !== current.definition_digest) problems.push({ cause: "definition_changed" }); // prettier-ignore
  const { changes } = endChanges(graph, existing, current);
  for (const change of changes) {
    if (end(existing, change.end)["node_id"] !== current[`${change.end}_id`]) {
      problems.push({ end: change.end, cause: "node_changed" });
      continue;
    }
    if (!change.changed) continue;
    if (!change.diff_available) problems.push({ end: change.end, cause: change.reason! });
    else if (change.truncated) problems.push({ end: change.end, cause: "diff_truncated" });
  }
  if (!sameContext(existing, current.context)) problems.push({ cause: "context_changed" });
  return problems;
}

function sameContext(
  record: Record<string, unknown>,
  now: { node_id: string; digest: string }[],
): boolean {
  const recorded = new Map<unknown, unknown>();
  for (const c of Array.isArray(record["context"]) ? record["context"] : [])
    if (isRecord(c)) recorded.set(c["node_id"], c["digest"]);
  return recorded.size === now.length && now.every((c) => recorded.get(c.node_id) === c.digest);
}

export interface DiffView {
  edge_id: string;
  has_review: boolean;
  expect: string;
  basis_diff: boolean;
  ends: EndChange[];
  context_changed: boolean;
  /** The unified diff of each end (the file content): only for whoever asks for it, never in the terminal by default. */
  diffs: Map<string, string>;
}

/** `remotra review --diff`: what changed since the last review, and whether review by diff is valid. */
export function reviewDiff(root: string, ref: EdgeRef): DiffView {
  const graph = new LocalGraph(root);
  const edge = findEdge(graph, ref);
  const current = graph.current(edge);
  const existing = readReview(root, edge.fact.edge_id);
  const { key } = reviewExpectation(edge.fact.edge_id, current, existing);
  if (!existing)
    return { edge_id: edge.fact.edge_id, has_review: false, expect: key, basis_diff: false, ends: [], context_changed: false, diffs: new Map() }; // prettier-ignore
  const { changes, diffs } = endChanges(graph, existing, current);
  return {
    edge_id: edge.fact.edge_id, has_review: true, expect: key,
    basis_diff: diffProblems(graph, existing, current).length === 0,
    ends: changes, context_changed: !sameContext(existing, current.context), diffs,
  }; // prettier-ignore
}

// ---------------------------------------------------------------------------------------------- the review

export interface ReviewRequest {
  edge: EdgeRef;
  basis: "full" | "diff";
  reason: string;
  actor: Actor;
  /** The key of `--diff` (or of the earlier `--json`): the content has not changed since it was read. */
  expect?: string;
  evidenceRef?: string;
}

export interface ReviewReceipt {
  edge_id: string;
  record_digest: string;
  revision: number;
  idempotent: boolean;
  snapshot: { source: boolean; target: boolean };
}

/** Checks the ends, the context and the previous record, writes the copies and the v3 record. */
// oxlint-disable-next-line eslint/complexity -- 26, predates the rule; revisit when the function changes
export function review(root: string, request: ReviewRequest): ReviewReceipt {
  if (!request.reason.trim() || request.reason.length > 2000)
    throw new WriteRefusal("reason_invalid", 2);
  if (!/^[A-Za-z0-9][A-Za-z0-9._ :-]{0,199}$/.test(request.actor.name)) throw new WriteRefusal("actor_invalid", 2); // prettier-ignore
  const graph = new LocalGraph(root);
  const edge = findEdge(graph, request.edge);
  const edgeId = edge.fact.edge_id;
  const current = graph.current(edge);
  const existing = readReview(root, edgeId);
  const existingDigest = recordDigest(existing);
  const { expected, key } = reviewExpectation(edgeId, current, existing);
  if (edge.fact.origin === "extracted") throw new WriteRefusal("review_not_applicable", 1);
  if (edge.resolution !== "resolved") throw new WriteRefusal("review_unresolved_target", 1, { resolution: edge.resolution }); // prettier-ignore
  if (current.context_unresolved.length) throw new WriteRefusal("review_context_unresolved", 1, current.context_unresolved); // prettier-ignore
  if (current.source_digest === null || current.target_digest === null) throw new WriteRefusal("review_unreviewable", 1); // prettier-ignore
  if (edge.fact.type === "amends" && !taskChecked(graph, edge)) throw new WriteRefusal("amends_review_premature", 3); // prettier-ignore
  const payload: Record<string, unknown> = {
    api_version: 1, operation: "review", idempotency_key: key, edge_id: edgeId, expected,
    expected_record_digest: existingDigest, actor: request.actor, reason: request.reason, basis: request.basis,
  }; // prettier-ignore
  if (request.evidenceRef) payload["evidence_ref"] = request.evidenceRef;
  const receipt = isRecord(existing?.["receipt"]) ? existing["receipt"] : null;
  // the same request again (the same --expect key, which already became the recorded review): idempotent, like the engine
  if (existing && request.expect !== undefined && receipt?.["idempotency_key"] === request.expect) {
    const again = { ...payload, idempotency_key: request.expect, expected_record_digest: existing["previous_record_digest"] ?? null }; // prettier-ignore
    if (receipt["payload_digest"] !== digestOf(again))
      throw new WriteRefusal("idempotency_conflict", 3);
    return { edge_id: edgeId, record_digest: existingDigest!, revision: existing["revision"] as number, idempotent: true, snapshot: { source: end(existing, "source")["snapshot"] === true, target: end(existing, "target")["snapshot"] === true } }; // prettier-ignore
  }
  if (request.expect !== undefined && request.expect !== key) throw new WriteRefusal("content_changed", 3); // prettier-ignore
  const payloadDigest = digestOf(payload);
  if (request.basis === "diff") {
    const problems = diffProblems(graph, existing, current);
    if (problems.some((p) => p.cause === "snapshot_erased")) throw new WriteRefusal("diff_basis_unavailable", 1, problems); // prettier-ignore
    if (problems.length) throw new WriteRefusal("review_diff_unavailable", 1, problems);
  }
  const record = buildReviewRecord(root, edgeId, current, {
    basis: request.basis, actor: request.actor, reason: request.reason,
    receipt: { idempotency_key: key, payload_digest: payloadDigest }, existing,
  }); // prettier-ignore
  if (request.evidenceRef) record["evidence_ref"] = request.evidenceRef;
  guardedWrite(root, reviewRel(edgeId), existingDigest, record);
  return {
    edge_id: edgeId, record_digest: digestOf(record), revision: record["revision"] as number, idempotent: false,
    snapshot: { source: end(record, "source")["snapshot"] === true, target: end(record, "target")["snapshot"] === true }, // prettier-ignore
  }; // prettier-ignore
}

/** `amends` attests the change made: with the source task unchecked, the review would be a false attestation. */
function taskChecked(graph: LocalGraph, edge: LocalEdge): boolean {
  const node = graph.node(edge.source_id);
  if (!node?.unit || !node.path) return false;
  const ext = graph.facts.extractions.get(node.path);
  return ext?.doc.profile.some((i) => i.kind === "task" && i.key === node.unit!.key && i.checked) ?? false; // prettier-ignore
}

// --------------------------------------------------------------------------------- the addresses (resolver)

export interface Spot {
  node_id: string;
  cd1: string | null;
  cd2: string | null;
  cdl: string | null;
  quality: "explicit" | "fragile";
  line: number | null;
  path: string | null;
}

/** Resolves an address (`id`, `id#key`, path, `path#slug`, or the `target` object) the way the graph engine does. */
// oxlint-disable-next-line eslint/complexity -- 37, predates the rule; revisit when the function changes
export function resolveAddress(graph: LocalGraph, value: unknown): Spot | null {
  let ref: { id?: string; path?: string };
  let key: string | null;
  if (isRecord(value)) {
    const art = isRecord(value["artifact"]) ? value["artifact"] : {};
    ref = typeof art["id"] === "string" ? { id: art["id"] } : typeof art["path"] === "string" ? { path: art["path"] } : {}; // prettier-ignore
    const sel = isRecord(value["selector"]) ? value["selector"] : {};
    key = typeof sel["value"] === "string" ? sel["value"] : null;
  } else {
    const text = String(value);
    const at = text.indexOf("#");
    const doc = (at >= 0 ? text.slice(0, at) : text).trim();
    ref = doc.includes("/") || /\.(md|markdown)$/i.test(doc) ? { path: doc } : { id: doc };
    key = at >= 0 ? text.slice(at + 1).trim() : null;
  }
  let nodeId: string | null = null;
  if (ref.id !== undefined) {
    if (graph.facts.registered.has(ref.id)) nodeId = ref.id;
    else
      for (const profile of graph.facts.profiles.profiles) {
        const alias = profile.documents[ref.id];
        if (alias && graph.facts.registered.has(alias)) {
          nodeId = alias;
          break;
        }
      }
  } else if (ref.path !== undefined) nodeId = graph.facts.fileNode.get(ref.path) ?? null;
  const node = nodeId ? graph.node(nodeId) : null;
  if (!node) return null;
  const explicit = (id: string): Spot | null => {
    const n = graph.node(id);
    return n ? { node_id: n.id, cd1: n.cd1, cd2: n.cd2, cdl: n.cdl, quality: "explicit", line: null, path: n.path } : null; // prettier-ignore
  };
  if (key === null) return explicit(node.id);
  const profile = node.path ? graph.facts.profiles.reading(node.path) : null;
  for (const candidate of [key, aliasCode(key, profile?.codePrefixes ?? [])]) {
    const hit = explicit(`${node.artifact}#${candidate}`);
    if (hit) return hit;
  }
  const folded = foldKey(key);
  const members = (node.path && graph.facts.sets.get(node.path)) || [node.path];
  const hits = [];
  for (const path of members) {
    const ext = path ? graph.facts.extractions.get(path) : undefined;
    for (const h of ext?.doc.headings ?? [])
      if (h.slug === key || (folded && foldKey(h.slug) === folded)) hits.push({ path: path!, ext: ext!, h }); // prettier-ignore
  }
  if (hits.length !== 1) return null;
  const { path, ext, h } = hits[0]!;
  return {
    node_id: node.id, quality: "fragile", line: h.line + 1, path,
    cd1: `cd1:${sha256Hex(spanText(ext.doc, h.line, h.end))}`,
    cd2: `cd2:${sha256Hex(linesText(ext.doc.normLines.slice(h.line, h.end)))}`,
    cdl: null,
  }; // prettier-ignore
}

// ----------------------------------------------------------------------------------------- erasing the copy

export interface EraseResult {
  address: string;
  node_id: string;
  digests: string[];
  edges: string[];
  also_cited_by: string[];
  files: string[];
  applied: boolean;
  nothing: boolean;
}

/** Without `apply`, only the plan; with it, records the operation (never the text) and removes the copies. */
// oxlint-disable-next-line eslint/complexity -- 27, predates the rule; revisit when the function changes
export function eraseCopy(
  root: string,
  address: string,
  options: { digest?: string; reason?: string; key?: string; apply: boolean },
): EraseResult {
  // prettier-ignore
  if (options.digest !== undefined && !/^cd1:[0-9a-f]{64}$/.test(options.digest)) throw new WriteRefusal("payload_invalid", 1); // prettier-ignore
  const graph = new LocalGraph(root);
  const hit = resolveAddress(graph, address);
  if (!hit || hit.quality !== "explicit") throw new WriteRefusal("node_not_found", 1);
  const nodeId = hit.node_id;
  const digests = new Map<string, Set<string>>();
  const citedBy = new Map<string, Set<unknown>>();
  for (const [edgeId, record] of readAllReviews(root))
    for (const name of ["source", "target"] as const) {
      const ref = end(record, name);
      const d = ref["digest"];
      if (typeof d !== "string" || !/^cd1:[0-9a-f]{64}$/.test(d)) continue;
      citedBy.set(d, new Set([...(citedBy.get(d) ?? []), ref["node_id"]]));
      if (ref["node_id"] === nodeId && (options.digest === undefined || d === options.digest))
        digests.set(d, new Set([...(digests.get(d) ?? []), edgeId]));
    }
  const present: string[] = [];
  const unsafe: string[] = [];
  for (const d of [...digests.keys()].toSorted()) {
    const rel = snapshotRel(d);
    const path = join(root, rel);
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) unsafe.push(rel);
    else present.push(d);
  }
  if (unsafe.length) throw new WriteRefusal("snapshot_path_unsafe", 3, unsafe);
  const edges = [...new Set(present.flatMap((d) => [...digests.get(d)!]))].toSorted();
  const also = [...new Set(present.flatMap((d) => [...(citedBy.get(d) ?? [])]))].filter((n): n is string => typeof n === "string" && n !== nodeId).toSorted(); // prettier-ignore
  const result: EraseResult = { address, node_id: nodeId, digests: present, edges, also_cited_by: also, files: present.map(snapshotRel), applied: false, nothing: present.length === 0 }; // prettier-ignore
  if (!present.length || !options.apply) return result;
  const key = options.key ?? `erase-${digestOf([nodeId, present]).slice(0, 40)}`;
  const payload = { operation: "snapshot_erase", idempotency_key: key, address, digests: present };
  if (findOperation(root, "snapshot_erase", key, payload) === null)
    writeOperation(root, "snapshot_erase", payload, {
      address, node_id: nodeId, digests: present, edges, actor: { kind: "operator", name: "graph snapshots erase" },
      at: nowIso(), reason: options.reason ?? null,
    }); // prettier-ignore
  for (const d of present) {
    const path = containedPath(root, snapshotRel(d));
    if (lstatSync(path).isFile()) removeInside(root, snapshotRel(d));
  }
  return { ...result, applied: true };
}

// ----------------------------------------------------------------------------------- the garbage collection

export interface GcResult {
  present: number;
  unreferenced: string[];
  erased: string[];
  missing: string[];
  unreadable_reviews: string[];
  removed: string[];
}

/** The copies that no review cites; an unreadable review blocks the removal. */
// oxlint-disable-next-line eslint/complexity -- 24, predates the rule; revisit when the function changes
export function collectSnapshots(root: string, apply: boolean): GcResult {
  const refs = new Set<string>();
  const unreadable: string[] = [];
  const reviewsDir = join(root, "graph/records/reviews");
  if (existsSync(reviewsDir))
    for (const name of readdirSync(reviewsDir).toSorted()) {
      if (!name.endsWith(".json")) continue;
      const rel = `graph/records/reviews/${name}`;
      const path = join(root, rel);
      if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) {
        unreadable.push(rel);
        continue;
      }
      let text: string;
      try {
        text = new TextDecoder().decode(readFileSync(path));
      } catch {
        unreadable.push(rel);
        continue;
      }
      let data: unknown = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      if (isRecord(data))
        for (const name2 of ["source", "target"] as const) {
          const d = end(data, name2)["digest"];
          if (typeof d === "string" && /^cd1:[0-9a-f]{64}$/.test(d)) refs.add(d);
        }
      else for (const m of text.matchAll(/cd1:[0-9a-f]{64}/g)) refs.add(m[0]);
    }
  const folder = join(root, "graph/records/snapshots");
  const unreferenced: string[] = [];
  const presentDigests = new Set<string>();
  if (existsSync(folder) && !lstatSync(folder).isSymbolicLink())
    for (const name of readdirSync(folder).toSorted()) {
      const match = SNAPSHOT_FILE_RE.exec(name);
      const stat = lstatSync(join(folder, name));
      if (!match || stat.isSymbolicLink() || !stat.isFile()) continue;
      presentDigests.add(`cd1:${match[1]}`);
      if (!refs.has(`cd1:${match[1]}`)) unreferenced.push(`graph/records/snapshots/${name}`);
    }
  const erased = erasedDigests(root);
  const absent = [...refs].filter((d) => !presentDigests.has(d)).toSorted();
  const result: GcResult = { present: presentDigests.size, unreferenced, erased: absent.filter((d) => erased.has(d)), missing: absent.filter((d) => !erased.has(d)), unreadable_reviews: unreadable, removed: [] }; // prettier-ignore
  if (!apply) return result;
  if (unreadable.length) throw new WriteRefusal("snapshots_gc_blocked", 3, unreadable.slice(0, 20));
  for (const rel of unreferenced) {
    const path = containedPath(root, rel);
    if (lstatSync(path).isFile()) {
      removeInside(root, rel);
      result.removed.push(rel);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------- the baseline

export interface BaselineItem {
  edge_id: string;
  declared_by: string;
  key: string;
  type: string;
  source_id: string;
  target_id: string | null;
}

export interface BaselineResult {
  stage: string;
  applied: boolean;
  idempotent: boolean;
  edges: BaselineItem[];
  refused: { declared_by: string; key: string; reason: string }[];
  written: string[];
  record_path: string | null;
}

/** The baseline of a stage: the declared relations that are resolved and have no review, whose declarer is read by the
 * stage's profile and whose two ends are approved. Once per stage. Never writes over a review record (a reviewed
 * relation keeps its review). The migration `init` calls it. */
// oxlint-disable-next-line eslint/complexity -- 31, predates the rule; revisit when the function changes
export function baselineStage(
  root: string,
  stage: string,
  options: { only?: { declared_by: string; key: string }[]; key?: string; apply: boolean; graph?: LocalGraph }, // prettier-ignore
): BaselineResult {
  const graph = options.graph ?? new LocalGraph(root);
  if (!graph.hasStage(stage)) throw new WriteRefusal("profile_missing", 2);
  const explicit = options.key !== undefined;
  const key = options.key ?? `baseline-${stage}-${nowIso().replaceAll(":", "").replaceAll("-", "").slice(0, 15)}-${process.pid}`; // prettier-ignore
  const only = options.only;
  const payload = {
    operation: "baseline", idempotency_key: key, stage,
    only: only ? only.map((o) => [o.declared_by, o.key]).toSorted((a, b) => cmp(canonicalJson(a), canonicalJson(b))) : null, // prettier-ignore
  }; // prettier-ignore
  const done = baselineOf(root, stage);
  if (done) {
    const [rel, record] = done;
    if (explicit && record["idempotency_key"] === key && record["payload_digest"] === digestOf(payload))
      return { stage, applied: options.apply, idempotent: true, edges: [], refused: [], written: (record["edges"] as string[]) ?? [], record_path: rel }; // prettier-ignore
    throw new WriteRefusal("baseline_exists", 3, { path: rel });
  }
  const wanted = only ? new Set(only.map((o) => `${o.declared_by}\u0000${o.key}`)) : null;
  const seen = new Set<string>();
  const eligible: LocalEdge[] = [];
  const refused: BaselineResult["refused"] = [];
  const reviews = readAllReviews(root);
  const ordered = [...graph.edges.values()].toSorted((a, b) => cmp(a.fact.declared_by, b.fact.declared_by) || cmp(a.fact.key, b.fact.key)); // prettier-ignore
  for (const edge of ordered) {
    const pair = `${edge.fact.declared_by}\u0000${edge.fact.key}`;
    if (wanted && !wanted.has(pair)) continue;
    const refuse = (reason: string) => refused.push({ declared_by: edge.fact.declared_by, key: edge.fact.key, reason }); // prettier-ignore
    if (!graph.stageReads(stage, edge.fact.declared_by)) {
      if (wanted) {
        seen.add(pair);
        refuse("outside_stage");
      }
      continue;
    }
    seen.add(pair);
    let reason: string | null = null;
    if (edge.fact.origin === "extracted") reason = "not_declared";
    else if (edge.resolution !== "resolved" || !edge.target_id) reason = "unresolved";
    else if (reviews.has(edge.fact.edge_id) || existsSync(reviewPath(root, edge.fact.edge_id)))
      reason = "already_reviewed"; // prettier-ignore
    else if (edge.fact.type === "amends") reason = "amends_not_applied";
    else if (!(graph.approved(edge.source_id) && graph.approved(edge.target_id)))
      reason = "not_approved";
    if (reason === null) eligible.push(edge);
    else if (wanted) refuse(reason);
  }
  if (wanted)
    for (const pair of [...wanted].filter((p) => !seen.has(p)).toSorted()) {
      const [declared_by, k] = pair.split("\u0000") as [string, string];
      refused.push({ declared_by, key: k, reason: "not_found" });
    }
  const edges = eligible.map((e) => ({ edge_id: e.fact.edge_id, declared_by: e.fact.declared_by, key: e.fact.key, type: e.fact.type, source_id: e.source_id, target_id: e.target_id })); // prettier-ignore
  if (!options.apply) return { stage, applied: false, idempotent: false, edges, refused, written: [], record_path: null }; // prettier-ignore
  const currents = eligible.map((e) => [e.fact.edge_id, graph.current(e)] as const);
  const receipt = { idempotency_key: key, payload_digest: digestOf(payload) };
  const written: string[] = [];
  for (const [edgeId, current] of currents) {
    const path = reviewPath(root, edgeId);
    if (existsSync(path)) continue; // a review arrived later: the baseline never overwrites a review
    const record = buildReviewRecord(root, edgeId, current, { basis: "baseline", actor: BASELINE_ACTOR, reason: BASELINE_REASON, receipt, existing: null }); // prettier-ignore
    guardedWrite(root, reviewRel(edgeId), null, record);
    written.push(edgeId);
  }
  const [rel] = writeOperation(root, "baseline", payload, {
    stage,
    edges: written,
    actor: BASELINE_ACTOR,
  });
  return { stage, applied: true, idempotent: false, edges, refused, written, record_path: rel };
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------- the re-addressing

export interface ReaddressChange {
  declared_by: string;
  key: string;
  from: unknown;
  to: unknown;
}

export interface ReaddressItem extends ReaddressChange {
  result: string;
  detail?: string;
  edge_id?: string;
  new_edge_id?: string;
  to_node?: string;
  record_digest?: string;
}

/** The recorded digest of an end matches the current one, without the legacy digest of the anchor lines (which the CLI
 * does not compute): equal; the copy without the anchor lines in a v1 or v2 record; the cut by `cd2` or by links. */
// oxlint-disable-next-line eslint/complexity -- 28, predates the rule; revisit when the function changes
function endConfers(
  graph: LocalGraph,
  rec: Record<string, unknown>,
  version: number,
  normalization: unknown,
  spot: {
    cd1: string | null;
    cd2: string | null;
    cdl: string | null;
    path: string | null;
    legacy?: string | null;
  },
): boolean {
  // prettier-ignore
  const recorded = rec["digest"];
  if (recorded && recorded === spot.cd1) return true;
  if (version <= 2 && spot.legacy && recorded === spot.legacy) return true;
  if (
    version <= 2 &&
    typeof recorded === "string" &&
    spot.cd1 &&
    !erasedDigests(graph.root).has(recorded)
  ) {
    const { text } = readSnapshot(graph.root, recorded);
    if (text !== null) {
      const profile = spot.path ? graph.facts.profiles.reading(spot.path) : null;
      const rel = spot.path ? graph.facts.profiles.rel(spot.path) : null;
      const body = stripAnchorLines(text, profile && rel !== null ? markersFor(profile, rel) : []);
      if (body !== null && `cd1:${sha256Hex(body)}` === spot.cd1) return true;
    }
  }
  const recCd2 = rec["normalized_digest"];
  if (version >= 2 && recCd2) {
    if (normalization === NORMALIZATION_PROFILE && spot.cd2 && recCd2 === spot.cd2) return true;
    if (normalization === LEGACY_NORMALIZATION_PROFILE && recCd2 === spot.cd2) return true;
  }
  if (
    version >= 3 &&
    rec["link_normalized_digest"] &&
    spot.cdl &&
    normalization === NORMALIZATION_PROFILE
  )
    return rec["link_normalized_digest"] === spot.cdl;
  return false;
}

// oxlint-disable-next-line eslint/complexity -- 27, predates the rule; revisit when the function changes
function readdressCheck(
  graph: LocalGraph,
  change: ReaddressChange,
  after: boolean,
): ReaddressItem & { localEdge?: LocalEdge; previousRecord?: Record<string, unknown> } {
  // prettier-ignore
  const out: ReaddressItem = { declared_by: change.declared_by, key: change.key, from: change.from, to: change.to, result: "ok" }; // prettier-ignore
  const oldEdge = graph.find({ declared_by: change.declared_by, key: change.key });
  const oldId = graph.edgeIdFor(change.declared_by, change.key);
  const to = resolveAddress(graph, change.to);
  if (!to)
    return { ...out, result: "readdress_unresolved", detail: "o alvo novo (to) não resolve" };
  if (!after) {
    const from = resolveAddress(graph, change.from);
    if (!from)
      return {
        ...out,
        result: "readdress_unresolved",
        detail: "o alvo de hoje (from) não resolve",
      };
    const same = (from.node_id === to.node_id && from.quality === to.quality && from.line === to.line) || (!!from.cd1 && from.cd1 === to.cd1); // prettier-ignore
    if (!same) return { ...out, result: "readdress_target_differs", detail: `from cai em ${from.node_id} e to em ${to.node_id}, com conteúdo diferente` }; // prettier-ignore
  }
  const previous = readReview(graph.root, oldId);
  let edge = oldEdge;
  if (after && (!edge || edge.target_id !== to.node_id)) {
    const prevSource = previous ? end(previous, "source")["node_id"] : (edge?.source_id ?? null);
    let candidates = [...graph.edges.values()].filter((e) => e.fact.declared_by === change.declared_by && e.target_id === to.node_id && e.resolution === "resolved" && (prevSource === null || e.source_id === prevSource)); // prettier-ignore
    if (edge) candidates = candidates.filter((e) => e.fact.type === edge!.fact.type).length ? candidates.filter((e) => e.fact.type === edge!.fact.type) : candidates; // prettier-ignore
    if (candidates.length !== 1) return { ...out, result: "readdress_unresolved", detail: "a relação não aponta to depois da edição (ou há mais de uma candidata)" }; // prettier-ignore
    edge = candidates[0]!;
  }
  if (!edge) return { ...out, result: "readdress_unresolved", detail: "a relação não existe" };
  if (!previous)
    return { ...out, result: "readdress_review_not_current", detail: "a relação não tem revisão" };
  const version = typeof previous["schema_version"] === "number" ? previous["schema_version"] : 1;
  const normalization = previous["normalization"];
  if (end(previous, "source")["node_id"] !== edge.source_id) return { ...out, result: "readdress_review_not_current", detail: "a origem da revisão é outra" }; // prettier-ignore
  const source = graph.node(edge.source_id)!;
  if (!endConfers(graph, end(previous, "source"), version, normalization, { ...source, legacy: graph.legacyOf(source.id) })) return { ...out, result: "readdress_review_not_current", detail: "a origem mudou desde a revisão" }; // prettier-ignore
  const toNode = graph.node(to.node_id)!;
  const toCdl = to.quality === "fragile" ? graph.headingLink(to.path!, to.line!) : toNode.cdl;
  if (!endConfers(graph, end(previous, "target"), version, normalization, { cd1: to.cd1, cd2: to.cd2, cdl: toCdl, path: to.path, legacy: to.quality === "fragile" ? graph.legacyHeading(to.path!, to.line!) : graph.legacyOf(to.node_id) })) // prettier-ignore
    return { ...out, result: "readdress_review_not_current", detail: "o trecho de to não é o revisado (o conteúdo mudou desde a revisão)" }; // prettier-ignore
  const ctx = graph.contextOf(edge.fact.type, to.node_id);
  if (!sameContext(previous, ctx)) return { ...out, result: "readdress_review_not_current", detail: "o contexto mudou desde a revisão" }; // prettier-ignore
  return { ...out, result: "ok", edge_id: oldId, new_edge_id: edge.fact.edge_id, to_node: to.node_id, localEdge: edge, previousRecord: previous }; // prettier-ignore
}

const publicItem = (item: object): ReaddressItem =>
  Object.fromEntries(
    Object.entries(item).filter(([k]) => k !== "localEdge" && k !== "previousRecord"),
  ) as unknown as ReaddressItem;

export interface ReaddressResult {
  applied: boolean;
  idempotent: boolean;
  results: ReaddressItem[];
  record_path: string | null;
  ok: boolean;
}

/** The plan (before editing the declaration) and the application (after), with the review carried over
 * (`basis: carried`) and the previous one preserved as history. Refuses on a change: nothing is written (code 1). */
export function readdress(
  root: string,
  payload: { idempotency_key: string; changes: ReaddressChange[]; actor?: Actor },
  apply: boolean,
): ReaddressResult {
  // prettier-ignore
  const full = { operation: "readdress", ...payload };
  const key = payload.idempotency_key;
  if (apply) {
    const found = findOperation(root, "readdress", key, full);
    if (found) return { applied: true, idempotent: true, results: (found["results"] as ReaddressItem[]) ?? [], record_path: operationRel("readdress", key), ok: true }; // prettier-ignore
  }
  const graph = new LocalGraph(root);
  const checked = payload.changes.map((c) => readdressCheck(graph, c, apply));
  if (checked.some((c) => c.result !== "ok") || !apply)
    return { applied: false, idempotent: false, results: checked.map(publicItem), record_path: null, ok: checked.every((c) => c.result === "ok") }; // prettier-ignore
  const opRel = operationRel("readdress", key);
  const actor = payload.actor ?? { kind: "operator", name: "graph readdress" };
  const currents = checked.map((c) => [c, graph.current(c.localEdge!)] as const);
  for (const [c] of currents)
    if (c.new_edge_id !== c.edge_id && existsSync(reviewPath(root, c.new_edge_id!))) throw new WriteRefusal("readdress_review_exists", 3); // prettier-ignore
  const results: ReaddressItem[] = [];
  for (const [c, current] of currents) {
    const previous = c.previousRecord!;
    const existing = c.new_edge_id === c.edge_id ? previous : null;
    const record = buildReviewRecord(root, c.new_edge_id!, current, {
      basis: "carried", actor, reason: `re-endereçamento: ${canonicalJson(c.from)} -> ${canonicalJson(c.to)}`,
      receipt: { idempotency_key: key, payload_digest: digestOf(full) }, existing: previous,
      carriedFrom: { edge_id: c.edge_id!, record_digest: digestOf(previous), operation: opRel },
    }); // prettier-ignore
    record["revision"] = (typeof previous["revision"] === "number" ? previous["revision"] : 0) + 1;
    guardedWrite(root, reviewRel(c.new_edge_id!), recordDigest(existing), record);
    results.push({ ...publicItem(c), record_digest: digestOf(record) });
  }
  writeOperation(root, "readdress", full, { results, actor, edges: [...new Set(results.map((r) => r.new_edge_id!))].toSorted() }); // prettier-ignore
  return { applied: true, idempotent: false, results, record_path: opRel, ok: true };
}
