// One command of this machine at a time renews the saved login. The server takes the token of a login only once, and the
// login is of the machine, not of a folder: the command that comes second waits for the first and uses what it saved,
// however long the server takes to answer it.
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { credentialsFile } from "./credentials.ts";

const LOOK_MS = 100;
/** Longer than a renewal takes: the answer of the server, which is waited for 15 s, and the system's tools. */
const OLD_MS = 30_000;
/** A lock dated later than this from now says nothing of when it was made: the clock was changed. */
const AHEAD_MS = 5_000;
/** Whatever the lock says, nobody waits longer. */
const WAIT_MS = OLD_MS + 5_000;

/**
 * Whether the command that made the lock ended without letting it go: its process is gone, or its date is no longer one of
 * a renewal. Throws when what has that name is no lock.
 */
function isOver(lock: string): boolean {
  const at = lstatSync(lock);
  if (!at.isFile()) throw new Error("no lock");
  const age = Date.now() - at.mtimeMs;
  if (age > OLD_MS || age < -AHEAD_MS) return true;
  const pid = Number(readFileSync(lock, "utf8"));
  if (!Number.isInteger(pid) || pid <= 0) return false; // it is being written at this moment
  try {
    process.kill(pid, 0); // only asks
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Runs `renew` when no other command is renewing, or after waiting for the one that is: it may have saved another login
 * meanwhile. Where there can be no lock, or one that is over cannot be taken out, the renewal goes on without it at once.
 */
export async function renewAlone<R>(
  env: Readonly<Record<string, string | undefined>>,
  sleep: (ms: number) => Promise<void>,
  renew: () => Promise<R>,
): Promise<R> {
  const lock = join(dirname(credentialsFile(env)), "renewal.lock");
  const own = String(process.pid);
  // not the clock of the machine, which may be set back during the wait
  const until = performance.now() + WAIT_MS;
  let mine = false;
  try {
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
    while (!mine && performance.now() < until) {
      try {
        writeFileSync(lock, own, { flag: "wx", mode: 0o600 });
        mine = true;
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      try {
        if (isOver(lock)) {
          rmSync(lock, { force: true });
          continue;
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
        continue; // it was let go meanwhile
      }
      await sleep(LOOK_MS);
    }
  } catch {
    // no lock here
  }
  try {
    return await renew();
  } finally {
    if (mine)
      try {
        // one that took too long may have lost it to another command, whose lock stays
        if (readFileSync(lock, "utf8") === own) rmSync(lock, { force: true });
      } catch {
        // the next command sees that this process is gone
      }
  }
}
