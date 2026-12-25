// From what the folder has to the batch: each file's `Outline`, the relations, the reviews, the declarations and the
// warnings, in the `facts/1` form. The frontmatter carries only the keys the profiles read, with a value of closed
// form; the title never goes, only its folded form (`fold`) on a section without an anchor.
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { excerptDigestWith } from "@remotra/shared/excerpt";
import { join } from "node:path";
import { computeFactsOnce, type Diagnostic, type FolderFacts, type LoadedProfile, readerFor, readStill, throwIfMoved, type Try, unreadable } from "./facts.ts"; // prettier-ignore
import {
  isRecord,
  KEY_RE,
  linesText,
  linkNormalizedSpans,
  normalizeText,
  sha256Hex,
  spanDigest,
  spanNormalized,
  wholeDigest,
} from "./markdown.ts";
import { blockValue } from "./header-blocks.ts";
import { globMatch } from "./profiles.ts";
import { FileLines, LineCounter } from "./readlines.ts";
import { type RelationFact, writtenTarget } from "./relations.ts";
import { sentTarget } from "./targets.ts";
import { LocalGraph } from "./resolve.ts";
import { type NoteState, noteFact } from "../note-form.ts";
import { noteFiles, noteOutline, noteRelation, noteReviews, noteWarning } from "./note-boundary.ts";
import { readReviews, sendableNode, type ReviewFact } from "./reviews.ts";
import { withoutOuterLines } from "./strip.ts";

export const LIMITS = {
  maxUnitsPerFile: 5_000,
  maxKeyLength: 120,
  maxRelationsPerFile: 5_000,
  maxBatchBytes: 4_000_000,
} as const;

/** What fits in a batch's 4,000,000 bytes after the envelope and key margin (the cut in `facts.ts`). */
export const BATCH_BUDGET = LIMITS.maxBatchBytes - 16_000;

/** The size of an item in the batch, as the cut counts it: its JSON and the comma. */
export const itemBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value)) + 1;

export interface OutlineFact {
  path: string;
  digest: string;
  units: never[];
  document_id: string | null;
  normalized_digest: string | null;
  link_normalized_digest: string | null;
  frontmatter: Record<string, unknown>;
  sections: {
    level: number | null;
    anchor: string | null;
    fold: string | null;
    /** The line of the heading or anchor (1-based), as the engine gives it to the node. */
    line: number;
    /** The end of the section (1-based, inclusive), as the engine gives it to the node. */
    end_line: number;
    words: number;
    digest: string;
    normalized_digest: string;
    link_normalized_digest: string;
    /** The digest of lines `line` to `end_line` by the excerpt rule; `null` for a file that cannot be read as text. */
    excerpt_digest: string | null;
  }[];
  codes: {
    code: string;
    kind: "row" | "item" | "heading" | "criterion" | "task";
    line: number;
    /** The spec task mark; `null` outside tasks. */
    checked: boolean | null;
    /** The end of the code (1-based, inclusive), as the engine gives it to the node. */
    end_line: number;
    /** The header and the delimiter line of the table, only on a table-row code. */
    table_header: { line: number; end_line: number } | null;
    words: number;
    digest: string;
    normalized_digest: string;
    link_normalized_digest: string;
  }[];
  cohesive: { parent: string | null; parts: string[] } | null;
  words_total: number;
  /** The profile applied to the file's node: the type, the class, the authority and the lifecycle, as the engine
   * gives them. `null` on a part of a split document, which is not a node. */
  profile: NodeProfile | null;
  /** The file's role by the roots of `graph/project.json` (the `file:<role>:<path>` of a file without an identity). */
  role: string;
  /** The file's lines with the endings normalized (the engine's range reader). */
  line_count: number;
  /** The end of the head (1-based); `null` for a file that cannot be read as text. */
  head_end: number | null;
  /** The line of the journal marker (1-based); `null` without it. */
  journal_line: number | null;
  /** On a document of `kind: note`: its state and its «when» (`null` outside the four forms), never its text
   * (the title, the words, the origin and the tags stay on this machine). Absent on any other file. */
  note?: { state: NoteState; when: string | null };
}

export interface NodeProfile {
  type: string;
  class: string | null;
  authority: string;
  lifecycle: string;
}

/** The full form of the relation, beyond the fact: names and values of closed lists, never text. */
export interface RelationForm {
  /** The structured target (by `id`, path, external URI or `self`, and the selector); `null` when it did not resolve to a target. */
  target_ref: Record<string, unknown> | null;
  producer: string;
  inverted: boolean;
  /** `false` when the profile says the required reading is not review context; otherwise `null`. */
  context: false | null;
  source_lifecycle: string | null;
  amends_state: string | null;
  applied_by: string | null;
  /** The line of the heading the fragile layer matched; `null` outside it. */
  locator_line: number | null;
  /** The anchor of the section the fragile layer found by its heading, when the section has an anchor: the CLI resolves on
   * the machine and sends the target by the anchor, marked as found by the heading; the heading never leaves, nor a hash of it. */
  located_anchor: string | null;
}

export interface WarningFact {
  code: string;
  path: string;
  key?: string;
}

export interface PreparedFacts {
  outlines: Map<string, OutlineFact>;
  relations: (RelationFact & RelationForm & { path: string | null })[];
  /** The files and folders that could not be read: the `read_failed` warning; none of them counts as removed. */
  read_failed: string[];
  reviews: ReviewFact[];
  declarations: { path: string; inputs_digest: string }[];
  warnings: WarningFact[];
  /** A file that alone exceeds a limit: it is left out, with the reason (`file_over_limit`). */
  omitted: {
    path: string;
    limit: "units_per_file" | "key_length" | "relations_per_file" | "batch_bytes" | "note_when";
  }[];
  /** What is left out because it would be refused: a review record outside the engine's form (`review_unreadable`),
   * a review or relation with a node id outside `NodeId` (`review_refused`, `relation_refused`). Of a relation whose
   * target has more than an address, or no address at all, that part (`relation_target_refused`): the relation goes, with
   * the address or as one that points nowhere. The batch does not fail; `remotra sync` warns, with the file and never the words. */
  not_sent: { path: string; reason: "review_unreadable" | "review_refused" | "relation_refused" | "relation_target_refused" }[]; // prettier-ignore
  /** The files that follow the rule of the notes (absent in the tests' synthetic facts). */
  note_paths?: ReadonlySet<string>;
  /** The documents with a block of the header that the profile asks for, whether it goes or not. */
  blocks?: ReadonlySet<string>;
  /** The files that sit in the notes folder, or are named like a note, and are something else by their header. */
  not_notes?: readonly string[];
}

const WARNINGS = new Set(["document_over_200kb", "section_without_anchor", "anchor_duplicate", "id_duplicate", "code_form_invalid", "code_zero_variant", "relation_target_unresolved", "declaration_stale"]); // prettier-ignore
const MACHINE = /^[A-Za-z0-9][A-Za-z0-9._:#/@+-]*$/;
const words = (text: string) => text.split(/\s+/u).filter(Boolean).length;
const KIND: Record<string, OutlineFact["codes"][number]["kind"]> = {
  table_row: "row",
  list_item: "item",
  heading: "heading",
};

const scalar = (v: unknown) =>
  v === null ||
  typeof v === "boolean" ||
  (typeof v === "number" && Number.isFinite(v)) ||
  (typeof v === "string" && v.length <= 200 && MACHINE.test(v));

function machineValue(value: unknown): unknown {
  if (scalar(value)) return value;
  if (Array.isArray(value) && value.length <= 50 && value.every(scalar)) return value;
  return undefined;
}

const HEADER_KEY = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

function machineFrontmatter(facts: FolderFacts, path: string): Record<string, unknown> {
  const ext = facts.extractions.get(path);
  const fm = ext?.doc.frontmatter;
  if (!ext || !fm || fm["graph"] !== undefined || !ext.profile) return {};
  const { headerBlocks } = ext.profile;
  const keys = new Set(["id", ...Object.keys(ext.profile.props)]);
  for (const cls of ext.profile.classes) {
    if (cls.lifecycle) keys.add(cls.lifecycle.key);
    if (cls.authority) keys.add(cls.authority.key);
    for (const key of cls.stateKeys) keys.add(key);
  }
  return Object.fromEntries(
    [...keys].toSorted().flatMap((key) => {
      if (!(key in fm) || !HEADER_KEY.test(key) || key.length > 120) return [];
      const value = machineValue(fm[key]) ?? blockValue(fm[key], headerBlocks.get(key));
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

/** Whether the header has a block that the profile asks for. */
function hasHeaderBlock(facts: FolderFacts, path: string): boolean {
  const ext = facts.extractions.get(path);
  const fm = ext?.doc.frontmatter;
  return !!fm && fm["graph"] === undefined && !!ext?.profile && [...ext.profile.headerBlocks.keys()].some((key) => key in ext.profile!.props && key in fm); // prettier-ignore
}

/** The file's line numbers that the read plan uses: the total, the end of the head and the journal marker, by the
 * rules of the engine's range reader. A binary file is only counted, in chunks. */
function lineFacts(
  root: string,
  path: string,
): Pick<OutlineFact, "line_count" | "head_end" | "journal_line"> & { lines: FileLines | null } {
  // prettier-ignore
  const abs = join(root, path);
  if (readerFor(path) !== "binary") {
    const lines = new FileLines(readFileSync(abs));
    return { line_count: lines.count, head_end: lines.headEnd(), journal_line: lines.journalLine(), lines }; // prettier-ignore
  }
  const counter = new LineCounter();
  const buffer = Buffer.alloc(1 << 20);
  const fd = openSync(abs, "r");
  try {
    let read: number;
    while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0)
      counter.push(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return { line_count: counter.count, head_end: null, journal_line: null, lines: null };
}

/** The end of a unit is never before its line (the schema refuses it): the engine's range does not go back either. */
const endOf = (line: number, end: number) => Math.max(line, end);

const sha256Text = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The `excerpt_digest` of a section: lines `line` to `end_line` (1-based, inclusive) of the file, the same ones the
 * agent reads from the output of `remotra graph addresses`, by the excerpt rule. The text never leaves, only the digest.
 */
function excerptDigestOf(lines: FileLines | null, line: number, endLine: number): string | null {
  if (!lines) return null;
  const text: string[] = [];
  for (let idx = line - 1; idx < endLine; idx++) text.push(lines.text(idx));
  return excerptDigestWith(text.join("\n"), sha256Text);
}

/** The `cd1` of a file that is not Markdown, as the engine does it: the normalized text, or the bytes, read in
 * chunks when the file is not text. */
function fileDigest(root: string, path: string): string {
  const abs = join(root, path);
  if (readerFor(path) !== "binary") {
    const data = readFileSync(abs);
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
      return `cd1:${sha256Hex(withoutOuterLines(normalizeText(text)))}`;
    } catch {
      return `cd1:${createHash("sha256").update(data).digest("hex")}`;
    }
  }
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(1 << 20);
  const fd = openSync(abs, "r");
  try {
    let read: number;
    while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  const data = hash.digest("hex");
  return `cd1:${data}`;
}

// The engine reader's extensions, for the file's default kind.
const ASSET_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".svg", ".tif", ".tiff", ".heic", ".pdf", ".psd", ".ai", ".fig", ".sketch", ".mp3", ".wav", ".mp4", ".mov", ".webm", ".zip", ".woff", ".woff2", ".ttf", ".otf"]); // prettier-ignore
const CODE_EXTENSIONS = new Set([".py", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".vue", ".svelte", ".astro", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".rb", ".php", ".cs", ".swift", ".m", ".mm", ".c", ".h", ".cc", ".cpp", ".hpp", ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".sql", ".lua", ".dart", ".ex", ".exs", ".erl", ".clj", ".r", ".jl", ".tf", ".hcl", ".gradle"]); // prettier-ignore
const NODE_KIND = /^(?:[a-z][a-z_]*|project\.[a-z][a-z0-9_]*)$/;
const AUTHORITIES = new Set(["normative", "descriptive", "proposal", "historical", "unknown"]);
const LIFECYCLES = new Set(["draft", "active", "superseded", "archived"]);

/** A file's default kind by extension (Python's `suffix`: after the last dot, not at the start). */
export function defaultKind(path: string): string {
  const name = path.split("/").at(-1)!;
  const dot = name.lastIndexOf(".");
  const suffix = dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : "";
  if (ASSET_EXTENSIONS.has(suffix)) return "asset";
  if (CODE_EXTENSIONS.has(suffix)) return "code_file";
  return "document";
}

/**
 * The value mapped by the profile, or by the project's configuration: only a value the map knows, and only to one of the
 * `allowed` words the graph has for it. The configuration is a file of the project, and any other word of it goes nowhere.
 */
function mapped(
  fm: Record<string, unknown>,
  rule: unknown,
  allowed: ReadonlySet<string>,
): string | null {
  if (!isRecord(rule) || typeof rule["key"] !== "string" || !isRecord(rule["values"])) return null;
  const value = fm[rule["key"]];
  const out = typeof value === "string" ? rule["values"][value] : undefined;
  return typeof out === "string" && allowed.has(out) ? out : null;
}

/** The profile applied to a file's node, as the engine builds it: what the
 * Markdown brings (the `graph` namespace, the configuration's frontmatter profile and the reading profile's class), then
 * the declarations file and the attachment. */
// oxlint-disable-next-line eslint/complexity -- 34, predates the rule; revisit when the function changes
export function nodeProfile(facts: FolderFacts, path: string): NodeProfile {
  const ext = facts.extractions.get(path);
  const rid = facts.fileNode.get(path) ?? null;
  let type = defaultKind(path);
  let authority = "unknown";
  let lifecycle = "active";
  let cls: string | null = null;
  if (ext) {
    const fm = ext.doc.frontmatter ?? {};
    const graph = fm["graph"];
    if (graph !== undefined) {
      if (
        isRecord(graph) &&
        typeof graph["kind"] === "string" &&
        NODE_KIND.test(graph["kind"]) &&
        (graph["authority"] === undefined || AUTHORITIES.has(graph["authority"] as string)) &&
        (graph["lifecycle"] === undefined || LIFECYCLES.has(graph["lifecycle"] as string))
      ) {
        type = graph["kind"];
        authority = (graph["authority"] as string | undefined) ?? "unknown";
        lifecycle = (graph["lifecycle"] as string | undefined) ?? "active";
      }
    } else {
      const fp = facts.config.frontmatterProfiles.find(
        (p) => typeof p["glob"] === "string" && globMatch(path, p["glob"]),
      );
      if (fp) {
        authority = mapped(fm, fp["authority"], AUTHORITIES) ?? authority;
        lifecycle = mapped(fm, fp["lifecycle"], LIFECYCLES) ?? lifecycle;
      }
      if (ext.profile && ext.cls) {
        cls = ext.cls.name;
        if (ext.cls.kind) type = ext.cls.kind;
        authority = mapped(fm, ext.cls.authority, AUTHORITIES) ?? authority;
        lifecycle = mapped(fm, ext.cls.lifecycle, LIFECYCLES) ?? lifecycle;
      }
    }
  }
  if (rid !== null && !(ext?.id && ext.id === rid))
    for (const file of facts.declarationFiles)
      for (const art of file.artifacts)
        if (art.path === path && art.id === rid) {
          type = art.kind;
          lifecycle = art.lifecycle;
          cls = null;
        }
  const att = facts.attachments.find((a) => a.path === path);
  if (att) {
    const meta = att.attachment.record["metadata"] as Record<string, unknown>;
    if (typeof meta["kind"] === "string") type = meta["kind"];
    if (typeof meta["authority"] === "string") authority = meta["authority"];
    if (typeof meta["lifecycle"] === "string") lifecycle = meta["lifecycle"];
  }
  return { type, class: cls, authority, lifecycle };
}

/** The facts of a folder, ready for the batches; every try goes by the same profiles, when they were already read. */
export const prepareFacts = (root: string, profiles?: readonly LoadedProfile[]): PreparedFacts => readStill((attempt) => prepareOnce(root, attempt, profiles)); // prettier-ignore

// oxlint-disable-next-line eslint/complexity -- 75, predates the rule; revisit when the function changes
function prepareOnce(
  root: string,
  attempt: Try,
  profiles?: readonly LoadedProfile[],
): PreparedFacts {
  const facts = computeFactsOnce(root, attempt, profiles);
  // local resolution gives the line of the heading the fragile layer matched; the relations and the warnings are the same
  const graph = new LocalGraph(root, facts);
  const nodeProfiles = new Map(
    [...facts.files.keys()].map((path) => [path, nodeProfile(facts, path)]),
  );
  const notes = noteFiles(facts, nodeProfiles, defaultKind);
  const { dossier } = facts.config.roots;
  const diagnostics = graph.relationDiagnostics;
  const readFailed = [...facts.readFailed];
  const outlines = new Map<string, OutlineFact>();
  const omitted: PreparedFacts["omitted"] = [];
  const token = (docPath: string) => (dest: string) => facts.linkToken(docPath, dest);
  const unitsByPath = new Map<string, typeof facts.units>();
  for (const unit of facts.units)
    unitsByPath.set(unit.path, [...(unitsByPath.get(unit.path) ?? []), unit]);
  for (const [path, entry] of facts.files) {
    // a file the folder excludes never leaves, not even its name
    if (entry.excluded) continue;
    const ext = facts.extractions.get(path);
    if (readFailed.includes(path)) continue;
    const isPart = [...facts.sets.values()].some((members) => members.slice(1).includes(path));
    const profile = isPart ? null : nodeProfiles.get(path)!;
    const isNote = notes.paths.has(path);
    if (!ext) {
      let digest: string;
      let reading: ReturnType<typeof lineFacts>;
      try {
        digest = fileDigest(root, path);
        reading = lineFacts(root, path);
      } catch (error) {
        throwIfMoved(error, attempt);
        if (!unreadable(error)) throw error;
        readFailed.push(path);
        continue;
      }
      const outline: OutlineFact = { path, digest, units: [], document_id: facts.registered.has(facts.fileNode.get(path) ?? "") ? facts.fileNode.get(path)! : null, normalized_digest: null, link_normalized_digest: null, frontmatter: {}, sections: [], codes: [], cohesive: null, words_total: 0, profile, role: entry.role, line_count: reading.line_count, head_end: reading.head_end, journal_line: reading.journal_line }; // prettier-ignore
      outlines.set(path, isNote ? noteOutline(outline, notes, dossier) : outline);
      continue;
    }
    const doc = ext.doc;
    let reading: ReturnType<typeof lineFacts>;
    try {
      reading = lineFacts(root, path);
    } catch (error) {
      throwIfMoved(error, attempt);
      if (!unreadable(error)) throw error;
      readFailed.push(path);
      continue;
    }
    const rid = facts.fileNode.get(path) ?? null;
    const registered = rid !== null && facts.registered.has(rid);
    const documentUnit = registered
      ? facts.units.find((u) => u.kind === "document" && u.path === path)
      : undefined;
    // a note's «when» longer than the key rule leaves the file out, with the reason
    const note = profile?.type === "note" ? noteFact(doc.frontmatter) : undefined;
    if (note === "too_long") {
      omitted.push({ path, limit: "note_when" });
      continue;
    }
    const sections: OutlineFact["sections"] = [];
    const anchored = new Set<number>();
    for (const anchor of doc.anchors.values()) {
      if (doc.invalidAnchors.has(anchor.id)) continue;
      if (anchor.heading !== null) anchored.add(anchor.heading);
      sections.push({
        level: anchor.heading !== null ? doc.headings[anchor.heading]!.level : null, anchor: anchor.id, fold: null, line: anchor.line + 1, end_line: endOf(anchor.line + 1, anchor.end),
        words: words(linesText(doc.digestLines.slice(anchor.line, anchor.end))), digest: spanDigest(doc, anchor.line, anchor.end),
        normalized_digest: spanNormalized(doc, anchor.line, anchor.end), link_normalized_digest: linkNormalizedSpans(doc, [[anchor.line, anchor.end]], token(path)),
        excerpt_digest: excerptDigestOf(reading.lines, anchor.line + 1, endOf(anchor.line + 1, anchor.end)),
      }); // prettier-ignore
    }
    for (const [idx, heading] of doc.headings.entries()) {
      // the heading of a section with an anchor never leaves, not even folded (only the anchor)
      if (anchored.has(idx)) continue;
      const fold =
        heading.folded &&
        heading.folded.length <= LIMITS.maxKeyLength &&
        KEY_RE.test(heading.folded)
          ? heading.folded
          : null;
      sections.push({
        level: heading.level, anchor: null, fold, line: heading.line + 1, end_line: endOf(heading.line + 1, heading.end), words: words(linesText(doc.digestLines.slice(heading.line, heading.end))),
        digest: spanDigest(doc, heading.line, heading.end), normalized_digest: spanNormalized(doc, heading.line, heading.end),
        link_normalized_digest: linkNormalizedSpans(doc, [[heading.line, heading.end]], token(path)),
        excerpt_digest: excerptDigestOf(reading.lines, heading.line + 1, endOf(heading.line + 1, heading.end)),
      }); // prettier-ignore
    }
    const codes: OutlineFact["codes"] = [];
    const used = new Set(sections.map((s) => s.anchor).filter(Boolean));
    for (const unit of ext.units) {
      if (unit.selectorKind === "anchor" && !unit.idSource) continue;
      if (used.has(unit.key)) continue;
      const kind = unit.idSource ? KIND[unit.idSource]! : (unit.kind as "criterion" | "task");
      const table_header = kind === "row" ? (reading.lines?.tableHeader(unit.line) ?? null) : null;
      codes.push({ code: unit.key, kind, line: unit.line, checked: unit.checked, end_line: endOf(unit.line, unit.endLine), table_header, words: words(unit.spans.map(([s, e]) => linesText(doc.digestLines.slice(s, e))).join("\n")), digest: unit.digest, normalized_digest: unit.normalized, link_normalized_digest: linkNormalizedSpans(doc, unit.spans, token(path)) }); // prettier-ignore
    }
    const set = facts.sets.get(path);
    const parentOf =
      [...facts.sets].find(([, members]) => members.slice(1).includes(path))?.[0] ?? null;
    const whole: OutlineFact = {
      path, digest: documentUnit?.digest ?? wholeDigest(doc), units: [], document_id: registered ? rid : null,
      normalized_digest: documentUnit?.normalized_digest ?? ext.normalized, link_normalized_digest: documentUnit?.link_normalized_digest ?? null,
      frontmatter: machineFrontmatter(facts, path), sections, codes,
      cohesive: set ? { parent: null, parts: set.slice(1) } : parentOf ? { parent: parentOf, parts: [] } : null,
      words_total: words(linesText(doc.digestLines.slice(doc.bodyStart))), profile, role: entry.role,
      line_count: reading.line_count, head_end: reading.head_end, journal_line: reading.journal_line,
      ...(note !== undefined ? { note } : {}),
    }; // prettier-ignore
    // before the limits: nothing a note does not send counts against it
    const outline = isNote ? noteOutline(whole, notes, dossier) : whole;
    const keys = [
      ...outline.sections.map((s) => s.anchor),
      ...outline.codes.map((c) => c.code),
    ].filter((k): k is string => k !== null);
    const unitCount = outline.sections.filter((s) => s.anchor !== null).length + outline.codes.length; // prettier-ignore
    if (unitCount > LIMITS.maxUnitsPerFile) {
      omitted.push({ path, limit: "units_per_file" });
      continue;
    }
    if (keys.some((k) => k.length > LIMITS.maxKeyLength || !/^[\x20-\x7e]*$/.test(k))) {
      omitted.push({ path, limit: "key_length" });
      continue;
    }
    // Sections without an anchor do not count as units (they leave only folded), but they weigh: an outline that alone
    // does not fit in a batch is left out, counted as the cut counts it.
    if (itemBytes(outline) > BATCH_BUDGET) {
      omitted.push({ path, limit: "batch_bytes" });
      continue;
    }
    outlines.set(path, outline);
  }
  // the relations per declaring file
  const pathOfNode = new Map<string, string>();
  for (const [path, node] of facts.fileNode) if (!pathOfNode.has(node)) pathOfNode.set(node, path);
  // a section found by heading that has an anchor: its anchor (the heading stays on the machine)
  const mainPathOf = new Map<string, string>();
  for (const [path, node] of facts.fileNode) if (!mainPathOf.has(node)) mainPathOf.set(node, path);
  for (const path of facts.sets.keys()) mainPathOf.set(facts.fileNode.get(path)!, path);
  const titleAnchor = (edge: {
    target_id: string | null;
    locator: { path?: string; line?: number };
  }) => {
    if (!edge.target_id || !edge.locator.line) return null;
    const path = edge.locator.path ?? mainPathOf.get(edge.target_id);
    if (path && notes.paths.has(path)) return null;
    const doc = path ? facts.extractions.get(path)?.doc : undefined;
    if (!doc) return null;
    const idx = doc.headings.findIndex((h) => h.line + 1 === edge.locator.line);
    if (idx < 0) return null;
    const anchor = [...doc.anchors.values()].find(
      (a) => a.heading === idx && !doc.invalidAnchors.has(a.id),
    );
    return anchor && anchor.id.length <= LIMITS.maxKeyLength && KEY_RE.test(anchor.id)
      ? anchor.id
      : null;
  };
  const notSent: PreparedFacts["not_sent"] = [];
  const relations = graph.relations.flatMap((r) => {
    const edge = graph.edges.get(r.edge_id)!;
    const d = edge.declaration;
    const form: RelationForm = {
      target_ref: d.target, producer: r.producer, inverted: d.inverted, context: d.context ? null : false,
      source_lifecycle: d.sourceLifecycle, amends_state: d.amendsState, applied_by: d.appliedBy,
      locator_line: edge.quality === "fragile" ? (edge.locator.line ?? null) : null,
      located_anchor: edge.quality === "fragile" ? titleAnchor(edge) : null,
    }; // prettier-ignore
    const full = { ...r, ...form, path: pathOfNode.get(r.declared_by) ?? null };
    // the rule of the notes looks at what was written; what is left goes only as an address
    const allowed = noteRelation(full, d.path, facts, notes);
    if (!allowed?.target_ref) return allowed ?? [];
    const { target, left } = sentTarget(allowed.target_ref);
    if (left) notSent.push({ path: d.path, reason: "relation_target_refused" });
    if (target === null)
      return { ...allowed, target: "", target_ref: null, locator_line: null, located_anchor: null };
    return { ...allowed, target: writtenTarget(target), target_ref: target };
  });
  const byPath = new Map<string, number>();
  for (const relation of relations) {
    const path = pathOfNode.get(relation.declared_by);
    if (path) byPath.set(path, (byPath.get(path) ?? 0) + 1);
  }
  for (const [path, count] of byPath)
    if (count > LIMITS.maxRelationsPerFile && outlines.has(path)) {
      outlines.delete(path);
      omitted.push({ path, limit: "relations_per_file" });
    }
  const omittedPaths = new Set(omitted.map((o) => o.path));
  const keptRelations = relations
    .filter((r) => !r.path || !omittedPaths.has(r.path))
    .filter((r) => {
      if (sendableNode(r.source) && sendableNode(r.declared_by)) return true;
      notSent.push({ path: r.path ?? r.declared_by, reason: "relation_refused" });
      return false;
    });
  const read = readReviews(root);
  for (const path of read.unreadable) notSent.push({ path, reason: "review_unreadable" });
  for (const path of read.refused) notSent.push({ path, reason: "review_refused" });
  const warnings: WarningFact[] = [];
  const seen = new Set<string>();
  for (const d of [...facts.diagnostics, ...diagnostics] as Diagnostic[]) {
    if (!WARNINGS.has(d.code) || !d.path) continue;
    // the repeated key: the part after the unit's `#`, when it fits the key's form
    const repeated =
      (d.code === "anchor_duplicate" || d.code === "id_duplicate") && d.entity
        ? d.entity.slice(d.entity.lastIndexOf("#") + 1)
        : null;
    const keyed = repeated !== null && repeated.length <= LIMITS.maxKeyLength && KEY_RE.test(repeated) ? repeated : null; // prettier-ignore
    const warning = noteWarning({ code: d.code, path: d.path, ...(keyed !== null ? { key: keyed } : {}) }, notes); // prettier-ignore
    if (!warning) continue;
    const id = `${warning.code}\u0000${warning.path}\u0000${warning.key ?? ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    warnings.push(warning);
  }
  for (const o of omitted) warnings.push({ code: "file_over_limit", path: o.path, key: o.limit });
  for (const path of readFailed.toSorted()) warnings.push({ code: "read_failed", path });
  const reviews = noteReviews(read.reviews, new Set(keptRelations.map((r) => r.edge_id)), notes, dossier); // prettier-ignore
  return {
    outlines, relations: keptRelations, reviews,
    declarations: [...facts.declarationInputs].map(([path, inputs_digest]) => ({ path, inputs_digest })),
    warnings, omitted, not_sent: notSent, read_failed: readFailed.toSorted(),
    note_paths: notes.paths, not_notes: notes.notNotes, blocks: new Set([...outlines.keys()].filter((path) => !notes.paths.has(path) && hasHeaderBlock(facts, path))),
  }; // prettier-ignore
}

export const isMachineKey = (key: string) => isRecord({ [key]: 1 });
