// What a shell call may have changed under `dossier/`: the size and the times of each file there, as one digest
// (the time of the change too, which an edit that puts the other back does not hide). Git is not
// asked: to answer whether a file changed it may run the filters that the repository's configuration names, and the
// folder may have come with that configuration. A commit, a checkout or a reset writes the files it changes, so they show
// here too. No link is followed, except a `dossier/` that is itself a link to another
// folder of the project, as in the sync.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { realRelative } from "../inside.ts";
import { STATE_DIRECTORY } from "../state.ts";

/** The whole time a shell call's look may take. */
const BUDGET_MS = 1000;
/** Folders of tools, which the sync does not read either. */
const NOT_READ = new Set([".git", "node_modules"]);

export interface DossierView {
  readonly view: string;
  /** Whether a file is newer than the last upload: what the first look, with nothing to compare, goes by. */
  readonly newer: boolean;
}

const timeOf = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY; // never sent: there is nothing to be newer than
  }
};

/** Null without a `dossier/` folder, or past the time: then a shell edit is not seen (the file tools still mark). */
export function dossierView(root: string, now: () => number = Date.now): DossierView | null {
  const until = now() + BUDGET_MS;
  const sent = timeOf(join(root, STATE_DIRECTORY, "state.json"));
  const hash = createHash("sha256");
  let newer = false;
  const walk = (folder: string, shown: string): boolean => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).toSorted((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      if (now() > until) return false;
      if (entry.isDirectory()) {
        if (!NOT_READ.has(entry.name) && !walk(join(folder, entry.name), `${shown}/${entry.name}`)) return false; // prettier-ignore
        continue;
      }
      const stat = lstatSync(join(folder, entry.name));
      hash.update(`${shown}/${entry.name}\0${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}\0`);
      if (stat.mtimeMs > sent) newer = true;
    }
    return true;
  };
  try {
    const real = realRelative(root, "dossier");
    if (real === null || !walk(join(root, real), "dossier")) return null;
    return { view: hash.digest("hex"), newer };
  } catch {
    return null; // a file that left during the look, or a folder that does not open: the next call looks again
  }
}
