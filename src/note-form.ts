// The forms of a note, as the graph engine defines them: the three states and the four
// forms of the «when», shared by `remotra note` and by the facts, which carry a note's state and «when», never its text.

export const NOTE_STATES = ["open", "done", "dropped"] as const;
export type NoteState = (typeof NOTE_STATES)[number];
export const NOTE_STAGES = ["docs", "design", "dev"] as const;
/** The key rule of the facts: a «when» above it leaves the file out of the facts. */
export const NOTE_WHEN_MAX = 120;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const NOTE_ADDRESS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:#[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
export const NOTE_MILESTONE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ASCII_RE = /^[\x20-\x7e]*$/;

export type WhenForm = "date" | "stage" | "address" | "milestone";

const validDate = (value: string): boolean => {
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
};

/** The form of a «when» (a date, a stage, a graph id or address, a kebab-case milestone), or `null` outside them. */
export function whenForm(value: unknown): WhenForm | null {
  if (typeof value !== "string" || value === "" || value.length > NOTE_WHEN_MAX || !ASCII_RE.test(value)) return null; // prettier-ignore
  if (DATE_RE.test(value)) return validDate(value) ? "date" : null;
  if ((NOTE_STAGES as readonly string[]).includes(value)) return "stage";
  if (NOTE_ADDRESS_RE.test(value) && (/^[A-Z]/.test(value) || value.includes("#")))
    return "address";
  if (NOTE_MILESTONE_RE.test(value)) return "milestone";
  return null;
}

/** The folder of the notes, inside the dossier. */
export const NOTES_FOLDER = "notes";
export const NOTE_ID_RE = /^note-(\d{8})-(\d+)$/;

/**
 * Whether a path is a note file whatever its header says: any file of the notes folder, or one with the name the command
 * gives, in any folder. A note cut in the middle or with a broken header declares no kind, and it is still the person's
 * words.
 */
export function isNotePath(path: string, dossier: string): boolean {
  const clean = dossier.replace(/^(?:\.?\/)+|\/+$/g, "");
  const base = clean === "." || clean === "" ? "" : `${clean}/`;
  // `Notes/` and `notes/` are one folder on most disks of a Mac and of Windows
  if (path.startsWith(base) && path.slice(base.length).toLowerCase().startsWith(`${NOTES_FOLDER}/`)) return true; // prettier-ignore
  return NOTE_ID_RE.test(path.slice(path.lastIndexOf("/") + 1).replace(/\.(?:md|markdown)$/i, ""));
}

const TRANSCRIPT_RE =
  /(?:^|\/)(?:idea\/transcript\/|(?:author-transcript|fala-do-autor)(?=[./_ \d-]))/;

/**
 * Whether a path is a transcript of what the person said, whatever its header says: any file of `idea/transcript/`, or one
 * whose name, or whose folder, starts with a name the method gave it, in any folder of the dossier: a part of one that was
 * split, and a copy, are as much of it. It has no id by rule, and a sentence of the person may be a heading in it.
 */
export function isTranscriptPath(path: string, dossier: string): boolean {
  const clean = dossier.replace(/^(?:\.?\/)+|\/+$/g, "");
  const base = clean === "." || clean === "" ? "" : `${clean}/`;
  // one folder in any case, as the notes
  return path.startsWith(base) && TRANSCRIPT_RE.test(path.slice(base.length).toLowerCase());
}

/** Whether a file holds the person's own words, by where it is: nothing of its text leaves this machine. */
export const holdsPersonWords = (path: string, dossier: string): boolean =>
  isNotePath(path, dossier) || isTranscriptPath(path, dossier);

const MARKDOWN_RE = /\.(?:md|markdown)$/i;
/** A name that carries the id the command gives, whatever follows it (a copy, a backup, a cloud placeholder). */
const NAMED_NOTE_RE = /note-\d{8}-\d+/;
/** What a name with a note's id may also be: something attached to it, which holds no note. */
const ATTACHED_RE = /\.(?:png|jpe?g|gif|webp|avif|heic|svg|pdf|mp3|mp4|m4a|mov|wav|zip)$/i;

/** Whether a file of the notes folder may hold a note: any Markdown, or any other text that carries a note's id. */
export const mayHoldNote = (path: string): boolean =>
  MARKDOWN_RE.test(path) ||
  (NAMED_NOTE_RE.test(path.slice(path.lastIndexOf("/") + 1)) && !ATTACHED_RE.test(path));

/**
 * What a file that sits where the notes are says of itself, by its header: `note`; `other`, a whole header that says it
 * is something else, so nothing is waiting in it; `unreadable`, everything else (no header, a broken one, a note's fields
 * under another kind), because it may be an open note.
 */
export function noteReading(
  frontmatter: Record<string, unknown> | null | undefined,
): "note" | "other" | "unreadable" {
  if (!frontmatter || Object.keys(frontmatter).length === 0) return "unreadable";
  const graph = frontmatter["graph"];
  if (graph === undefined)
    return ["note", "when", "state"].some((key) => key in frontmatter) ? "unreadable" : "other";
  if (!isRecord(graph)) return "unreadable";
  if (graph["kind"] === "note") return "note";
  const kind = graph["kind"];
  return typeof kind === "string" && !/^not/i.test(kind) && graph["note"] === undefined ? "other" : "unreadable"; // prettier-ignore
}

/**
 * The form of a «when» a new note may take: the four forms, without what is only a date or a stage written the wrong way
 * (`2026-1-5`, `20261230`, `Design`), which the grammar would read as a milestone or an address that never comes due.
 * A note already saved with one is still read as the source engine reads it.
 */
export function newWhenForm(value: string): WhenForm | null {
  const form = whenForm(value);
  if (form !== "date" && /^[0-9-]+$/.test(value)) return null;
  if (form !== "stage" && (NOTE_STAGES as readonly string[]).includes(value.toLowerCase())) return null; // prettier-ignore
  return form;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A YAML date written without quotes is the same date. */
const textOf = (value: unknown): unknown =>
  isRecord(value) && typeof value["iso"] === "string" ? value["iso"] : value;

/** The state of a note (`open` when absent or unknown, so no note is lost by a typing slip) and its «when» as written. */
export function noteValues(frontmatter: Record<string, unknown> | null | undefined): {
  state: NoteState;
  when: string | null;
} {
  const graph = frontmatter?.["graph"];
  const note = isRecord(graph) && isRecord(graph["note"]) ? graph["note"] : {};
  const state = (NOTE_STATES as readonly unknown[]).includes(note["state"]) ? (note["state"] as NoteState) : "open"; // prettier-ignore
  const when = textOf(note["when"]);
  return { state, when: typeof when === "string" ? when : null };
}

/**
 * What the facts carry of a note: its state (`open` when absent or unknown, as the engine lists it) and its «when»
 * (`null` outside the four forms, so prose never leaves); `too_long` for a «when» above the key rule, which leaves the
 * file out. Never the title, the words, the origin nor the tags.
 */
export function noteFact(
  frontmatter: Record<string, unknown> | null | undefined,
): { state: NoteState; when: string | null } | "too_long" {
  const { state, when } = noteValues(frontmatter);
  if (when !== null && when.length > NOTE_WHEN_MAX) return "too_long";
  return { state, when: whenForm(when) ? when : null };
}
