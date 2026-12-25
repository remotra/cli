// The project's folder as `remotra shell` gives it to the panel: the closed list of `shared/folder.ts` and nothing else,
// only for reading, and never through a link. Every name of a path is looked at without following it, the file is opened
// without following it, and the chain is looked at again after the read: what was swapped meanwhile is not given. Of what a
// link leads to inside the project, only whether it is a file or a folder is asked, to say that something is not shown.
import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open, readdir, readlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  FOLDER_DOSSIER,
  FOLDER_GRAPH,
  FOLDER_IMAGE_MAX,
  FOLDER_LIMITS,
  FOLDER_SNAPSHOT_MAX,
  entersFolder,
  imageTypeIn,
  isFolderDocument,
  isFolderFile,
  isFolderImage,
  isFolderSnapshot,
} from "@remotra/shared/folder";

/** `missing` is also the answer for a path outside the list and for a link: nothing says that something is there. */
export type FolderFault = "missing" | "unreadable" | "changing" | "too_large";

export class FolderError extends Error {
  readonly fault: FolderFault;
  constructor(fault: FolderFault) {
    super(fault);
    this.name = "FolderError";
    this.fault = fault;
  }
}

export interface FileFacts {
  readonly size: number;
  /** The last change, in whole milliseconds. */
  readonly modified: number;
}

/** The state of the CLI is the largest file of the list; a document past 25 MB is refused by the panel itself. */
const FILE_MAX = 32 * 1024 * 1024;
/** Neither exists on Windows, where a link is refused by the look before and after. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const faultOf = (error: unknown): FolderFault => {
  if (error instanceof FolderError) return error.fault;
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" ? "missing" : "unreadable";
};
const failed = (error: unknown): never => {
  throw new FolderError(faultOf(error));
};

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const idOf = (stats: BigIntStats) => `${stats.dev}:${stats.ino}`;
const factsOf = (stats: BigIntStats): FileFacts => ({
  size: Number(stats.size),
  modified: Number(stats.mtimeMs),
});
/** One state of one file, for the look at the path and the open file alike: the file's own number, never the volume's,
 * which Node on Windows may give in two sizes by the two calls. */
const stampOf = (stats: BigIntStats) => `${stats.ino}:${stats.size}:${stats.mtimeNs}`;

/** The identity of each folder on the way to the file, and the file; a link, a pipe or a device anywhere is missing. */
async function chainOf(root: string, path: string): Promise<{ way: string; file: BigIntStats }> {
  const names = path.split("/");
  const way: string[] = [];
  let at = root;
  for (const [index, name] of names.entries()) {
    at = join(at, name);
    const stats = await lstat(at, { bigint: true });
    if (index === names.length - 1) {
      if (!stats.isFile()) throw new FolderError("missing");
      return { way: way.join(" "), file: stats };
    }
    if (!stats.isDirectory()) throw new FolderError("missing");
    way.push(idOf(stats));
  }
  throw new FolderError("missing");
}

/** The size and the date of a file of the list, without opening it. */
export async function lookAt(root: string, path: string): Promise<FileFacts> {
  if (!isFolderFile(path)) throw new FolderError("missing");
  return chainOf(root, path).then(({ file }) => factsOf(file), failed);
}

/** Past this size a file of the list is not read. */
const mostOf = (path: string): number =>
  isFolderImage(path) ? FOLDER_IMAGE_MAX : isFolderSnapshot(path) ? FOLDER_SNAPSHOT_MAX : FILE_MAX;

/** Whether the content is what the name says: a kept copy is named by its text, and with another one it is not the text of
 * any review; and another kind of file under the name of an image is never given as one. */
const isAsNamed = (path: string, bytes: Buffer): boolean =>
  isFolderSnapshot(path)
    ? path.endsWith(`/cd1-${sha256(bytes)}.txt`)
    : !isFolderImage(path) || imageTypeIn(bytes) !== null;

/** The bytes of a file of the list, as one state of it: written while it was read, or swapped, it is `changing`. */
export async function readFile(
  root: string,
  path: string,
): Promise<FileFacts & { readonly bytes: Buffer }> {
  // of the graph only whether it exists is given: that is `lookAt`
  if (!isFolderFile(path) || path === FOLDER_GRAPH) throw new FolderError("missing");
  let handle: FileHandle | null = null;
  try {
    const before = await chainOf(root, path);
    if (before.file.size > mostOf(path)) throw new FolderError("too_large");
    handle = await open(join(root, path), OPEN_FLAGS);
    const opened = await handle.stat({ bigint: true });
    if (stampOf(opened) !== stampOf(before.file)) throw new FolderError("changing");
    const bytes = Buffer.alloc(Number(opened.size));
    let filled = 0;
    while (filled < bytes.length) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
      if (bytesRead === 0) throw new FolderError("changing");
      filled += bytesRead;
    }
    const after = await chainOf(root, path);
    // both of the path, so the volume counts too
    const same = idOf(after.file) === idOf(before.file) && after.way === before.way;
    if (!same || stampOf(after.file) !== stampOf(before.file)) throw new FolderError("changing");
    if (!isAsNamed(path, bytes)) throw new FolderError("unreadable");
    return { ...factsOf(opened), bytes };
  } catch (error) {
    return failed(error);
  } finally {
    await handle?.close();
  }
}

/** What a link leads to; `null` when it leads outside the project, or through another link: that is never touched, since
 * on Windows only looking at it may call another computer. */
async function targetOf(root: string, path: string): Promise<BigIntStats | null> {
  const at = join(root, path);
  const inside = relative(root, resolve(at, "..", await readlink(at)));
  const names = inside.split(sep);
  if (inside === "" || names[0] === ".." || isAbsolute(inside)) return null;
  let stats: BigIntStats | null = null;
  for (let end = 1; end <= names.length; end += 1) {
    stats = await lstat(join(root, ...names.slice(0, end)), { bigint: true });
    if (stats.isSymbolicLink()) return null;
  }
  return stats;
}

const EXTENSION = /\.[a-z][a-z0-9]{0,9}$/i;
/** Whether a link hides something a panel would show: a document, or a folder it would enter. A link that leads nowhere,
 * or to an image, hides nothing. Of one that leads outside the project, its name says. */
async function hides(root: string, path: string): Promise<boolean> {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!isFolderDocument(path) && !entersFolder(name)) return false;
  try {
    const stats = await targetOf(root, path);
    if (stats === null) return isFolderDocument(path) || !EXTENSION.test(name);
    return stats.isDirectory() ? entersFolder(name) : stats.isFile() && isFolderDocument(path);
  } catch (error) {
    return faultOf(error) !== "missing";
  }
}

export interface FolderListing {
  readonly files: readonly string[];
  /** Something a panel would show is not in the listing. */
  readonly partial: boolean;
  /** The links that hid it, by their paths. */
  readonly links: readonly string[];
}

/** The documents under `dossier/`, by the list, each path as the disk has it. A link is not listed nor entered, and the
 * listing says that something was left out (`partial`): it is never taken for the whole folder. */
export async function listFolder(root: string): Promise<FolderListing> {
  const files: string[] = [];
  const links: string[] = [];
  let names = 0;
  let partial = false;
  const list = async (path: string, depth: number): Promise<void> => {
    const stats = await lstat(join(root, path));
    if (stats.isSymbolicLink()) {
      if (await hides(root, path)) links.push(path);
      return;
    }
    if (!stats.isDirectory()) throw new FolderError("missing");
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      names += 1;
      if (names > FOLDER_LIMITS.names) {
        partial = true;
        return;
      }
      const here = `${path}/${entry.name}`;
      if (entry.isFile()) {
        if (isFolderDocument(here)) files.push(here);
      } else if (entry.isDirectory() && entersFolder(entry.name)) {
        if (depth >= FOLDER_LIMITS.depth) partial = true;
        // one that left while it was listed is no loss; any other is said
        else await list(here, depth + 1).catch((e: unknown) => void (partial ||= faultOf(e) !== "missing")); // prettier-ignore
      } else if (entry.isSymbolicLink() && (await hides(root, here))) links.push(here);
    }
  };
  try {
    await list(FOLDER_DOSSIER, 1);
  } catch (error) {
    // a project with no `dossier/` yet has no document
    if (faultOf(error) !== "missing") failed(error);
  }
  return { files: files.toSorted(), partial: partial || links.length > 0, links };
}

/** Which folder this is on the disk: another one moved into the same place is another. */
export async function folderId(root: string): Promise<string | null> {
  try {
    const stats = await lstat(root, { bigint: true });
    return stats.isDirectory() ? idOf(stats) : null;
  } catch {
    return null;
  }
}
