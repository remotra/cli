// The one place through which the CLI creates, replaces and deletes files of a project. A project folder may come from
// someone else, so a path of it is only a name until each folder on the way has been looked at: a symbolic link (or a
// Windows junction, which Node reports as one) may lead anywhere. Nothing here ever leaves the project.
//
// - A folder that is a link to another folder of the project is followed; one that leads outside, or nowhere, is
//   refused, and so is one that leads into Git's own folder.
// - A file the CLI generates is never written through a link (`refuse`). A file that belongs to the person, where the
//   CLI only adds its entries, is written where its link leads, when that is inside the project (`follow`).
// - The text goes to a new file with a random name, created exclusively, and takes the final name by a rename, which
//   replaces a link instead of going through it. The folder is looked at again after the new file exists: if a folder
//   on the way was swapped meanwhile, either that check sees it or the rename finds no file to move.
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/** A path of the project where the CLI neither reads nor writes: nothing was written, created or deleted there. */
export class OutsideProject extends Error {
  /** The path as the project names it, with `/`. */
  readonly path: string;
  /** `outside_project`: it leads outside. `link_refused`: a link in the place of a file of the CLI, or Git's own folder. */
  readonly reason: "outside_project" | "link_refused";
  constructor(path: string, reason: OutsideProject["reason"] = "outside_project") {
    super(reason);
    this.path = path.split(sep).join("/");
    this.reason = reason;
  }
}

/** What to do when the last part of the path is a link: refuse it, go where it leads, or treat the link itself. */
type LastLink = "refuse" | "follow" | "itself";

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;

const statOf = (path: string) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return null;
    throw error;
  }
};

/** The path relative to the real base, or null when it is not in it. */
function below(realBase: string, real: string): string | null {
  const rel = relative(realBase, real);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

const inGit = (rel: string) => rel.split(/[\\/]/).some((part) => part.toLowerCase() === ".git");

/** Where a link leads, when it is inside the base and not in Git's own folder. */
function followed(realBase: string, link: string, asked: string, shown: string): string {
  let real: string;
  try {
    real = realpathSync.native(link);
  } catch {
    throw new OutsideProject(shown); // it leads nowhere: writing through it would create a file no one looked at
  }
  const inside = below(realBase, real);
  if (inside === null) throw new OutsideProject(shown);
  if (inGit(inside) && !inGit(asked)) throw new OutsideProject(shown, "link_refused");
  return real;
}

/** The real path where `rel` lands in the base; the parts that do not exist yet stay as they are written. */
function landing(base: string, rel: string, last: LastLink): string {
  const parts = rel
    .split(sep === "\\" ? /[\\/]/ : "/")
    .filter((part) => part !== "" && part !== ".");
  if (isAbsolute(rel) || parts.includes("..")) throw new OutsideProject(rel);
  const realBase = realpathSync.native(base);
  if (!parts.length && last !== "follow") throw new OutsideProject(rel); // the base itself is not a file of it
  let current = realBase;
  for (const [n, part] of parts.entries()) {
    const next = join(current, part);
    const shown = parts.slice(0, n + 1).join("/"); // the link itself, for whoever looks for it
    if (!statOf(next)?.isSymbolicLink()) current = next;
    else if (n < parts.length - 1 || last === "follow")
      current = followed(realBase, next, rel, shown);
    else if (last === "refuse") {
      followed(realBase, next, rel, shown); // one that leads outside is refused as that
      throw new OutsideProject(shown, "link_refused");
    } else current = next;
  }
  return current;
}

/** Where the path really is in the base, relative to it and with `/`; null when it leads outside. */
export function realRelative(base: string, rel: string): string | null {
  try {
    const real = landing(base, rel, "follow");
    return relative(realpathSync.native(base), real).split(sep).join("/");
  } catch (error) {
    if (error instanceof OutsideProject) return null;
    throw error;
  }
}

/** Whether the path, wherever its links lead, stays in the base; one that does not exist yet counts by its folders. */
export function staysInside(base: string, rel: string, last: LastLink = "follow"): boolean {
  try {
    landing(base, rel, last);
    return true;
  } catch (error) {
    if (error instanceof OutsideProject) return false;
    throw error;
  }
}

/** Refuses the first of the paths that leaves the base, before anything is done with any of them. */
export function requireInside(base: string, rels: readonly string[], last: LastLink = "follow") {
  for (const rel of rels) landing(base, rel, last);
}

/** Refuses a folder of the project's work that is Git's own, however it is written. */
export function requireOutsideGit(rels: readonly string[]): void {
  for (const rel of rels) if (inGit(rel)) throw new OutsideProject(rel, "link_refused");
}

/** Creates the folders that are missing, one at a time, and gives back the real path of the last one. */
function realFolder(base: string, folder: string, rel: string): string {
  const realBase = realpathSync.native(base);
  let current = realBase;
  for (const part of (below(realBase, folder) ?? "..").split(sep).filter(Boolean)) {
    current = join(current, part);
    if (statOf(current) === null)
      try {
        mkdirSync(current);
      } catch (error) {
        if (codeOf(error) !== "EEXIST") throw error; // another process created it meanwhile
      }
    if (statOf(current)?.isSymbolicLink()) throw new OutsideProject(rel);
  }
  const real = realpathSync.native(current);
  if (below(realBase, real) === null) throw new OutsideProject(rel);
  return real;
}

/** Whether the file just opened is the one at that path of the folder: false when a folder on the way was swapped. */
function isThere(folder: string, path: string, fd: number): boolean {
  try {
    // the file's own number, whole; never the volume's, which Node on Windows may give in two sizes by the two calls
    const mine = fstatSync(fd, { bigint: true }).ino;
    return realpathSync.native(folder) === folder && lstatSync(path, { bigint: true }).ino === mine;
  } catch {
    return false;
  }
}

/** Creates the folder, and the ones on the way, inside the base. */
export function makeFolderInside(base: string, rel: string): void {
  realFolder(base, landing(base, rel, "follow"), rel);
}

export interface WriteInside {
  /** The permissions of a new file; without it, the system's default. One the CLI alone writes always gets them. */
  readonly mode?: number;
  /** A file the person owns: written where its link leads inside the base. */
  readonly owned?: boolean;
}

/** Writes the whole file, or nothing, at a path of the base. */
export function writeInside(
  base: string,
  rel: string,
  data: string | Buffer,
  options: WriteInside = {},
): void {
  const target = landing(base, rel, options.owned ? "follow" : "refuse");
  const folder = realFolder(base, dirname(target), rel);
  const path = join(folder, basename(target));
  // a file that is there keeps its permissions, and one made read-only is refused by the system, as in a plain write
  const kept = options.mode === undefined || options.owned ? statOf(path)?.mode : undefined;
  if (kept !== undefined) accessSync(path, constants.W_OK);
  const temp = join(folder, `.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(temp, "wx", options.mode ?? 0o666);
  try {
    let sound: boolean;
    try {
      writeFileSync(fd, data);
      sound = isThere(folder, temp, fd);
    } finally {
      closeSync(fd);
    }
    if (!sound) throw new OutsideProject(rel);
    if (kept !== undefined) chmodSync(temp, kept & 0o777);
    try {
      renameSync(temp, path);
    } catch (error) {
      if (codeOf(error) === "ENOENT") throw new OutsideProject(rel); // the folder was swapped after the check
      throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Creates a file that must not exist yet, with `mode` when given; false when the name is taken, by a link too. */
export function createInside(base: string, rel: string, data: string, mode = 0o666): boolean {
  const target = landing(base, rel, "itself");
  const folder = realFolder(base, dirname(target), rel);
  const path = join(folder, basename(target));
  let fd: number;
  try {
    fd = openSync(path, "wx", mode);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  }
  try {
    if (!isThere(folder, path, fd)) {
      rmSync(path, { force: true });
      throw new OutsideProject(rel);
    }
    writeFileSync(fd, data);
    return true;
  } finally {
    closeSync(fd);
  }
}

/** Deletes a file of the base, if it is there; a link is deleted itself, never what it leads to. */
export function removeInside(base: string, rel: string): void {
  rmSync(landing(base, rel, "itself"), { force: true });
}
