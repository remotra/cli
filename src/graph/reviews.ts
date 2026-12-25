// The review records in `graph/records/reviews/` (schema 1, 2 and 3 of engine 2.2.0), of which the batch carries only
// what the server compares: never the reason, the actor, the receipt, the evidence, the snapshot or a state. A schema 1
// or 2 record goes without the end digests: they carry the anchor line inside, and the CLI never sends a legacy digest;
// the server leaves the relation due.
// One criterion for the node id and `declared_by`: the CLI reads every review the engine accepts (the id is a string of
// 1 to 2,048 characters) and sends only the one the server accepts (the node id format); the other is left out, listed
// in `refused`, with a terminal warning, and does not bring down the batch.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "./markdown.ts";

const SHA = /^[0-9a-f]{64}$/;
const DIGEST = /^cd1:[0-9a-f]{64}$/;
const NORMALIZED = /^cd2:[0-9a-f]{64}$/;
const LINK = /^cdl:[0-9a-f]{64}$/;
/** The node id the server accepts: the same pattern and limit as the server's. */
export const NODE_ID =
  // oxlint-disable-next-line no-control-regex -- the control character is what is refused
  /^(?:[A-Za-z0-9][A-Za-z0-9._-]*|file:[a-z]+:[^\u0000-\u001f\u007f#]+)(?:#[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
export const NODE_ID_MAX_LENGTH = 1200;
/** The node id the engine accepts in a record (`reviewEnd.node_id`, `digestRef.node_id`, `declared_by`). */
const engineNode = (value: unknown): string | null =>
  typeof value === "string" && value.length >= 1 && value.length <= 2048 ? value : null;
export const sendableNode = (value: string): boolean =>
  value.length <= NODE_ID_MAX_LENGTH && NODE_ID.test(value);
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const BASES = new Set(["full", "diff", "baseline", "carried"]);
const NORMALIZATIONS = /^cd2-md-v[0-9]+$/;

export interface ReviewEnd {
  node_id: string;
  digest: string | null;
  normalized_digest: string | null;
  link_normalized_digest: string | null;
  snapshot: boolean;
}

export interface ReviewFact {
  edge_id: string;
  schema_version: 1 | 2 | 3;
  declared_by: string | null;
  basis: "full" | "diff" | "baseline" | "carried";
  definition_digest: string;
  normalization: string | null;
  source: ReviewEnd;
  target: ReviewEnd;
  context: { node_id: string; digest: string }[];
  carried_from: { edge_id: string; record_digest: string; operation: string | null } | null;
  recorded_at: string;
}

const pick = (value: unknown, pattern: RegExp): string | null =>
  typeof value === "string" && pattern.test(value) ? value : null;

function end(raw: unknown, legacy: boolean): ReviewEnd | null {
  if (!isRecord(raw)) return null;
  const node = engineNode(raw["node_id"]);
  if (node === null) return null;
  return {
    node_id: node,
    digest: legacy ? null : pick(raw["digest"], DIGEST),
    normalized_digest: legacy ? null : pick(raw["normalized_digest"], NORMALIZED),
    link_normalized_digest: legacy ? null : pick(raw["link_normalized_digest"], LINK),
    snapshot: raw["snapshot"] === true,
  };
}

/** A record read and reduced to the comparison fields, or `null` if it does not have the shape of an engine record. */
// oxlint-disable-next-line eslint/complexity -- 19, predates the rule; revisit when the function changes
export function reviewFact(raw: unknown): ReviewFact | null {
  if (!isRecord(raw)) return null;
  const version = raw["schema_version"];
  if (version !== 1 && version !== 2 && version !== 3) return null;
  const edge = pick(raw["edge_id"], SHA);
  const definition = pick(raw["definition_digest"], SHA);
  const recorded = pick(raw["recorded_at"], TIMESTAMP);
  const legacy = version !== 3;
  const source = end(raw["source"], legacy);
  const target = end(raw["target"], legacy);
  if (!edge || !definition || !recorded || !source || !target) return null;
  const basis = version === 1 ? "full" : raw["basis"];
  if (typeof basis !== "string" || !BASES.has(basis)) return null;
  const context =
    Array.isArray(raw["context"]) && !legacy
      ? raw["context"].flatMap((c) => {
          const node = isRecord(c) ? engineNode(c["node_id"]) : null;
          const digest = isRecord(c) ? pick(c["digest"], DIGEST) : null;
          return node && digest ? [{ node_id: node, digest }] : [];
        })
      : [];
  const carried = raw["carried_from"];
  return {
    edge_id: edge,
    schema_version: version,
    declared_by: version === 3 ? engineNode(raw["declared_by"]) : null,
    basis: basis as ReviewFact["basis"],
    definition_digest: definition,
    normalization: pick(raw["normalization"], NORMALIZATIONS),
    source,
    target,
    context,
    carried_from: isRecord(carried) && pick(carried["edge_id"], SHA) && pick(carried["record_digest"], SHA)
      ? { edge_id: carried["edge_id"] as string, record_digest: carried["record_digest"] as string, operation: pick(carried["operation"], IDENTIFIER) }
      : null,
    recorded_at: recorded,
  }; // prettier-ignore
}

/** The review the server accepts: each node id (the ends, the context and the declarer) in the node id format. */
export const sendableReview = (fact: ReviewFact): boolean =>
  [fact.source.node_id, fact.target.node_id, ...fact.context.map((c) => c.node_id)].every(sendableNode) &&
  (fact.declared_by === null || sendableNode(fact.declared_by)); // prettier-ignore

/** The records of `graph/records/reviews/<edge_id>.json`: `unreadable` is what does not have the shape of an engine
 * record, `refused` the engine record that the server would refuse; both are left out, and `remotra sync` lists them. */
export function readReviews(root: string): {
  reviews: ReviewFact[];
  unreadable: string[];
  refused: string[];
} {
  const folder = join(root, "graph", "records", "reviews");
  const reviews: ReviewFact[] = [];
  const unreadable: string[] = [];
  const refused: string[] = [];
  if (!existsSync(folder)) return { reviews, unreadable, refused };
  for (const name of readdirSync(folder).toSorted()) {
    if (!name.endsWith(".json")) continue;
    const path = join(folder, name);
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) continue;
    let fact: ReviewFact | null = null;
    try {
      fact = reviewFact(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      fact = null;
    }
    if (!fact || `${fact.edge_id}.json` !== name) unreadable.push(`graph/records/reviews/${name}`);
    else if (!sendableReview(fact)) refused.push(`graph/records/reviews/${name}`);
    else reviews.push(fact);
  }
  return { reviews, unreadable, refused };
}
