// The relations declared in a folder, with the graph engine's `edge_id` (a port of the engine's declarations and edge
// identity, 2.2.0): the native `graph` namespace, the frontmatter keys that the profile reads, the units of the spec
// profile, the links and the declaration files (`_ds_graph.json`). The CLI only says what was declared and what the
// written target is; resolving the target into review state is the server's job. The local resolution here serves only
// the `relation_target_unresolved` warning.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { classifyHref, foldKey, isRecord, KEY_RE, pyStrip, unquote } from "./markdown.ts";
import { canonicalJson } from "./markdown.ts";
import { type Diagnostic, docRelative, type Extraction, type FolderFacts } from "./facts.ts";
import { canonicalKey, type Profile, splitValue } from "./profiles.ts";
import { formerNames } from "./records.ts";

export const EDGE_HASH_DOMAIN = "remotra-graph-edge-v1";
const DEFINITION_HASH_DOMAIN = "remotra-graph-definition-v1";
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export const edgeIdentity = (projectId: string, declaredBy: string, key: string): string =>
  sha(canonicalJson([EDGE_HASH_DOMAIN, projectId, declaredBy, key]));
export const definitionDigest = (definition: unknown): string =>
  sha(canonicalJson([DEFINITION_HASH_DOMAIN, definition]));

export interface RelationFact {
  edge_id: string;
  type: string;
  declared_by: string;
  key: string;
  /** The node the relation starts from: the document or the unit of the source selector. */
  source: string;
  /** The target as written (the canonical address, the path or the URI), unresolved. */
  target: string;
  origin: "declared" | "extracted";
  producer: string;
  definition_digest: string;
  resolved: boolean;
}

interface Declaration {
  key: string;
  type: string;
  target: Record<string, unknown> | null;
  sourceSelector: { kind: string; value: string } | null;
  props: Record<string, unknown>;
  origin: string;
  producer: string;
  declaredValue?: string;
  inverted?: boolean;
  context?: boolean;
  sourceArtifact?: string;
  /** From the declarations file: the lifecycle of the source and the state of the amendment. */
  sourceLifecycle?: string | null;
  amendsState?: string | null;
  appliedBy?: string | null;
}

/** The relation types of the engine, with the base type. */
const RELATION_TYPES = new Set(["derives_from", "requires_reading", "references", "depends_on", "implements", "verifies", "blocks", "amends", "supersedes", "contains", "relates_to", "evidences", "tests", "documents"]); // prettier-ignore

// oxlint-disable-next-line eslint/complexity -- 58, predates the rule; revisit when the function changes
function declarationsOf(ext: Extraction, rid: string): Declaration[] {
  const out: Declaration[] = [];
  const fm = ext.doc.frontmatter ?? {};
  const graph = fm["graph"];
  if (isRecord(graph)) {
    const relations = graph["relations"];
    if (Array.isArray(relations))
      for (const rel of relations) {
        if (
          !isRecord(rel) ||
          typeof rel["key"] !== "string" ||
          typeof rel["type"] !== "string" ||
          !isRecord(rel["target"])
        )
          continue;
        out.push({
          key: rel["key"], type: rel["type"], target: rel["target"],
          sourceSelector: isRecord(rel["source_selector"]) ? (rel["source_selector"] as Declaration["sourceSelector"]) : null,
          props: isRecord(rel["props"]) ? rel["props"] : {}, origin: "native", producer: "declaration",
        }); // prettier-ignore
      }
  } else if (ext.profile) {
    for (const rel of ext.profile.relations) {
      if (rel.whenClass && (!ext.cls || !rel.whenClass.includes(ext.cls.name))) continue;
      const raw = fm[rel.key];
      if (raw === undefined || raw === null) continue;
      const pairs: [string | null, unknown][] = [];
      if (rel.shape === "anchor_map") {
        if (!isRecord(raw)) continue;
        for (const [anchor, values] of Object.entries(raw))
          for (const v of Array.isArray(values) ? values : [values]) pairs.push([anchor, v]);
      } else for (const v of Array.isArray(raw) ? raw : [raw]) pairs.push([null, v]);
      for (const [anchor, value] of pairs) {
        if (typeof value !== "string" || !pyStrip(value)) continue;
        const trimmed = pyStrip(value);
        if (rel.absentMarker.some((m) => trimmed.includes(m))) continue;
        out.push({
          key: "", type: rel.type, target: null, sourceSelector: anchor !== null ? { kind: "anchor", value: anchor } : null,
          props: {}, origin: rel.origin === "declared" ? "declared" : "extracted", producer: "frontmatter-profile",
          declaredValue: trimmed, inverted: rel.direction === "inverted", context: rel.context,
          sourceArtifact: `${rel.key}${rel.shape === "anchor_map" ? `:${anchor}` : ""}`,
        }); // prettier-ignore
      }
    }
  }
  // the spec profile: the criteria and the tasks
  const criteria = new Set<string>();
  const seen = new Set<string>();
  const anchorKeys = new Set(
    ext.units.filter((u) => u.selectorKind === "anchor" && !u.idSource).map((u) => u.key),
  );
  for (const item of ext.doc.profile) {
    if (item.kind === "criterion") {
      if (criteria.has(item.key)) continue;
      criteria.add(item.key);
    }
  }
  const tasks: typeof ext.doc.profile = [];
  const crit = new Set<string>();
  for (const item of ext.doc.profile) {
    if (
      seen.has(`${item.kind}:${item.key}`) ||
      (item.kind === "task" && crit.has(item.key) && false)
    )
      continue;
    if (item.kind === "criterion") {
      if (crit.has(item.key)) continue;
      crit.add(item.key);
    } else {
      if (tasks.some((t) => t.key === item.key) || criteria.has(item.key)) continue;
      tasks.push(item);
    }
    seen.add(`${item.kind}:${item.key}`);
  }
  const ordered = [
    ...ext.doc.profile
      .filter((i) => i.kind === "criterion")
      .filter((i, n, all) => all.findIndex((j) => j.key === i.key) === n),
    ...tasks,
  ];
  for (const item of ordered) {
    if (anchorKeys.has(item.key)) continue;
    out.push({ key: `spec:contains:${item.key}`, type: "contains", target: { artifact: { self: true }, selector: { kind: item.kind, value: item.key } }, sourceSelector: null, props: {}, origin: "extracted", producer: "spec-profile" }); // prettier-ignore
    out.push({ key: `spec:context:${item.key}`, type: "requires_reading", target: { artifact: { self: true } }, sourceSelector: { kind: item.kind, value: item.key }, props: {}, origin: "extracted", producer: "spec-profile" }); // prettier-ignore
  }
  for (const task of tasks)
    for (const ref of task.refs)
      if (criteria.has(ref))
        out.push({ key: `spec:task:${task.key}:criterion:${ref}`, type: "derives_from", target: { artifact: { self: true }, selector: { kind: "criterion", value: ref } }, sourceSelector: { kind: "task", value: task.key }, props: {}, origin: "extracted", producer: "spec-profile" }); // prettier-ignore
  // the local links
  const seenLinks = new Set<string>();
  for (const link of ext.doc.links) {
    const cls = classifyHref(link.href);
    if (!cls || cls[0] === "fragment") continue;
    const target = docRelative(ext.path, cls[1]);
    if (target === null) continue;
    const key = `link:${target}${cls[2] ? `#${unquote(cls[2])}` : ""}`;
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    const decl: Record<string, unknown> = { artifact: { path: target } };
    if (cls[2]) decl["selector"] = { kind: "anchor", value: unquote(cls[2]) };
    out.push({ key, type: "references", target: decl, sourceSelector: null, props: {}, origin: "extracted", producer: "markdown-link" }); // prettier-ignore
  }
  // the execution of the spec: from the unit of each evidence to the criterion it verifies
  for (const ev of ext.evidence)
    for (const criterion of ev.criteria)
      out.push({ key: `exec:${ev.key}:verifies:${criterion}`, type: "verifies", target: { artifact: { self: true }, selector: { kind: "criterion", value: criterion } }, sourceSelector: { kind: "evidence", value: ev.key }, props: {}, origin: "extracted", producer: "spec-execution" }); // prettier-ignore
  void rid;
  return out;
}

function canonicalTarget(
  profile: Profile,
  value: string,
  facts: FolderFacts,
): [string | null, string | null, boolean] {
  let [doc, key] = splitValue(value);
  doc = profile.documents[doc] ?? doc;
  if (key !== null) key = canonicalKey(profile, key);
  for (const [regex, cls, by, template] of profile.lookups) {
    const match = regex.exec(doc);
    if (!match) continue;
    const found = new Set<string>();
    for (const ext of facts.extractions.values()) {
      const id = facts.fileNode.get(ext.path);
      if (!id || !facts.registered.has(id) || ext.cls?.name !== cls) continue;
      // by the current name or by an earlier one that `reconcile` recorded
      for (const name of [ext.path, ...formerNames(ext.path, facts.previous)]) {
        const base = posix.basename(name);
        let hit: boolean;
        if (by === "file_name") hit = base === doc;
        else {
          let suffix = template ?? "";
          match
            .slice(1)
            .forEach((group, i) => (suffix = suffix.replaceAll(`{${i + 1}}`, group ?? "")));
          hit = base.replace(/\.[^.]*$/, "").endsWith(suffix);
        }
        if (hit) {
          found.add(id);
          break;
        }
      }
    }
    return found.size === 1 ? [[...found][0]!, key, true] : [null, key, false];
  }
  return [doc, key, true];
}

/** The target in one line: the address, and the key after `#`. */
export const writtenTarget = (
  target: Record<string, unknown> | null,
  declared?: string,
): string => {
  if (!target) return declared ?? "";
  const art = (target["artifact"] ?? {}) as Record<string, unknown>;
  const written = art["id"] ?? art["path"] ?? art["external_uri"] ?? art["value"];
  // YAML reads a number without quotes as a number, and what is not text is no address
  const base = typeof written === "string" ? written : art["self"] ? "self" : "";
  const sel = target["selector"] as { value?: unknown } | null | undefined;
  return typeof sel?.value === "string" ? `${base}#${sel.value}` : base;
};

/** The unit of a document (or of the split set) by key, or the folded title (the fragile layer). */
function unitExists(
  facts: FolderFacts,
  docId: string,
  selector: { kind?: string; value?: unknown } | undefined,
): boolean {
  if (selector?.value === undefined || selector.value === null || selector.value === "")
    return true;
  if (typeof selector.value !== "string") return false;
  const { value } = selector;
  const address = `${docId}#${value}`;
  if (facts.allUnits.has(address)) return true;
  if (selector.kind !== "anchor") return false;
  const folded = foldKey(value);
  for (const [path, node] of facts.fileNode) {
    if (node !== docId) continue;
    const ext = facts.extractions.get(path);
    if (
      ext?.doc.headings.some(
        (h) =>
          h.slug === value || h.folded === folded || ext.doc.anchorAliases.get(value) !== undefined,
      )
    )
      return true;
  }
  return false;
}

function resolves(
  facts: FolderFacts,
  target: Record<string, unknown> | null,
  rid: string,
): boolean {
  if (!target) return false;
  const art = (target["artifact"] ?? {}) as Record<string, unknown>;
  const sel = target["selector"] as { kind?: string; value?: string } | undefined;
  if (art["external_uri"]) return true;
  if (art["self"]) return unitExists(facts, rid, sel);
  if (typeof art["id"] === "string")
    return facts.registered.has(art["id"]) && unitExists(facts, art["id"], sel);
  if (typeof art["path"] === "string") {
    const node = facts.fileNode.get(art["path"]);
    if (!node) return false;
    return unitExists(facts, node, sel);
  }
  return false;
}

export interface DeclarationFile {
  path: string;
  artifacts: { id: string; path: string; kind: string; lifecycle: string; parts: string[] }[];
  relations: (Declaration & { declaredBy: string })[];
}

/** What local resolution (writing the records: `review`, `graph`) needs from each relation, besides the fact. */
export interface EdgeDeclaration {
  /** The canonical target (`artifact` and `selector`), or `null` when the profile value did not resolve to a document. */
  target: Record<string, unknown> | null;
  /** The file that declares (the part, in a split document; the declarations file, for those). */
  path: string;
  inverted: boolean;
  /** `false` when the profile says required reading is not review context. */
  context: boolean;
  /** The `decl_meta` of the declarations file: `source_lifecycle`, `state` (of the amendment) and `applied_by`. */
  sourceLifecycle: string | null;
  amendsState: string | null;
  appliedBy: string | null;
}

/** The relations of the folder, in `edge_id` order, and their warnings. */
// oxlint-disable-next-line eslint/complexity -- 57, predates the rule; revisit when the function changes
export function computeRelations(
  facts: FolderFacts,
  declarationFiles: readonly DeclarationFile[] = [],
  onEdge?: (edgeId: string, declaration: EdgeDeclaration) => void,
): { relations: RelationFact[]; diagnostics: Diagnostic[] } {
  const projectId = facts.config.project_id;
  const edges = new Map<string, RelationFact>();
  const diagnostics: Diagnostic[] = [];
  const list: [string, string, Declaration][] = [];
  for (const [path, ext] of facts.extractions) {
    const rid = facts.fileNode.get(path);
    if (!rid) continue;
    for (const decl of declarationsOf(ext, rid)) list.push([rid, path, decl]);
  }
  // the attachments, after the declarations of the files and before those of the declaration files
  for (const { attachment, id, path } of facts.attachments) {
    const metadata = attachment.record["metadata"] as Record<string, unknown>;
    const provenance = attachment.record["provenance"];
    const origin = isRecord(provenance) && typeof provenance["origin"] === "string" ? provenance["origin"] : "declared"; // prettier-ignore
    for (const rel of Array.isArray(metadata["relations"])
      ? (metadata["relations"] as unknown[])
      : []) {
      if (!isRecord(rel) || typeof rel["key"] !== "string" || typeof rel["type"] !== "string" || !isRecord(rel["target"])) continue; // prettier-ignore
      list.push([id, path ?? attachment.file, {
        key: rel["key"], type: rel["type"], target: rel["target"],
        sourceSelector: isRecord(rel["source_selector"]) ? (rel["source_selector"] as Declaration["sourceSelector"]) : null,
        props: isRecord(rel["props"]) ? rel["props"] : {}, origin, producer: "attachment",
      }]); // prettier-ignore
    }
  }
  for (const file of declarationFiles)
    for (const decl of file.relations)
      if (facts.registered.has(decl.declaredBy)) list.push([decl.declaredBy, file.path, decl]);
  for (const [rid, path, original] of list) {
    let decl = original;
    let target = decl.target;
    let key = decl.key;
    if (decl.producer === "frontmatter-profile") {
      const ext = facts.extractions.get(path)!;
      const [docId, ckey, ok] = canonicalTarget(ext.profile!, decl.declaredValue!, facts);
      const canonical = ok && docId !== null ? docId + (ckey ? `#${ckey}` : "") : null;
      key = `${decl.sourceArtifact}:${canonical ?? decl.declaredValue}`;
      target =
        canonical !== null
          ? {
              artifact: { id: docId },
              ...(ckey ? { selector: { kind: "anchor", value: ckey } } : {}),
            }
          : null;
      decl = { ...decl, key, target };
    }
    if (!RELATION_TYPES.has(decl.type)) {
      diagnostics.push({ code: "relation_type_unsupported", severity: "error", path, entity: rid });
      continue;
    }
    const sourceBase =
      decl.sourceArtifact && decl.producer === "declarations" ? decl.sourceArtifact : rid;
    // a note is a reminder and never blocks: its `blocks` is ignored, with the warning (the engine's rule for notes)
    if (decl.type === "blocks" && sourceBase === rid && graphKindOf(facts, path) === "note") {
      diagnostics.push({ code: "note_blocks_ignored", severity: "warning", path, entity: rid });
      continue;
    }
    if (decl.type === "amends") {
      const ext = facts.extractions.get(path);
      const kind = isRecord(ext?.doc.frontmatter?.["graph"])
        ? (ext!.doc.frontmatter!["graph"] as Record<string, unknown>)["kind"]
        : null;
      if (
        decl.producer !== "declarations" &&
        (kind !== "spec" || decl.sourceSelector?.kind !== "task")
      ) {
        diagnostics.push({
          code: kind !== "spec" ? "amends_outside_spec" : "amends_requires_task",
          severity: "error",
          path,
          entity: rid,
        });
        continue;
      }
    }
    let source = sourceBase;
    const sel = decl.sourceSelector;
    if (sel && decl.producer !== "frontmatter-profile") {
      const address = `${sourceBase}#${sel.value}`;
      if (!facts.allUnits.has(address)) {
        diagnostics.push({ code: "source_selector_missing", severity: "error", path, entity: rid });
        continue;
      }
      source = address;
    } else if (sel) source = `${sourceBase}#${sel.value}`;
    const definition = decl.inverted
      ? {
          type: decl.type,
          target: { artifact: { id: rid } },
          source: target ?? { value: decl.declaredValue },
          source_selector: null,
          props: {},
        }
      : target === null
        ? {
            type: decl.type,
            target: { value: decl.declaredValue },
            source_selector: sel,
            props: {},
          }
        : {
            type: decl.type,
            target: normalizedTarget(target, rid),
            source_selector: sel,
            props: decl.props,
          };
    const edgeId = edgeIdentity(projectId, rid, key);
    if (edges.has(edgeId)) continue;
    const resolved = resolves(facts, target, rid);
    edges.set(edgeId, {
      edge_id: edgeId, type: decl.type, declared_by: rid, key, source, target: writtenTarget(target, decl.declaredValue),
      origin: decl.origin === "extracted" ? "extracted" : "declared", producer: decl.producer,
      definition_digest: definitionDigest(definition), resolved,
    }); // prettier-ignore
    onEdge?.(edgeId, {
      target, path, inverted: decl.inverted === true, context: decl.context !== false,
      sourceLifecycle: decl.sourceLifecycle ?? null,
      amendsState: decl.amendsState ?? null, appliedBy: decl.appliedBy ?? null,
    }); // prettier-ignore
    if (!resolved) {
      const code =
        decl.producer === "markdown-link" ? "reference_missing" : "relation_target_unresolved";
      const severe = decl.origin !== "extracted" || decl.producer === "spec-profile";
      diagnostics.push({ code, severity: severe ? "error" : "warning", path, entity: source });
    }
  }
  return {
    relations: [...edges.values()].toSorted((a, b) => (a.edge_id < b.edge_id ? -1 : 1)),
    diagnostics,
  };
}

/** The `graph.kind` a file declares, or `null`. */
function graphKindOf(facts: FolderFacts, path: string): unknown {
  const graph = facts.extractions.get(path)?.doc.frontmatter?.["graph"];
  return isRecord(graph) ? graph["kind"] : null;
}

function normalizedTarget(target: Record<string, unknown>, rid: string): Record<string, unknown> {
  const art = (target["artifact"] ?? {}) as Record<string, unknown>;
  if (art["self"]) return { ...target, artifact: { id: rid } };
  return target;
}

export const isKey = (value: string) => KEY_RE.test(value);
