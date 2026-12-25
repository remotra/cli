// The folder's `remotra.json` (the account's `project_id`) and the local state of the working copy, in
// `graph/.local/remotra-cli/state.json`: outside Git, with no new folder at the project root. The folder's `.gitignore`
// ignores everything, even without the one in `graph/`. It stores the `checkout_ref`, the `facts_ref` of the last
// published upload and its digests; never the token.
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { join, parse as parsePath, type posix, sep } from "node:path";
import { claimIdentity } from "./copies.ts";
import { removeInside, requireInside, writeInside } from "./inside.ts";
import { runGit } from "./program.ts";

export const STATE_DIRECTORY = join("graph", ".local", "remotra-cli");

export interface LocalState {
  readonly project_id: string;
  readonly checkout_ref: string;
  /** The real root of the folder where the `checkout_ref` was created (`realpath`): without it (state written by an
   * earlier version), the first read stores the current root, without changing the `checkout_ref`. */
  readonly root?: string;
  readonly facts_ref: { readonly checkout_ref: string; readonly generation: number } | null;
  readonly files: Readonly<Record<string, string>>;
  /** The project's current stage, as the server said at the last published upload (`stage.ts` reads it). */
  readonly stage?: "docs" | "design" | "dev";
  /** What the index reads from the outline and does not change the file digest (the applied profile and the role):
   * its key per path, from the last published upload. Without it (state from an earlier CLI), everything is sent again. */
  readonly meta?: Readonly<Record<string, string>>;
  /** The mark of what each document sent of its header, from the last published upload; absent from an earlier CLI. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The digest of the complete lists of the last published upload (`last-ref.ts`); absent from an earlier CLI. */
  readonly lists?: string;
  /** The links of `dossier/` that hid a document or a folder at the last sync (`remotra shell` lists by the same rule): a
   * browser that reads the folder itself never says that there is one. */
  readonly links?: readonly string[];
  /** The files of the uploads whose publication was asked for and whose answer never came: the server may have them as
   * they were sent, or not. The digests above say nothing of them, so they go again, or go as removed. Written before the
   * last batch leaves, and gone with the next answer; even empty, it says that `facts_ref` may not be the latest. */
  readonly unconfirmed?: readonly string[];
  /** The upload in progress: resumed by the `upload_id` of the batch after the last accepted one. */
  readonly upload?: {
    readonly upload_id: string;
    readonly base_generation: number | null;
    readonly accepted_index: number;
    /** The digest of each file already accepted in this upload. */
    readonly sent: Readonly<Record<string, string>>;
    /** The files already accepted as removed in this upload; absent from an earlier CLI. */
    readonly removed?: readonly string[];
    /** The digest of the complete lists, once a batch with a part of them was accepted: other lists start the upload over. */
    readonly lists?: string;
    /** The facts format of the CLI that sent them: another one starts the upload over, so nothing an earlier CLI sent
     * stays in what this one publishes. */
    readonly format?: string;
    /** The mark of each document already accepted, as it was sent (`sentMarks`); absent from an earlier CLI. */
    readonly marks?: Readonly<Record<string, string>>;
  } | null;
}

export async function readProjectId(root: string): Promise<string | null> {
  try {
    const manifest = JSON.parse(await readFile(join(root, "remotra.json"), "utf8")) as unknown;
    const projectId = (manifest as { project_id?: unknown } | null)?.project_id;
    return typeof projectId === "string" && projectId.length > 0 && projectId.length <= 128
      ? projectId
      : null;
  } catch {
    return null;
  }
}

export async function readState(root: string): Promise<LocalState | null> {
  try {
    return JSON.parse(
      await readFile(join(root, STATE_DIRECTORY, "state.json"), "utf8"),
    ) as LocalState;
  } catch {
    return null;
  }
}

const IGNORE_FILE = join(STATE_DIRECTORY, ".gitignore");
const STATE_FILE = join(STATE_DIRECTORY, "state.json");
/** Every file the CLI keeps in the state folder, in this file and in `hooks/`. */
const STATE_FILES = ["state.json", ".gitignore", "hooks-marks.json", "hooks-install.json", "launch.json", "legal-open.json", "shell.json", "shell-open.html"].map((name) => join(STATE_DIRECTORY, name)); // prettier-ignore

/** Refuses a state folder, or a file of it, that leads outside the project, before a command starts its work. */
export function requireState(root: string): void {
  // the id that names the account's project is this folder's, never one read through a link outside
  requireInside(root, ["remotra.json", STATE_DIRECTORY]);
  requireInside(root, STATE_FILES, "refuse");
}

/** Writes a file of the state, readable only by its owner; the folder ignores itself in Git. */
export function writeStateFile(root: string, file: string, value: unknown): void {
  if (textOf(join(root, IGNORE_FILE)) !== "*\n") writeInside(root, IGNORE_FILE, "*\n");
  writeInside(root, file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

const textOf = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

export async function writeState(root: string, state: LocalState): Promise<void> {
  writeStateFile(root, STATE_FILE, state);
  sweepMarks(root);
}

export const newState = (projectId: string, root?: string): LocalState => ({
  project_id: projectId,
  checkout_ref: randomUUID(),
  ...(root === undefined ? {} : { root }),
  facts_ref: null,
  files: {},
});

/**
 * The identity of the working copy, checked before it is used:
 * - `same`: the current root is the stored one, or the stored one is another name of this folder, or the state had no root
 *   (then the current one is stored);
 * - `moved`: another root, without the origin folder, or with it already holding another `checkout_ref`: the
 *   `checkout_ref` stays, and the new root is stored, with no line in the terminal;
 * - `copied`: another root, with the origin folder existing and the same `checkout_ref` in its state: this folder gets
 *   a new `checkout_ref` and restarts the facts from zero; the original is not touched. So does a folder whose stored root
 *   is one that is never looked at (`mayLookAt`), for it may still be there;
 * - `shared`: another folder of this machine has this identity too, and nothing says which one is the original
 *   (`copies.ts`): this one gets a new `checkout_ref`, as a copy does, and the other is not touched;
 * - `unreadable`: the origin state exists and cannot be read (permission, or an error other than "does not exist"):
 *   nothing is stored, because treating it as absent would make a copy pass as a move.
 */
export type Identity =
  | { readonly kind: "same" | "moved" | "copied"; readonly state: LocalState }
  | { readonly kind: "shared"; readonly state: LocalState; readonly other: string }
  | { readonly kind: "unreadable"; readonly path: string };

/** The name of the file that asks the disk whether two names are one folder, and how long it can be of use. */
const MARK = "same-folder-";
const MARK_MS = 60_000;

/**
 * Whether the recorded root opens this same folder, under another name: a link, the short name of Windows, other capitals,
 * an accent written another way. Names say nothing of that, and the number of a folder is not there on every disk, so the
 * disk is asked: a file put here, with a name nobody else has, is seen there only when they are one folder. Any doubt says
 * that they are two: a folder that starts its facts over is a bother, and two with one identity mix their facts.
 */
function opensThisFolder(here: string, recorded: string, sees: (path: string) => boolean): boolean {
  const mark = join(STATE_DIRECTORY, `${MARK}${randomUUID()}`);
  try {
    writeInside(here, mark, "", { mode: 0o600 });
    return sees(join(recorded, mark));
  } catch {
    return false;
  } finally {
    quietly(() => removeInside(here, mark));
  }
}

const quietly = (work: () => void): void => {
  try {
    work();
  } catch {
    // a mark that could not be written, or taken out: the next write of the state tries again
  }
};

/** Takes out the marks of a command that ended before it did: none is needed for a minute, and one of another command may
 * be in use right now. */
function sweepMarks(root: string): void {
  quietly(() => {
    for (const name of readdirSync(join(root, STATE_DIRECTORY)).filter((one) =>
      one.startsWith(MARK),
    ))
      quietly(() => {
        const mark = join(STATE_DIRECTORY, name);
        if (Date.now() - lstatSync(join(root, mark)).mtimeMs > MARK_MS) removeInside(root, mark);
      });
  });
}

/** A name Windows keeps for a device, alone or before a dot, in any folder. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:[.:]|$)/i;

/**
 * Whether the recorded root may be looked at. The state may have come with the project, in a commit, and on Windows asking
 * about the address of another machine already sends it the person's sign-in. So there it is a folder of a drive, which has
 * its letter because the person gave it one, or of the network share where this folder is; never the address of another
 * share, a device or a path without its start. Any other counts as another folder, and nothing asks about it.
 */
export function mayLookAt(
  here: string,
  recorded: unknown,
  { parse, sep: slash }: Pick<typeof posix, "parse" | "sep"> = { parse: parsePath, sep },
): boolean {
  if (typeof recorded !== "string") return false;
  if (slash === "/") return recorded.startsWith("/");
  if (recorded.split(/[\\/]/).some((name) => DEVICE.test(name))) return false;
  if (/^[a-z]:[\\/]+[^\\/]/i.test(recorded)) return true;
  // only A to Z: other letters that become one of them, as the Kelvin sign, name another machine
  const shareOf = (path: string) => parse(path).root.replaceAll("/", "\\").replaceAll(/[A-Z]/g, (one) => one.toLowerCase()); // prettier-ignore
  return /^\\\\[^\\?.]/.test(shareOf(recorded)) && shareOf(recorded) === shareOf(here);
}

const isMissing = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** Whether Git tracks the state: it came with the project, or is about to go with it. */
const isTracked = (root: string): boolean =>
  runGit(["ls-files", "--error-unmatch", STATE_FILE.replaceAll("\\", "/")], { cwd: root })
    .status === 0;

/** Whether a folder has this identity in its state and is not the folder `here` under another name. */
function alsoHas(here: string, folder: string, ref: string, sees: (path: string) => boolean) {
  if (!mayLookAt(here, folder)) return false;
  let theirs: { checkout_ref?: unknown } | null;
  try {
    theirs = JSON.parse(readFileSync(join(folder, STATE_FILE), "utf8")) as { checkout_ref?: unknown } | null; // prettier-ignore
  } catch (error) {
    // one that is there and does not open may have it: two folders with one identity mix their facts
    return !isMissing(error) && !(error instanceof SyntaxError);
  }
  return theirs?.checkout_ref === ref && !opensThisFolder(here, folder, sees);
}

export async function resolveIdentity(
  cwd: string,
  state: LocalState,
  env: Readonly<Record<string, string | undefined>>,
  sees: (path: string) => boolean = existsSync,
): Promise<Identity> {
  const here = await realpath(cwd);
  const startOver = async (): Promise<LocalState> => {
    const own = newState(state.project_id, here);
    await writeState(cwd, own);
    claimIdentity(env, { cwd, here }, own.checkout_ref, () => false);
    return own;
  };
  const copied = async (): Promise<Identity> => ({ kind: "copied", state: await startOver() });
  /** Keeps the identity, unless another folder of this machine has it. */
  const keep = async (kind: "same" | "moved"): Promise<Identity> => {
    const other = claimIdentity(env, { cwd, here }, state.checkout_ref, (folder) => alsoHas(here, folder, state.checkout_ref, sees)); // prettier-ignore
    if (other !== null) return { kind: "shared", state: await startOver(), other };
    if (state.root === here) return { kind, state };
    const kept = { ...state, root: here };
    await writeState(cwd, kept);
    return { kind, state: kept };
  };
  if (state.root === undefined || state.root === here) return keep("same");
  if (!mayLookAt(here, state.root)) return copied();
  const originState = join(state.root, STATE_FILE);
  let origin: { checkout_ref?: unknown } | null = null;
  try {
    origin = JSON.parse(await readFile(originState, "utf8")) as { checkout_ref?: unknown } | null;
  } catch (error) {
    if (!isMissing(error)) return { kind: "unreadable", path: state.root };
  }
  if (origin !== null && origin.checkout_ref === state.checkout_ref)
    return opensThisFolder(here, state.root, sees) ? keep("same") : copied();
  // a state that Git brings is of whoever put it in the commit, and every clone would have that one identity
  return isTracked(cwd) ? copied() : keep("moved");
}
