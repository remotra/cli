// The record of the local server of this working copy, in its local state (`graph/.local/remotra-cli/shell.json`, out of
// Git, readable only by the user): the port, the process and the secret of the run. A tool finds its server by the record
// of its own copy, never by a known port, and asks who answers to prove it knows the secret, which it never sends. Another
// identity, no proof, or no answer, is a refusal, never a try on another port.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { createInside, removeInside, staysInside } from "../inside.ts";
import { STATE_DIRECTORY } from "../state.ts";
import { LOOPBACK_ADDRESS, PASS_HEADER, type ShellIdentity, passOf, proofOf } from "./server.ts";

export const SHELL_FILE = join(STATE_DIRECTORY, "shell.json");

export interface ShellRecord extends ShellIdentity {
  readonly port: number;
  /** To be read by a person, and to know whether the run ended: nothing is ever done to a process by its number. */
  readonly pid: number;
  readonly started_at: string;
  readonly launch_secret: string;
}

export const newSecret = (): string => randomBytes(32).toString("base64url");
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** The record of the folder, or `null` when there is none or it is not one; never one that leads outside the project. */
export function readRecord(root: string): ShellRecord | null {
  try {
    if (!staysInside(root, SHELL_FILE, "refuse")) return null;
    const value = JSON.parse(readFileSync(join(root, SHELL_FILE), "utf8")) as ShellRecord | null;
    const whole =
      value?.kind === "shell" &&
      Number.isInteger(value.port) &&
      value.port > 0 &&
      value.port < 65_536 &&
      typeof value.launch_secret === "string" &&
      SECRET.test(value.launch_secret);
    return whole ? value : null;
  } catch {
    return null;
  }
}

/** Takes the place of the record; `false` when another run already has it. */
export function claimRecord(root: string, record: ShellRecord): boolean {
  createInside(root, join(STATE_DIRECTORY, ".gitignore"), "*\n");
  return createInside(root, SHELL_FILE, `${JSON.stringify(record, null, 2)}\n`, 0o600);
}

/** Erases the record, only while it is still the one of `secret`. */
export function dropRecord(root: string, secret: string): void {
  if (readRecord(root)?.launch_secret === secret) removeInside(root, SHELL_FILE);
}

/** Half of a file is being written by another run for a moment; what stays like that is no record. */
const WRITING_MS = 2_000;
/** Erases what is there and is no record. */
export function clearBroken(root: string): void {
  try {
    const age = Date.now() - lstatSync(join(root, SHELL_FILE)).mtimeMs;
    if (readRecord(root) === null && age > WRITING_MS) removeInside(root, SHELL_FILE);
  } catch {
    // there is none
  }
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}
/** Longer than the system takes to say that nobody listens at a port, which on Windows is some two seconds. */
const ANSWER_MS = 5_000;
/** Asks the server at a port of this computer. `nobody`: nothing listens there. `silent`: something does, and it does not
 * answer. */
export function askServer(
  port: number,
  path: string,
  headers: Readonly<Record<string, string>>,
): Promise<Answer | "nobody" | "silent"> {
  return new Promise((resolve) => {
    const request = get(
      { host: LOOPBACK_ADDRESS, port, path, headers, agent: false, timeout: ANSWER_MS },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= 64 * 1024) return void chunks.push(chunk);
          resolve({ status: response.statusCode ?? 0, body: null });
          request.destroy();
        });
        response.on("end", () => {
          try {
            const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            resolve({ status: response.statusCode ?? 0, body });
          } catch {
            resolve({ status: response.statusCode ?? 0, body: null });
          }
        });
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", ({ code }: NodeJS.ErrnoException) => {
      // an answer that is no HTTP is an answer, and not of this server
      if (code?.startsWith("HPE_")) resolve({ status: 0, body: null });
      resolve(code === "ECONNREFUSED" ? "nobody" : "silent");
    });
    request.on("close", () => resolve("silent"));
  });
}

/**
 * Whether there may still be a process with the number of the record. It only asks, and ends nothing: the number may be of
 * another program by now, and a refusal to say (the sandbox of an agent) counts as yes.
 */
export function mayLive({ pid }: ShellRecord): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const KEYS = ["kind", "project_id", "checkout_ref", "root"] as const;

type Checked = "mine" | "other" | "gone" | "silent";

/** Whether the server at the port of the record proves, for a value made now, that it knows the secret of the record. */
async function provesSecret(record: ShellRecord, appOrigin: string): Promise<Checked> {
  const challenge = newSecret();
  const said = await askServer(record.port, `/identity?challenge=${challenge}`, {
    origin: appOrigin,
  });
  if (said === "nobody") return "gone";
  if (said === "silent") return "silent";
  const proof = (said.body as { proof?: unknown } | null)?.proof;
  const given = Buffer.from(typeof proof === "string" ? proof : "", "base64url");
  const expected = proofOf(record.launch_secret, challenge);
  return given.length === expected.length && timingSafeEqual(given, expected) ? "mine" : "other";
}

/**
 * Whether the server of the record is the one of this copy: first the proof that it knows the secret, then who it says it
 * is, and the proof again, since the run may have ended in between and what said it be another program. `other`: something
 * else answers at that port. `gone`: nothing is there. `silent`: something is, and it does not answer now; it may be the one
 * of this copy, and is never taken for one that ended.
 */
export async function checkServer(
  record: ShellRecord,
  mine: ShellIdentity,
  appOrigin: string,
): Promise<Checked> {
  const proves = await provesSecret(record, appOrigin);
  if (proves !== "mine") return proves;
  const who = await askServer(record.port, "/identity", { [PASS_HEADER]: passOf(record.launch_secret) }); // prettier-ignore
  if (who === "nobody") return "gone";
  if (who === "silent") return "silent";
  const identity = who.body as Record<string, unknown> | null;
  if (!KEYS.every((key) => identity?.[key] === mine[key])) return "other";
  return provesSecret(record, appOrigin);
}
