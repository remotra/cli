// The local resolution of each relation, for writing records (`remotra review`, `remotra graph`): a port of graph
// engine 2.2.0's target and selector resolution, current-state computation, end-text reading and `cdl`. Nothing here
// computes review state (`current`, `stale`): the resolution only checks the preconditions of the write and
// provides what the engine's record stores.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { computeFacts, type Extraction, type FolderFacts, readerFor } from "./facts.ts";
import {
  aliasCode,
  foldKey,
  HEAD_SEPARATOR,
  headCd1,
  isRecord,
  linkNormalizedSpans,
  linkNormalizedWhole,
  linesText,
  normalizeText,
  sha256Hex,
  spanText,
  wholeText,
} from "./markdown.ts";
import {
  computeRelations,
  type EdgeDeclaration,
  edgeIdentity,
  type RelationFact,
} from "./relations.ts";
import { withoutOuterLines } from "./strip.ts";

/** The version of each reader (the engine's): the record's `extraction_profile`. */
const READER_VERSION = { markdown: "markdown-v2", python: "python-imports-v1", text: "text-v1", binary: "binary-v1" }; // prettier-ignore
/** The kinds that call for context in a review (the engine's change-sensitive kinds). */
const CHANGE_SENSITIVE = new Set(["requires_reading", "derives_from", "depends_on", "implements", "verifies", "amends"]); // prettier-ignore
/** Cap on the text of an end (`TEXT_LIMIT`) and on the file read for it (`READ_LIMIT`). */
export const TEXT_LIMIT = 256 * 1024;
const READ_LIMIT = 8 * TEXT_LIMIT;

export interface GraphNode {
  id: string;
  /** The document the node belongs to (itself, for a document or file). */
  artifact: string;
  /** The node's file (the index, in a split document; the part, for a unit of it). */
  path: string | null;
  unit: { kind: string; key: string; idUnit: boolean; spans: [number, number][] } | null;
  cd1: string | null;
  cd2: string | null;
  cdl: string | null;
}

export type Resolution = "resolved" | "missing" | "ambiguous" | "external_unchecked" | "unreadable";

export interface EdgeLocator {
  path?: string;
  line?: number;
  located_by?: "heading_slug" | "heading_folded_slug";
  anchor?: string;
}

export interface LocalEdge {
  fact: RelationFact;
  declaration: EdgeDeclaration;
  resolution: Resolution;
  source_id: string;
  target_id: string | null;
  quality: "explicit" | "fragile";
  locator: EdgeLocator;
  target_digest: string | null;
  target_normalized: string | null;
}

/** The current state of a relation as the review, the `carried` and the baseline record it. */
export interface EdgeCurrent {
  origin: "declared" | "extracted";
  resolution: Resolution;
  declared_by: string;
  definition_digest: string;
  source_id: string;
  target_id: string | null;
  source_digest: string | null;
  target_digest: string | null;
  /** The file of each end (the section's, in the fragile layer): the working copy checks whether Git ignores it. */
  source_path: string | null;
  target_path: string | null;
  source_normalized_digest: string | null;
  target_normalized_digest: string | null;
  source_link_digest: string | null;
  target_link_digest: string | null;
  context: { node_id: string; digest: string }[];
  /** The target's required readings that do not resolve: a review cannot attest to them. */
  context_unresolved: string[];
  extraction_profile: string;
  source_text: string | null;
  target_text: string | null;
  source_text_reason: string;
  target_text_reason: string;
}

type Hit = Pick<LocalEdge, "resolution" | "target_id" | "quality" | "locator" | "target_digest" | "target_normalized">; // prettier-ignore

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const miss = (resolution: Resolution, target: string | null = null): Hit => ({
  resolution, target_id: target, quality: "explicit", locator: {}, target_digest: null, target_normalized: null,
}); // prettier-ignore

/** The text that the `cd1` of a text or code file hashes; `null` outside UTF-8. */
function textContent(data: Buffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    return withoutOuterLines(normalizeText(text));
  } catch {
    return null;
  }
}

export class LocalGraph {
  readonly root: string;
  readonly facts: FolderFacts;
  readonly relations: RelationFact[];
  /** The relations' warnings (a target that does not resolve, for example), for the address inventory. */
  readonly relationDiagnostics: FolderFacts["diagnostics"];
  readonly edges = new Map<string, LocalEdge>();
  private readonly nodes = new Map<string, GraphNode | null>();
  private readonly unitIndex = new Map<string, { ext: Extraction; unit: Extraction["units"][number] }>(); // prettier-ignore
  private readonly mainPath = new Map<string, string>();
  private readonly ambiguous = new Set<string>();
  private readonly declaredByFile = new Set<string>();
  private readonly bySource = new Map<string, LocalEdge[]>();

  // oxlint-disable-next-line eslint/complexity -- 26, predates the rule; revisit when the function changes
  constructor(root: string, facts: FolderFacts = computeFacts(root)) {
    this.root = root;
    this.facts = facts;
    for (const [path, node] of facts.fileNode) if (!this.mainPath.has(node)) this.mainPath.set(node, path); // prettier-ignore
    for (const path of facts.sets.keys()) this.mainPath.set(facts.fileNode.get(path)!, path);
    for (const [path, ext] of facts.extractions) {
      const rid = facts.fileNode.get(path);
      if (!rid) continue;
      for (const unit of ext.units) {
        const address = `${rid}#${unit.key}`;
        if (facts.allUnits.has(address) && !this.unitIndex.has(address)) this.unitIndex.set(address, { ext, unit }); // prettier-ignore
      }
    }
    for (const d of facts.diagnostics)
      if ((d.code === "anchor_duplicate" || d.code === "id_duplicate") && d.entity) this.ambiguous.add(d.entity); // prettier-ignore
    for (const file of facts.declarationFiles) for (const art of file.artifacts) this.declaredByFile.add(art.id); // prettier-ignore
    const declarations = new Map<string, EdgeDeclaration>();
    const { relations, diagnostics } = computeRelations(facts, facts.declarationFiles, (id, d) => declarations.set(id, d)); // prettier-ignore
    this.relations = relations;
    this.relationDiagnostics = diagnostics;
    for (const fact of relations) {
      const declaration = declarations.get(fact.edge_id)!;
      const sourceBase = fact.source;
      let hit: Hit =
        declaration.target === null ? miss("missing") : this.resolve(declaration, fact);
      let sourceId = sourceBase;
      if (declaration.inverted) {
        if (hit.resolution === "resolved" && hit.target_id) {
          sourceId = hit.target_id;
          const declarer = this.node(fact.declared_by);
          hit = { ...hit, target_id: fact.declared_by, target_digest: declarer?.cd1 ?? null, target_normalized: declarer?.cd2 ?? null }; // prettier-ignore
        } else hit = { ...hit, target_id: null };
      }
      const edge: LocalEdge = { fact, declaration, source_id: sourceId, ...hit };
      this.edges.set(fact.edge_id, edge);
      this.bySource.set(sourceId, [...(this.bySource.get(sourceId) ?? []), edge]);
    }
  }

  /** The node of an address (document, file without an identity, or unit), with the three digests. */
  node(id: string): GraphNode | null {
    if (this.nodes.has(id)) return this.nodes.get(id)!;
    const found = this.buildNode(id);
    this.nodes.set(id, found);
    return found;
  }

  private buildNode(id: string): GraphNode | null {
    const hash = id.indexOf("#", id.startsWith("file:") ? id.lastIndexOf("/") : 0);
    if (hash >= 0) {
      const entry = this.unitIndex.get(id);
      if (!entry) return null;
      const { ext, unit } = entry;
      const artifact = id.slice(0, hash);
      return {
        id, artifact, path: ext.path, cd1: unit.digest, cd2: unit.normalized,
        unit: { kind: unit.selectorKind, key: unit.key, idUnit: unit.idSource !== null, spans: unit.spans },
        cdl: linkNormalizedSpans(ext.doc, unit.spans, (d) => this.facts.linkToken(ext.path, d)),
      }; // prettier-ignore
    }
    const path = this.mainPath.get(id);
    if (path === undefined) return null;
    const unit = this.facts.units.find((u) => u.address === id && u.kind === "document");
    if (unit)
      return { id, artifact: id, path, unit: null, cd1: unit.digest, cd2: unit.normalized_digest, cdl: unit.link_normalized_digest }; // prettier-ignore
    const ext = this.facts.extractions.get(path);
    if (ext)
      return {
        id, artifact: id, path, unit: null, cd1: ext.digest, cd2: ext.normalized,
        cdl: linkNormalizedWhole(ext.doc, (d) => this.facts.linkToken(path, d), ext.drop),
      }; // prettier-ignore
    const entry = this.facts.files.get(path);
    if (!entry || entry.excluded) return { id, artifact: id, path, unit: null, cd1: null, cd2: null, cdl: null }; // prettier-ignore
    let data: Buffer;
    try {
      data = readFileSync(join(this.root, path));
    } catch {
      return { id, artifact: id, path, unit: null, cd1: null, cd2: null, cdl: null };
    }
    const text = readerFor(path) === "binary" ? null : textContent(data);
    return { id, artifact: id, path, unit: null, cd1: `cd1:${sha(text ?? data)}`, cd2: null, cdl: null }; // prettier-ignore
  }

  /** The target of a declaration: resolution, node, quality, locator and the excerpt's digests. */
  // oxlint-disable-next-line eslint/complexity -- 23, predates the rule; revisit when the function changes
  private resolve(declaration: EdgeDeclaration, fact: RelationFact): Hit {
    const target = declaration.target!;
    const art = (isRecord(target["artifact"]) ? target["artifact"] : {}) as Record<string, unknown>;
    const selector = isRecord(target["selector"]) ? (target["selector"] as { kind: string; value: unknown }) : null; // prettier-ignore
    let tid: string;
    let tpath: string | null;
    if (art["self"]) {
      tid = fact.declared_by;
      tpath = declaration.path;
    } else if (typeof art["id"] === "string") {
      if (!this.facts.registered.has(art["id"])) return miss("missing");
      tid = art["id"];
      tpath = this.mainPath.get(tid) ?? null;
      if (tpath === null) return miss("missing", tid);
    } else if (typeof art["path"] === "string") {
      let path = art["path"];
      if (!this.facts.fileNode.has(path)) {
        const candidates = [...this.facts.fileNode.keys()].filter((p) => p.normalize("NFC") === path.normalize("NFC")); // prettier-ignore
        if (candidates.length !== 1) return miss(candidates.length > 1 ? "ambiguous" : "missing");
        path = candidates[0]!;
      }
      tid = this.facts.fileNode.get(path)!;
      tpath = this.mainPath.get(tid) ?? path;
    } else if (typeof art["external_uri"] === "string")
      return miss("external_unchecked", `external:${art["external_uri"]}`); // prettier-ignore
    else return miss("missing");
    const node = this.node(tid);
    if (!selector) {
      if (!node) return miss("missing");
      return { resolution: "resolved", target_id: tid, quality: "explicit", locator: {}, target_digest: node.cd1, target_normalized: node.cd2 }; // prettier-ignore
    }
    // a number without quotes in the header is no key of a unit
    if (typeof selector.value !== "string") return miss("missing", tid);
    let { value } = selector as { value: string };
    const profile = tpath ? this.facts.profiles.reading(tpath) : null;
    if (profile && selector.kind === "anchor" && profile.codePrefixes.length) value = aliasCode(value, profile.codePrefixes); // prettier-ignore
    if (this.ambiguous.has(`${tid}#${value}`)) return miss("ambiguous", tid);
    const scope = (tpath && this.facts.sets.get(tpath)) || [tpath];
    return this.resolveSelector(
      tid,
      scope,
      selector.kind,
      value,
      fact.producer === "markdown-link",
    );
  }

  // oxlint-disable-next-line eslint/complexity -- 27, predates the rule; revisit when the function changes
  private resolveSelector(
    tid: string,
    scope: (string | null)[],
    kind: string,
    value: string,
    link: boolean,
  ): Hit {
    const ambiguous = miss("ambiguous", tid);
    const missing = miss("missing", tid);
    const members = scope.map((p) => ({ path: p, ext: p ? (this.facts.extractions.get(p) ?? null) : null })); // prettier-ignore
    const where = (p: string) => (p !== scope[0] ? { path: p } : {});
    const unit = (id: string): Hit => {
      const n = this.node(id)!;
      return { resolution: "resolved", target_id: id, quality: "explicit", locator: {}, target_digest: n.cd1, target_normalized: n.cd2 }; // prettier-ignore
    };
    if (kind === "anchor" && members.some((m) => m.ext?.doc.duplicateAnchors.has(value))) return ambiguous; // prettier-ignore
    const address = `${tid}#${value}`;
    const explicit = this.node(address);
    if (explicit?.unit && explicit.unit.kind === kind && !explicit.unit.idUnit)
      return unit(address);
    if (kind !== "anchor") return missing;
    const withExt = members.filter((m) => m.ext !== null) as { path: string; ext: Extraction }[];
    const aliases = new Set<string>();
    for (const { ext } of withExt) {
      const alias = ext.doc.anchorAliases.get(value);
      if (!alias) continue;
      if (ext.doc.duplicateAnchors.has(alias)) return ambiguous;
      if (this.node(`${tid}#${alias}`)) aliases.add(`${tid}#${alias}`);
    }
    if (aliases.size > 1) return ambiguous;
    if (aliases.size) return unit([...aliases][0]!);
    const invalid = withExt.filter(({ ext }) => ext.doc.anchors.has(value));
    if (invalid.length > 1) return ambiguous;
    if (invalid.length) {
      const { path, ext } = invalid[0]!;
      const anchor = ext.doc.anchors.get(value)!;
      return {
        resolution: "resolved", target_id: tid, quality: "fragile", locator: { ...where(path), anchor: value },
        target_digest: `cd1:${sha256Hex(spanText(ext.doc, anchor.line, anchor.end))}`,
        target_normalized: `cd2:${sha256Hex(linesText(ext.doc.normLines.slice(anchor.line, anchor.end)))}`,
      }; // prettier-ignore
    }
    const folded = foldKey(value);
    const headings: { path: string; ext: Extraction; h: Extraction["doc"]["headings"][number] }[] =
      [];
    for (const { path, ext } of withExt) {
      let candidates = ext.doc.headings.filter((h) => (link ? h.slug === value : h.slug === value || (folded && foldKey(h.slug) === folded))); // prettier-ignore
      if (link && !candidates.length) candidates = ext.doc.headings.filter((h) => folded && foldKey(h.slug) === folded); // prettier-ignore
      headings.push(...candidates.map((h) => ({ path, ext, h })));
    }
    if (headings.length > 1) return ambiguous;
    if (headings.length) {
      const { path, ext, h } = headings[0]!;
      return {
        resolution: "resolved", target_id: tid, quality: "fragile",
        locator: { ...where(path), located_by: h.slug === value ? "heading_slug" : "heading_folded_slug", line: h.line + 1 }, // prettier-ignore
        target_digest: `cd1:${sha256Hex(spanText(ext.doc, h.line, h.end))}`,
        target_normalized: `cd2:${sha256Hex(linesText(ext.doc.normLines.slice(h.line, h.end)))}`,
      }; // prettier-ignore
    }
    if (link) return missing;
    if (withExt.some(({ ext }) => ext.doc.duplicateIds.has(value))) return ambiguous;
    return explicit?.unit?.idUnit ? unit(address) : missing;
  }

  /** The relation by `edge_id`, or by the declarer and the key. */
  find(ref: string | { declared_by: string; key: string }): LocalEdge | null {
    if (typeof ref === "string") return this.edges.get(ref) ?? null;
    for (const edge of this.edges.values())
      if (edge.fact.declared_by === ref.declared_by && edge.fact.key === ref.key) return edge;
    return null;
  }

  /** The target's `cdl` (the heading excerpt, in the fragile layer). */
  private targetLink(edge: LocalEdge): string | null {
    const node = edge.target_id ? this.node(edge.target_id) : null;
    if (!node?.path || !/\.(md|markdown)$/i.test(node.path)) return null;
    if (edge.quality === "fragile" && edge.locator.located_by && !edge.declaration.inverted) {
      return this.headingLink(edge.locator.path ?? node.path, edge.locator.line!);
    }
    return node.cdl;
  }

  /** The context required of the target: the resolved required readings, with the digest. */
  context(edge: LocalEdge): {
    context: { node_id: string; digest: string }[];
    unresolved: string[];
  } {
    return this.contextFor(edge.fact.type, edge.target_id);
  }

  contextOf(type: string, targetId: string | null): { node_id: string; digest: string }[] {
    return this.contextFor(type, targetId).context;
  }

  private contextFor(
    type: string,
    targetId: string | null,
  ): { context: { node_id: string; digest: string }[]; unresolved: string[] } {
    // prettier-ignore
    if (!targetId || !CHANGE_SENSITIVE.has(type)) return { context: [], unresolved: [] };
    const target = this.node(targetId);
    const starts = new Set([targetId, target?.artifact ?? targetId]);
    const out = new Map<string, string>();
    const unresolved: string[] = [];
    for (const start of [...starts].toSorted())
      for (const e of this.bySource.get(start) ?? []) {
        if (e.fact.type !== "requires_reading" || !e.declaration.context) continue;
        if (e.resolution === "resolved" && e.target_digest !== null) {
          if (e.target_id && !starts.has(e.target_id)) out.set(e.target_id, e.target_digest);
        } else if (e.resolution !== "external_unchecked") unresolved.push(e.fact.edge_id);
      }
    const context = [...out].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([node_id, digest]) => ({ node_id, digest })); // prettier-ignore
    return { context, unresolved: unresolved.toSorted() };
  }

  /** The `cdl` of a heading's section (the fragile layer). */
  headingLink(path: string, line: number): string | null {
    const ext = this.facts.extractions.get(path);
    const h = ext?.doc.headings.find((x) => x.line + 1 === line);
    return ext && h ? linkNormalizedSpans(ext.doc, [[h.line, h.end]], (d) => this.facts.linkToken(path, d)) : null; // prettier-ignore
  }

  /** The legacy digest of an excerpt: the same text with the anchor lines, which v1 and v2 records stored;
   * `null` when the excerpt has no anchor line. */
  legacySpans(path: string, spans: [number, number][]): string | null {
    const doc = this.facts.extractions.get(path)?.doc;
    if (!doc || !spans.some(([s, e]) => [...doc.anchorLines.keys()].some((k) => s <= k && k < e)))
      return null;
    const line = (k: number) =>
      doc.digestLines[k] ?? (doc.anchorLines.has(k) ? doc.lines[k]! : null);
    const text = spans
      .map(([s, e]) => linesText(Array.from({ length: e - s }, (_, n) => line(s + n))))
      .join("\n");
    return `cd1:${sha256Hex(text)}`;
  }

  legacyHeading(path: string, line: number): string | null {
    const h = this.facts.extractions.get(path)?.doc.headings.find((x) => x.line + 1 === line);
    return h ? this.legacySpans(path, [[h.line, h.end]]) : null;
  }

  /** The legacy digest of a node: a unit by its excerpts; a single-file document by the whole body. */
  legacyOf(nodeId: string): string | null {
    const node = this.node(nodeId);
    if (!node?.path) return null;
    if (node.unit) return this.legacySpans(node.path, node.unit.spans);
    const ext = this.facts.extractions.get(node.path);
    if (!ext || this.facts.sets.has(node.path)) return null;
    const doc = ext.doc;
    if (![...doc.anchorLines.keys()].some((k) => k >= doc.bodyStart)) return null;
    const body = Array.from({ length: doc.lines.length - doc.bodyStart }, (_, n) => doc.digestLines[doc.bodyStart + n] ?? (doc.anchorLines.has(doc.bodyStart + n) ? doc.lines[doc.bodyStart + n]! : null)); // prettier-ignore
    return `cd1:${sha256Hex(headCd1(doc.frontmatter) + HEAD_SEPARATOR + linesText(body))}`;
  }

  edgeIdFor(declaredBy: string, key: string): string {
    return edgeIdentity(this.facts.config.project_id, declaredBy, key);
  }

  /** The checked text of an end, without the Git check (the working copy does it). */
  endText(edge: LocalEdge, end: "source" | "target"): { text: string | null; reason: string } {
    const nodeId = end === "source" ? edge.source_id : edge.target_id;
    const node = nodeId ? this.node(nodeId) : null;
    const digest = end === "source" ? node?.cd1 : edge.target_digest;
    if (!node?.path || typeof digest !== "string" || !digest.startsWith("cd1:")) return { text: null, reason: "not_text" }; // prettier-ignore
    let text: string | null;
    try {
      text = this.nodeText(edge, end, node);
    } catch (error) {
      if (error instanceof RangeError) return { text: null, reason: "too_large" };
      return { text: null, reason: "unreadable" };
    }
    if (text === null) return { text: null, reason: "not_text" };
    if (Buffer.byteLength(text, "utf8") > TEXT_LIMIT) return { text: null, reason: "too_large" };
    if (`cd1:${sha256Hex(text)}` !== digest) return { text: null, reason: "index_stale" };
    return { text, reason: "ok" };
  }

  private nodeText(edge: LocalEdge, end: "source" | "target", node: GraphNode): string | null {
    const size = (p: string) => {
      if (statSync(join(this.root, p)).size > READ_LIMIT) throw new RangeError(p);
    };
    if (end === "target" && edge.quality === "fragile" && !edge.declaration.inverted) {
      const path = edge.locator.path ?? node.path!;
      size(path);
      const ext = this.facts.extractions.get(path);
      if (!ext) return null;
      if (edge.locator.located_by) {
        const h = ext.doc.headings.find((x) => x.line + 1 === edge.locator.line);
        return h ? spanText(ext.doc, h.line, h.end) : null;
      }
      const anchor = edge.locator.anchor ? ext.doc.anchors.get(edge.locator.anchor) : undefined;
      return anchor ? spanText(ext.doc, anchor.line, anchor.end) : null;
    }
    size(node.path!);
    if (node.unit) {
      const ext = this.facts.extractions.get(node.path!);
      return ext ? node.unit.spans.map(([s, e]) => spanText(ext.doc, s, e)).join("\n") : null;
    }
    const reader = readerFor(node.path!);
    if (reader === "markdown") {
      const ext = this.facts.extractions.get(node.path!);
      return ext ? wholeText(ext.doc) : null;
    }
    if (reader === "binary") return null;
    return textContent(readFileSync(join(this.root, node.path!)));
  }

  /** The current state of a relation. */
  // oxlint-disable-next-line eslint/complexity -- 24, predates the rule; revisit when the function changes
  current(edge: LocalEdge): EdgeCurrent {
    const source = this.node(edge.source_id);
    const target = edge.target_id ? this.node(edge.target_id) : null;
    const { context, unresolved } = this.context(edge);
    const readers = new Set<string>();
    for (const p of [source?.path, target?.path])
      if (p && this.facts.files.has(p)) readers.add(READER_VERSION[readerFor(p)]);
    const reviewable = edge.fact.origin !== "extracted" && edge.resolution === "resolved";
    const src = reviewable ? this.endText(edge, "source") : { text: null, reason: "not_text" };
    const tgt = reviewable ? this.endText(edge, "target") : { text: null, reason: "not_text" };
    return {
      origin: edge.fact.origin, resolution: edge.resolution, declared_by: edge.fact.declared_by,
      definition_digest: edge.fact.definition_digest, source_id: edge.source_id, target_id: edge.target_id,
      source_digest: source?.cd1 ?? null, target_digest: edge.target_digest,
      source_path: source?.path ?? null, target_path: edge.locator.path ?? target?.path ?? null,
      source_normalized_digest: source?.cd2 ?? null, target_normalized_digest: edge.target_normalized,
      source_link_digest: reviewable ? (source?.cdl ?? null) : null,
      target_link_digest: reviewable ? this.targetLink(edge) : null,
      context, context_unresolved: unresolved,
      extraction_profile: [...readers].toSorted().join("+") || "none",
      source_text: src.text, target_text: tgt.text, source_text_reason: src.reason, target_text_reason: tgt.reason,
    }; // prettier-ignore
  }

  /** Whether the artifact is approved by the profile: the class's baseline condition; without one, `active`. */
  // oxlint-disable-next-line eslint/complexity -- 20, predates the rule; revisit when the function changes
  approved(nodeId: string | null): boolean {
    if (!nodeId) return false;
    const node = this.node(nodeId);
    if (!node) return false;
    const artifact = this.node(node.artifact);
    const path = artifact?.path;
    if (!path) return false;
    for (const file of this.facts.declarationFiles)
      for (const art of file.artifacts) if (art.id === node.artifact) return art.lifecycle === "active"; // prettier-ignore
    const ext = this.facts.extractions.get(path);
    if (!ext) return true;
    const fm = ext.doc.frontmatter ?? {};
    const graph = fm["graph"];
    if (isRecord(graph)) return (graph["lifecycle"] ?? "active") === "active";
    const cls = ext.cls;
    if (!cls) return true;
    if (cls.baselineWhen) {
      const value = fm[cls.baselineWhen.key];
      return value !== undefined && value !== null && cls.baselineWhen.values.some((v) => (typeof v === "boolean" ? value === v : pyStr(value) === pyStr(v))); // prettier-ignore
    }
    const rule = cls.lifecycle;
    const value = rule ? fm[rule.key] : undefined;
    const lifecycle = rule && typeof value === "string" && value in rule.values ? rule.values[value] : "active"; // prettier-ignore
    return lifecycle === "active";
  }

  /** Whether the declarer is read by the stage's profile. */
  stageReads(stage: string, declaredBy: string): boolean {
    const profile = this.facts.profiles.profiles.find((p) => p.stage === stage);
    const path = this.mainPath.get(declaredBy);
    if (!profile || !path) return false;
    if (this.facts.profiles.reading(path) === profile) return true;
    const rel = this.facts.profiles.rel(path);
    return this.declaredByFile.has(declaredBy) && rel !== null && profile.appliesTo.match(rel);
  }

  hasStage(stage: string): boolean {
    return this.facts.profiles.profiles.some((p) => p.stage === stage);
  }
}

/** Python's `str()` for the baseline-condition values. */
const pyStr = (value: unknown): string =>
  value === true ? "True" : value === false ? "False" : value === null ? "None" : String(value);
