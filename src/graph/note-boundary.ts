// What a note contributes to the facts: only the header fields listed here, in one place, for every list of the batch. A
// record that touches a note is built again field by field, so a field nobody decided about does not leave this machine.
// An address that points inside a note (`<note>#<name>`) names something its text says, so it never leaves in any field.
// The test walks the server's schema and fails when a field has no decision; the server applies the same rule.
// The transcript of what the person said follows the rule too, by where it is, and it is no note: it goes with the plain
// type, and a relation to one of its passages stays here, for the passage would say what was said.
import type { FolderFacts } from "./facts.ts";
import { isRecord, KEY_RE } from "./markdown.ts";
import type { NodeProfile, OutlineFact, RelationForm, WarningFact } from "./outline.ts";
import type { RelationFact } from "./relations.ts";
import type { ReviewEnd, ReviewFact } from "./reviews.ts";
import { holdsPersonWords, isNotePath, isTranscriptPath, mayHoldNote, NOTE_ID_RE, noteReading } from "../note-form.ts"; // prettier-ignore

type FullRelation = RelationFact & RelationForm;

export interface NoteFiles {
  /** The files that follow the rule: the notes, the parts of one, whatever is in the notes folder or named like one, and
   * the transcripts of the person's words. */
  readonly paths: ReadonlySet<string>;
  /** The nodes of those files, without the document that only has a part among them. */
  readonly nodes: ReadonlySet<string>;
  /** The nodes of the transcripts among them. */
  readonly transcripts: ReadonlySet<string>;
  /** The addresses read from those files, whatever document they belong to. */
  readonly units: ReadonlySet<string>;
  /** The nodes of every other document of the folder. */
  readonly documents: ReadonlySet<string>;
  /** The files that sit there and are something else, by their header: the person is asked to move them. */
  readonly notNotes: readonly string[];
  /** The type each of those files goes with: `note`, or the plain type of a file that is something else. */
  readonly types: ReadonlyMap<string, string>;
}

/** Whether a file is a transcript, and not a note that sits in its folder. */
const isSpeech = (path: string, type: string | undefined, dossier: string): boolean =>
  type !== "note" && !isNotePath(path, dossier) && isTranscriptPath(path, dossier);

/** What a file that follows the rule is: a note, something else by its own header, or nothing that could hold a note. */
function readingOf(
  facts: FolderFacts,
  path: string,
  type: string,
  part: boolean,
): "note" | "other" | "attached" {
  // a transcript is where it belongs, and nobody is asked to move it
  if (isSpeech(path, type, facts.config.roots.dossier)) return "attached";
  // a part of a document that is not a note: only the part follows the rule, not its document
  if (part) return "other";
  if (type === "note") return "note";
  if (!mayHoldNote(path)) return "attached";
  return noteReading(facts.extractions.get(path)?.doc.frontmatter) === "other" ? "other" : "note";
}

/** Which files of the folder follow the rule of the notes. */
export function noteFiles(
  facts: FolderFacts,
  profiles: ReadonlyMap<string, NodeProfile>,
  plainType: (path: string) => string,
): NoteFiles {
  const { dossier } = facts.config.roots;
  const isNote = (path: string) =>
    profiles.get(path)?.type === "note" || holdsPersonWords(path, dossier);
  const partOf = new Map([...facts.sets].flatMap(([index, members]) => members.slice(1).map((part) => [part, index] as const))); // prettier-ignore
  const paths = new Set<string>();
  const nodes = new Set<string>();
  const types = new Map<string, string>();
  const notNotes: string[] = [];
  for (const [path, profile] of profiles) {
    const index = partOf.get(path);
    const ofNote = index !== undefined && isNote(index);
    if (!ofNote && !isNote(path)) continue;
    paths.add(path);
    if (ofNote) continue;
    const reading = readingOf(facts, path, profile.type, index !== undefined);
    if (reading === "other" && facts.files.get(path)?.excluded === null) notNotes.push(path);
    if (index !== undefined) continue;
    types.set(path, reading === "note" ? "note" : plainType(path));
    const node = facts.fileNode.get(path);
    if (node !== undefined) nodes.add(node);
  }
  const transcripts = new Set([...types.keys()].filter((path) => isSpeech(path, profiles.get(path)?.type, dossier)).flatMap((path) => facts.fileNode.get(path) ?? [])); // prettier-ignore
  const units = new Set([...facts.units.filter((u) => u.key !== null), ...facts.technicalUnits].filter((u) => paths.has(u.path)).map((u) => u.address)); // prettier-ignore
  const documents = new Set([...facts.fileNode.values(), ...facts.registered].filter((n) => !nodes.has(n))); // prettier-ignore
  return { paths, nodes, transcripts, units, documents, notNotes: notNotes.toSorted(), types };
}

/** The document of an address, without the name inside it. */
const whole = (address: string): string => address.split("#", 1)[0]!;

/** Whether an address points inside a note: a name after the `#` of a note, or a name read from one of those files. */
export function insideNote(address: string, notes: NoteFiles, dossier: string): boolean {
  if (!address.includes("#")) return false;
  const node = whole(address);
  return (
    notes.nodes.has(node) ||
    notes.units.has(address) ||
    NOTE_ID_RE.test(node) ||
    (/^file:[a-z]+:/.test(node) && holdsPersonWords(node.replace(/^file:[a-z]+:/, ""), dossier))
  );
}

const AUTHORITIES = new Set(["normative", "descriptive", "proposal", "historical"]);
const LIFECYCLES = new Set(["draft", "active", "superseded", "archived"]);
const among = (value: string, known: ReadonlySet<string>, otherwise: string) => known.has(value) ? value : otherwise; // prettier-ignore

/** The outline of a note: its path, id, digests, counts, state and «when»; nothing the reader took from its text. */
export function noteOutline(o: OutlineFact, notes: NoteFiles, dossier: string): OutlineFact {
  const when = o.note?.when ?? null;
  return {
    path: o.path, digest: o.digest, units: [], document_id: o.document_id,
    normalized_digest: o.normalized_digest, link_normalized_digest: o.link_normalized_digest,
    frontmatter: {}, sections: [], codes: [], cohesive: null, words_total: o.words_total,
    profile: o.profile && {
      type: notes.types.get(o.path) ?? "note", class: null,
      authority: among(o.profile.authority, AUTHORITIES, "unknown"), lifecycle: among(o.profile.lifecycle, LIFECYCLES, "active"),
    },
    role: o.role, line_count: o.line_count, head_end: o.head_end, journal_line: o.journal_line,
    ...(o.note ? { note: { state: o.note.state, when: when !== null && insideNote(when, notes, dossier) ? null : when } } : {}),
  }; // prettier-ignore
}

/** The producers that read a relation from a header or a record, never from the text of a document. */
const DECLARED_PRODUCERS = new Set(["declaration", "declarations", "attachment"]);
const SELECTORS = new Set(["anchor", "criterion", "task", "evidence"]);

/** Where a relation a note declares points: an id in its form, or a path. */
function targetArtifact(artifact: unknown): { id: string } | { path: string } | null {
  if (!isRecord(artifact)) return null;
  const { id, path } = artifact;
  if (id !== undefined) return typeof id === "string" && KEY_RE.test(id) ? { id } : null;
  return typeof path === "string" ? { path } : null;
}

/** The target of a relation a note declares, with only its named fields: an id or a path, and the selector in the key form. */
function noteTarget(target: Record<string, unknown> | null) {
  const where = targetArtifact(target?.["artifact"]);
  if (!where) return null;
  const selector = target?.["selector"];
  if (selector === undefined || selector === null) return { artifact: where };
  if (!isRecord(selector) || !SELECTORS.has(selector["kind"] as string)) return null;
  const value = selector["value"];
  if (typeof value !== "string" || !KEY_RE.test(value) || value.length > 120) return null;
  return { artifact: where, selector: { kind: selector["kind"] as string, value } };
}

/** Whether an id, or a path, is the one of a transcript, also of one the folder no longer has. */
const inTranscript = (node: string, notes: NoteFiles, dossier: string): boolean =>
  notes.transcripts.has(node) || isTranscriptPath(node.replace(/^file:[a-z]+:/, ""), dossier);

/** Whether a relation names a passage of a transcript, by its place or by the id of its header. */
function intoTranscript(r: FullRelation, notes: NoteFiles, dossier: string): boolean {
  const selector = r.target_ref?.["selector"];
  if ((selector === undefined || selector === null) && !r.target.includes("#")) return false;
  const artifact = targetArtifact(r.target_ref?.["artifact"]);
  const named = [whole(r.target), ...(artifact ? Object.values(artifact) : [])];
  return named.some((one) => inTranscript(one, notes, dossier));
}

/**
 * A relation as it may leave. One that a note declares goes only from the whole note to an id or a path outside the notes'
 * text; one read from the text of a note, or that starts inside one, does not go. Any other relation goes as it is.
 */
export function noteRelation<T extends FullRelation>(
  r: T,
  file: string,
  facts: FolderFacts,
  notes: NoteFiles,
): T | null {
  const { dossier } = facts.config.roots;
  const ofNote = notes.nodes.has(r.declared_by) || notes.paths.has(file);
  if (!ofNote)
    return insideNote(r.source, notes, dossier) || intoTranscript(r, notes, dossier) ? null : r; // prettier-ignore
  const target = noteTarget(r.target_ref);
  if (!DECLARED_PRODUCERS.has(r.producer) || r.source !== r.declared_by || !target) return null;
  const { artifact, selector } = target;
  const node =
    "id" in artifact
      ? artifact.id
      : (facts.fileNode.get(artifact.path) ?? `file:dossier:${artifact.path}`);
  if (selector && insideNote(`${node}#${selector.value}`, notes, dossier)) return null;
  return {
    ...r,
    target: `${"id" in artifact ? artifact.id : artifact.path}${selector ? `#${selector.value}` : ""}`,
    target_ref: target,
    source_lifecycle: null, amends_state: null, applied_by: null, located_anchor: null,
  }; // prettier-ignore
}

/**
 * The review records as they may leave. A record of a note, or of a relation to a transcript, goes only beside its relation. In any record, an end that points
 * inside a note, or inside a document the folder no longer has (it may have been a note), goes as the whole document and
 * without the digests of the passage; the server compares it the same way, because it has no such passage to match.
 */
export function noteReviews(
  reviews: readonly ReviewFact[],
  sent: ReadonlySet<string>,
  notes: NoteFiles,
  dossier: string,
): ReviewFact[] {
  const hides = (node: string) => node.includes("#") && (insideNote(node, notes, dossier) || !notes.documents.has(whole(node))); // prettier-ignore
  const end = (e: ReviewEnd): ReviewEnd => hides(e.node_id) ? { node_id: whole(e.node_id), digest: null, normalized_digest: null, link_normalized_digest: null, snapshot: e.snapshot } : e; // prettier-ignore
  return reviews.flatMap((r) => {
    const declarer = r.declared_by ?? r.source.node_id;
    const ofSpeech = [r.source.node_id, r.target.node_id].some((node) => inTranscript(whole(node), notes, dossier)); // prettier-ignore
    if ((ofSpeech || notes.nodes.has(whole(declarer))) && !sent.has(r.edge_id)) return [];
    const touches = [r.source.node_id, r.target.node_id, ...r.context.map((c) => c.node_id), declarer].some((node) => notes.nodes.has(whole(node)) || !notes.documents.has(whole(node)) || hides(node)); // prettier-ignore
    if (!touches) return [r];
    return [{
      edge_id: r.edge_id, schema_version: r.schema_version, declared_by: r.declared_by && whole(r.declared_by), basis: r.basis,
      definition_digest: r.definition_digest, normalization: r.normalization, source: end(r.source), target: end(r.target),
      context: r.context.filter((c) => !hides(c.node_id)),
      // the operation is a name the agent chose
      carried_from: r.carried_from && { edge_id: r.carried_from.edge_id, record_digest: r.carried_from.record_digest, operation: null },
      recorded_at: r.recorded_at,
    }]; // prettier-ignore
  });
}

/** The warnings that come from the text of a document: on a note, they say what the person wrote. */
const BODY_WARNINGS = new Set(["section_without_anchor", "anchor_duplicate", "id_duplicate", "code_form_invalid", "code_zero_variant"]); // prettier-ignore

/** A warning as it may leave: on a note, never one its text gives; the key is only the name of a limit. */
export function noteWarning(w: WarningFact, notes: NoteFiles): WarningFact | null {
  if (!notes.paths.has(w.path)) return w;
  if (BODY_WARNINGS.has(w.code)) return null;
  return w.code === "file_over_limit" && w.key !== undefined ? w : { code: w.code, path: w.path };
}
