// What a panel reads from the project's folder: the closed list, for both ways to the folder, the browser's own and
// `remotra shell`. A path outside it is never opened, and nothing here is about how to open.
// No import: the CLI bundles this file alone (`@remotra/shared/folder`), and its public repository carries it.

/** Whose folder this is: read before anything else. */
export const FOLDER_MANIFEST = "remotra.json";
/** Only whether it exists: the folder has the records of a graph. */
export const FOLDER_GRAPH = "graph/project.json";
/** The CLI's state of this working copy, the one name with a dot that is read. */
export const FOLDER_CLI_STATE = "graph/.local/remotra-cli/state.json";
export const FOLDER_DOSSIER = "dossier";

/** A folder past these is listed in part, and says so: the ceilings of the local reader. And how many of the links that hid
 * something are written down, and read: that there is one is what is said. */
export const FOLDER_LIMITS = { names: 20_000, depth: 24, links: 20 } as const;

const FIXED: ReadonlySet<string> = new Set([FOLDER_MANIFEST, FOLDER_GRAPH, FOLDER_CLI_STATE]);
/** As in the local reader: tools, packages and the working folder are never part of a panel. */
const SKIPPED: ReadonlySet<string> = new Set(["node_modules", "_tools", "_work"]);
const DOCUMENT = /\.(md|ya?ml|json)$/i;
/** The images a document of the folder may show. Never SVG: it may carry a script. */
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
/** Past this an image is not read, and its words stay in its place. */
export const FOLDER_IMAGE_MAX = 5 * 1024 * 1024;
export const IMAGE_TYPES = ["png", "jpeg", "gif", "webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/**
 * The text of a passage as it was at its last review: one file each, named by its digest (`cd1:<hex>`, with `-` for `:`). Only
 * that name, exactly, is read: the folder is never listed, and nothing else under `graph/records/` is.
 */
const SNAPSHOT = /^graph\/records\/snapshots\/cd1-[0-9a-f]{64}\.txt$/;
/** Past this a snapshot is not read: a passage is a section of a document. */
export const FOLDER_SNAPSHOT_MAX = 1024 * 1024;
/** Control characters, separators and the marks that turn the reading order around: a name with them hides what it is. */
// oxlint-disable-next-line no-control-regex
const DISGUISED = /[\u0000-\u001f\u007f-\u009f/\\؜‎‏‪-‮⁦-⁩]/;
/** Characters with no drawing, which some disks ignore in a name: `.git` behind one of them is still `.git`. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

const isPlainName = (name: string): boolean =>
  name !== "" &&
  name.length <= 255 &&
  !DISGUISED.test(name) &&
  !name.replaceAll(INVISIBLE, "").startsWith(".");

/** Whether the listing goes into a folder of `dossier/` with this name. */
export const entersFolder = (name: string): boolean =>
  isPlainName(name) && !SKIPPED.has(name.toLowerCase());

function inDossier(path: string, kind: RegExp): boolean {
  const [top, ...names] = path.split("/");
  const file = names.pop();
  return (
    top === FOLDER_DOSSIER &&
    file !== undefined &&
    names.every(entersFolder) &&
    isPlainName(file) &&
    kind.test(file)
  );
}

/** Whether this path, from the root of the folder and exactly as the disk has it, is a document a panel shows. */
export const isFolderDocument = (path: string): boolean => inDossier(path, DOCUMENT);

/** Whether this path is an image that a document may show: in the same places as a document, by the closed list. */
export const isFolderImage = (path: string): boolean => inDossier(path, IMAGE);

/** What the content of a file says it is, by its first bytes; `null` when it is none of the four. */
export function imageTypeIn(bytes: Uint8Array): ImageType | null {
  const starts = (at: number, ...wanted: number[]) =>
    wanted.every((byte, index) => bytes[at + index] === byte);
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (starts(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (starts(0, 0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "gif"; // prettier-ignore
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return null;
}
/** What the name of an image says it is. */
export function imageTypeOf(path: string): ImageType | null {
  const end = IMAGE.exec(path)?.[1]?.toLowerCase();
  return end === "jpg" ? "jpeg" : (IMAGE_TYPES.find((type) => type === end) ?? null);
}

/** Whether this path is the kept copy of a reviewed passage. */
export const isFolderSnapshot = (path: string): boolean => SNAPSHOT.test(path);
/** Where the copy with this digest is, or `null` for a digest of another form. */
export function folderSnapshot(digest: string): string | null {
  const path = `graph/records/snapshots/${digest.replace(":", "-")}.txt`;
  return /^cd1:[0-9a-f]{64}$/.test(digest) ? path : null;
}

/** Whether a panel may open this path at all. */
export const isFolderFile = (path: string): boolean =>
  FIXED.has(path) || isFolderDocument(path) || isFolderImage(path) || isFolderSnapshot(path);

/** What a folder says of itself, besides its documents. */
export interface FolderFacts {
  /** The folder has the records of a graph (`graph/project.json`). */
  readonly graph: boolean;
  /** The CLI's state of this copy. `unknown`: it is there and could not be read now. */
  readonly cli: "ready" | "none" | "unknown";
  /** The working copy the server knows: the only value of the folder that may go to it. */
  readonly checkoutRef: string | null;
  /** The generation of the last facts this copy sent: a new one says there was a `remotra sync`. */
  readonly generation: number | null;
  /** Only for a way that does not see a link: those of `dossier/` that hid a document or a folder at the last
   * `remotra sync`. */
  readonly links?: readonly string[];
}

/** Whether a link left something out of the listing; one that is a folder or a document by now did not. */
export const hidesSome = (
  links: readonly string[] | undefined,
  files: readonly string[],
): boolean =>
  (links ?? []).some((link) => !files.some((file) => file === link || file.startsWith(`${link}/`)));
