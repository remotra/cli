// Which folder of this machine has each identity: one small file per `checkout_ref` in the user's configuration folder,
// with the folder's path and nothing else. The state of a folder only knows where its identity was made; when that place is
// gone, a folder that was moved and a copy of it say the same, and this is what tells one from the other. It never leaves
// this machine. Where it cannot be written, as in the sandbox of an agent, what the folder itself says is all there is.
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { credentialsFile, isConfigInsideProject, isInside } from "./credentials.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The reference is read from a file that may have come with the project: only its own form goes into a path. */
const REFERENCE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Whether the configuration is in the project, by whatever name each of the two is written. */
function isInProject(env: Env, names: readonly string[]): boolean {
  const folder = dirname(dirname(credentialsFile(env)));
  let real = folder;
  try {
    real = realpathSync.native(folder);
  } catch {
    // it does not exist yet: its home is what there is to look at
    try {
      real = realpathSync.native(dirname(folder));
    } catch {}
  }
  return names.some((name) => isConfigInsideProject(env, name) || isInside(real, name));
}

function noteOf(env: Env, names: readonly string[], checkoutRef: string): string | null {
  // without a home of the person nothing says where their configuration is
  if (!env.XDG_CONFIG_HOME && !env.HOME && !env.USERPROFILE) return null;
  if (!REFERENCE.test(checkoutRef) || isInProject(env, names)) return null;
  return join(dirname(credentialsFile(env)), "folders", checkoutRef);
}

const readNote = (note: string): string | null => {
  try {
    return readFileSync(note, "utf8").trim() || null;
  } catch {
    return null;
  }
};

/**
 * Says that this folder has the identity, unless another one that `stillHas` it said so first: then that one is the answer,
 * and nothing is written. `null`: it is this folder's.
 */
export function claimIdentity(
  env: Env,
  { cwd, here }: { readonly cwd: string; readonly here: string },
  checkoutRef: string,
  stillHas: (folder: string) => boolean,
): string | null {
  const note = noteOf(env, [cwd, here], checkoutRef);
  if (note === null) return null;
  try {
    mkdirSync(dirname(note), { recursive: true, mode: 0o700 });
    // two copies may ask at the same moment: only one creates the file
    writeFileSync(note, here, { flag: "wx", mode: 0o600 });
    return null;
  } catch {
    // it is there already, or cannot be written
  }
  const holder = readNote(note);
  if (holder === here) return null;
  if (holder !== null && stillHas(holder)) return holder;
  const temporary = `${note}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, here, { mode: 0o600 });
    renameSync(temporary, note);
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // nothing can be written there, and there is nothing to take out
    }
  }
  return null;
}
