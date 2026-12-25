// `remotra shell`: opens the project's panel in the browser of this computer, reading this folder through the local server
// of `server.ts`. The command itself ends at once: the server is a process of its own, without a terminal, found again by
// the record of this copy, so a second `remotra shell` only opens the panel again. `remotra shell stop` ends it. The
// address that opens carries the port and the secret after the `#`, which goes to no server; it is never printed, not
// even in `--json`, and never an argument of a process.
import { spawn } from "node:child_process";
import { join } from "node:path";
import {
  type ShellRecord,
  checkServer,
  claimRecord,
  clearBroken,
  dropRecord,
  mayLive,
  newSecret,
  readRecord,
} from "./registry.ts";
import { STATE_DIRECTORY } from "../state.ts";
import { endOpening, openPrivately } from "./opening.ts";
import { type ShellIdentity, startShellServer } from "./server.ts";

/** The page that sends the browser to the panel. */
export const OPENING_FILE = join(STATE_DIRECTORY, "shell-open.html");

/** A server nobody has asked anything for this long ends by itself. */
export const IDLE_MS = 8 * 60 * 60 * 1000;
/** How often the server looks at its own record: gone, or another's, and it ends. */
const RECORD_LOOK_MS = 250;
const START_MS = 20_000;
const STOP_MS = 5_000;
/** How long a server that does not answer is asked again before it is said. */
const SILENT_MS = 2_000;

export interface ShellContext {
  readonly identity: ShellIdentity;
  /** The origin of Remotra's app in the project's environment. */
  readonly appOrigin: string;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The server itself, in the process `remotra shell` starts: it returns when it ended. */
export async function serve(
  { identity, appOrigin }: ShellContext,
  idleMs = IDLE_MS,
): Promise<"ended" | "taken"> {
  const { root } = identity;
  const secret = newSecret();
  const server = await startShellServer({ identity, appOrigin, secret });
  const record: ShellRecord = {
    ...identity,
    port: server.port,
    pid: process.pid,
    started_at: new Date().toISOString(),
    launch_secret: secret,
  };
  const told = new AbortController();
  const tell = () => told.abort();
  process.once("SIGTERM", tell);
  process.once("SIGINT", tell);
  try {
    if (!claimRecord(root, record)) return "taken";
    while (
      !told.signal.aborted &&
      readRecord(root)?.launch_secret === secret &&
      Date.now() - server.lastUsed() < idleMs
    ) {
      endOpening(root, OPENING_FILE);
      await pause(RECORD_LOOK_MS);
    }
    return "ended";
  } finally {
    process.off("SIGTERM", tell);
    process.off("SIGINT", tell);
    // the page of another run is left to that one
    if (readRecord(root)?.launch_secret === secret) endOpening(root, OPENING_FILE, true);
    dropRecord(root, secret);
    await server.close();
  }
}

/** The record of the server of this copy that answers now; one left by a crash, or copied with a folder, is erased.
 * `silent`: something at its port does not answer, and the process of the server may still be there. */
async function running({
  identity,
  appOrigin,
}: ShellContext): Promise<ShellRecord | "silent" | null> {
  // prettier-ignore
  const record = readRecord(identity.root);
  if (record === null) {
    clearBroken(identity.root);
    return null;
  }
  const until = Date.now() + SILENT_MS;
  let answer = await checkServer(record, identity, appOrigin);
  while (answer === "silent" && Date.now() < until) {
    await pause(200);
    answer = await checkServer(record, identity, appOrigin);
  }
  if (answer === "silent" && mayLive(record)) return "silent";
  if (answer === "mine") return record;
  dropRecord(identity.root, record.launch_secret);
  return null;
}

export interface StartOptions {
  /** The running file of this CLI, which the new process runs again. */
  readonly cliPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** How long the start is waited for; tests shorten it. */
  readonly startMs?: number;
}

/** Starts the server in a process of its own and waits for it to answer; `null` when it could not start. */
async function start(context: ShellContext, options: StartOptions): Promise<ShellRecord | null> {
  let over = false;
  const child = spawn(process.execPath, [options.cliPath, "shell", "serve"], {
    cwd: context.identity.root,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: options.env as NodeJS.ProcessEnv,
  });
  child.on("error", () => (over = true));
  child.on("exit", () => (over = true));
  const until = Date.now() + (options.startMs ?? START_MS);
  try {
    while (Date.now() < until) {
      // its own, or the one of another `remotra shell` of this copy that came first
      const found = readRecord(context.identity.root);
      if (found && (await checkServer(found, context.identity, context.appOrigin)) === "mine")
        return found;
      if (over) return null;
      await pause(50);
    }
    // what is said to not have started does not start later: this is the process started just above, and no other
    child.kill();
    return null;
  } finally {
    child.unref();
  }
}

export type OpenResult =
  | { readonly kind: "opened"; readonly started: boolean }
  | { readonly kind: "no_browser" | "not_started" | "not_answering" };

/** The panel's address: the port, the secret and the copy go after the `#`. */
const addressOf = ({ identity, appOrigin }: ShellContext, record: ShellRecord): string =>
  `${appOrigin}/open/${encodeURIComponent(identity.project_id)}/docs#shell=${record.port}.${record.launch_secret}&checkout=${encodeURIComponent(identity.checkout_ref)}`;

export async function openShell(
  context: ShellContext,
  options: StartOptions & { readonly openBrowser: (url: string) => Promise<boolean> },
): Promise<OpenResult> {
  const found = await running(context);
  // `remotra shell stop` ends it, whatever it is that does not answer
  if (found === "silent") return { kind: "not_answering" };
  const record = found ?? (await start(context, options));
  if (!record) return { kind: "not_started" };
  const { root } = context.identity;
  if (await openPrivately(root, OPENING_FILE, addressOf(context, record), options.openBrowser))
    return { kind: "opened", started: found === null };
  // nobody will read through the one that was just started
  if (found === null) await stopShell(context);
  return { kind: "no_browser" };
}

/**
 * Ends the server of this copy, and only it: who answers is compared first, then the secret, and only then is its record
 * erased, which is what makes it end. No process is ever ended by its number, which may be another program's by now.
 */
export async function stopShell(
  context: ShellContext,
): Promise<"stopped" | "not_running" | "not_stopped"> {
  const found = await running(context);
  if (!found) return "not_running";
  const record = found === "silent" ? readRecord(context.identity.root) : found;
  if (!record) return "stopped";
  endOpening(context.identity.root, OPENING_FILE, true);
  dropRecord(context.identity.root, record.launch_secret);
  const until = Date.now() + STOP_MS;
  while (Date.now() < until) {
    const answer = await checkServer(record, context.identity, context.appOrigin);
    if (answer !== "mine" && answer !== "silent") return "stopped";
    await pause(50);
  }
  return "not_stopped";
}
