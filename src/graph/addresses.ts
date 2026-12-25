// The address inventory of graph engine 2.2.0 (`addresses --out`): the documents, the addressable units with their
// three digests and the declared relations with the resolved target. It is the `before` input of
// `remotra graph split` and the `inventory_digest` that the split record keeps. Warnings carry the code, the
// severity, the path and the entity; the engine's message and action, which the CLI does not reproduce, are `null`.
import { readFileSync } from "node:fs";
import { isRecord, sha256Hex, canonicalJson } from "./markdown.ts";
import { WriteRefusal } from "./records.ts";
import type { LocalGraph } from "./resolve.ts";

export const ADDRESSES_FORMAT = 1;
/** The engine version the CLI ports: the one the inventory declares. */
export const PORTED_ENGINE_VERSION = "2.7.0";
const INVENTORY_PRODUCERS = new Set(["declaration", "frontmatter-profile", "attachment", "declarations"]); // prettier-ignore
const ADDRESS_DIAGNOSTICS = new Set(["section_without_anchor", "anchor_duplicate", "id_duplicate", "id_missing", "relation_target_unresolved", "document_over_200kb", "id_pattern_mismatch", "anchor_pattern_mismatch", "code_form_invalid", "code_zero_variant", "duplicate_id", "declaration_conflict", "profile_invalid", "profile_overlap"]); // prettier-ignore

export interface InventoryUnit {
  address: string;
  document_id: string;
  kind: "document" | "section" | "code";
  key: string | null;
  path: string;
  line: number;
  end_line: number;
  digest: string | null;
  normalized_digest: string | null;
  link_normalized_digest: string | null;
  anchor: "explicit" | "code" | "none";
}

export interface Inventory {
  addresses_format: number;
  engine_version: string;
  profiles: { stage: string; profile_version: string }[];
  documents: { id: string | null; path: string; class: string | null; parts: string[] }[];
  units: InventoryUnit[];
  relations: {
    declared_by: string;
    key: string;
    type: string;
    origin: string;
    source: string;
    target: string | null;
    resolution: string;
    quality: "explicit" | "fragile" | null;
  }[];
  diagnostics: Record<string, unknown>[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The folder's inventory, or only one document's (`onlyId`). */
// oxlint-disable-next-line eslint/complexity -- 20, predates the rule; revisit when the function changes
export function buildInventory(graph: LocalGraph, onlyId: string | null = null): Inventory {
  const facts = graph.facts;
  if (onlyId !== null && !facts.registered.has(onlyId)) throw new WriteRefusal("node_not_found", 1, { id: onlyId }); // prettier-ignore
  const documents: Inventory["documents"] = [];
  const keep = new Set<string>();
  for (const doc of facts.documents) {
    const id = doc.id !== null && facts.registered.has(doc.id) ? doc.id : null;
    if (onlyId !== null && id !== onlyId) continue;
    documents.push({ id, path: doc.path, class: doc.class, parts: [...doc.parts] });
    if (id) keep.add(id);
  }
  const units: InventoryUnit[] = facts.units
    .filter((u) => keep.has(u.document_id))
    .map((u) => ({
      address: u.address, document_id: u.document_id, kind: u.kind, key: u.key, path: u.path, line: u.line,
      end_line: u.end_line, digest: u.digest, normalized_digest: u.normalized_digest,
      link_normalized_digest: u.link_normalized_digest,
      anchor: u.kind === "document" ? "none" : u.kind === "code" ? "code" : "explicit",
    })); // prettier-ignore
  const relations: Inventory["relations"] = [];
  for (const edge of graph.edges.values()) {
    const fact = edge.fact;
    if (!INVENTORY_PRODUCERS.has(fact.producer)) continue;
    if (onlyId !== null && fact.declared_by !== onlyId && graph.node(edge.source_id)?.artifact !== onlyId) continue; // prettier-ignore
    const resolved = edge.resolution === "resolved" && edge.target_id !== null;
    relations.push({
      declared_by: fact.declared_by, key: fact.key, type: fact.type, origin: fact.origin, source: edge.source_id,
      target: resolved ? edge.target_id : fact.target || null, resolution: edge.resolution,
      quality: edge.resolution === "resolved" ? edge.quality : null,
    }); // prettier-ignore
  }
  const paths = new Set([...documents.map((d) => d.path), ...documents.flatMap((d) => d.parts)]);
  const diagnostics = [...facts.diagnostics, ...graph.relationDiagnostics]
    .filter((d) => ADDRESS_DIAGNOSTICS.has(d.code))
    .filter((d) => onlyId === null || paths.has(d.path ?? "") || keep.has(d.entity ?? "") || (d.entity ?? "").startsWith(`${onlyId}#`)) // prettier-ignore
    .map((d) => ({ code: d.code, severity: d.severity, message: null, path: d.path, entity: d.entity, action: null })) // prettier-ignore
    .toSorted((a, b) => cmp(a.code, b.code) || (a.path === null ? (b.path === null ? 0 : -1) : b.path === null ? 1 : cmp(a.path, b.path))); // prettier-ignore
  return {
    addresses_format: ADDRESSES_FORMAT,
    engine_version: PORTED_ENGINE_VERSION,
    profiles: facts.profiles.profiles.map((p) => ({ stage: p.stage, profile_version: p.version })),
    documents: documents.toSorted((a, b) => cmp(a.path, b.path) || cmp(a.id ?? "", b.id ?? "")),
    units: units.toSorted((a, b) => cmp(a.address, b.address)),
    relations: relations.toSorted((a, b) => cmp(a.declared_by, b.declared_by) || cmp(a.key, b.key)),
    diagnostics,
  };
}

/** The digest of an inventory. */
export const inventoryDigest = (inventory: Inventory): string =>
  `sha256:${sha256Hex(canonicalJson(inventory))}`;

const UNIT_KEYS = ["address", "document_id", "kind", "key", "path", "line", "end_line", "digest", "normalized_digest", "link_normalized_digest", "anchor"]; // prettier-ignore
const TOP_KEYS = ["addresses_format", "engine_version", "profiles", "documents", "units", "relations", "diagnostics"]; // prettier-ignore

/** Reads an inventory written by `addresses --out` (by the engine or the CLI); an invalid one exits 2. */
export function readInventory(path: string): Inventory {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new WriteRefusal("addresses_invalid", 2, { path });
  }
  const ok =
    isRecord(data) &&
    data["addresses_format"] === ADDRESSES_FORMAT &&
    Object.keys(data).length === TOP_KEYS.length &&
    TOP_KEYS.every((k) => k in data) &&
    TOP_KEYS.slice(2).every((k) => Array.isArray(data[k])) &&
    (data["units"] as unknown[]).every(
      (u) =>
        isRecord(u) &&
        UNIT_KEYS.every((k) => k in u) &&
        typeof u["address"] === "string" &&
        typeof u["document_id"] === "string" &&
        ["document", "section", "code"].includes(u["kind"] as string),
    );
  if (!ok) throw new WriteRefusal("addresses_invalid", 2, { path });
  return data as unknown as Inventory;
}
