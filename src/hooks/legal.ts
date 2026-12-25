// `remotra legal open [--minutes N]` and `remotra legal close`, the author's decision on finding 70. In
// Antigravity the legal/ guard denies, because the agent's `auto` and `accept-edits` modes approve an `ask` by
// themselves (finding 70, 1.5.32). The person opens legal/ for a limited time from their own terminal: a local window in
// `graph/.local/remotra-cli/` (outside Git), which the graph/ guard denies to the agent's file tools and to the shell
// writes it recognizes. The command refuses without a terminal on stdin, and, since a wrapper fakes one (`script`
// gives a pseudo-terminal), it opens only after the person types back a random code it shows: an agent's shell call
// returns its output only when the command has ended, so the agent never sees the code in time to answer it. An agent
// that writes a program to read the code and answer it is the same declared limit as one that writes the marker by hand.
import { randomInt } from "node:crypto";
import { join } from "node:path";
import { removeInside } from "../inside.ts";
import type { MessageKey } from "../messages.ts";
import { STATE_DIRECTORY } from "../state.ts";
import { findProjectRoot, readJsonFile, writeJsonFile } from "./state.ts";

export const LEGAL_OPEN_FILE = join(STATE_DIRECTORY, "legal-open.json");
export const LEGAL_DEFAULT_MINUTES = 10;
export const LEGAL_MAX_MINUTES = 60;
const MINUTE_MS = 60_000;

interface LegalWindow {
  readonly opened_at?: unknown;
  readonly expires_at?: unknown;
}

/** The end of the open window, or null: no window, unreadable, expired, or longer than the maximum (never written by
 * the command, so not the person's). */
export function legalOpenUntil(root: string, now: number): number | null {
  const window = readJsonFile<LegalWindow>(root, LEGAL_OPEN_FILE);
  const expires = typeof window?.expires_at === "string" ? Date.parse(window.expires_at) : Number.NaN; // prettier-ignore
  if (Number.isNaN(expires)) return null;
  return expires > now && expires - now <= LEGAL_MAX_MINUTES * MINUTE_MS ? expires : null;
}

export interface LegalOutcome {
  readonly exitCode: number;
  readonly key: MessageKey;
  readonly params?: Record<string, string | number>;
  readonly data?: Record<string, unknown>;
  readonly result: string;
}

export interface LegalContext {
  readonly cwd: string;
  readonly now: number;
  /** Stdin is a terminal: the person typed the command, not an agent through its shell. */
  readonly personTerminal: boolean;
  /** Shows the code to the person and returns the line they type (null: no answer, the input closed or timed out). */
  readonly confirm: (code: string) => Promise<string | null>;
}

/** The code's letters: no 0/O, 1/I/L, so the person reads it without doubt. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 4;
const newCode = (): string =>
  Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");

const usage: LegalOutcome = { exitCode: 2, key: "legal_usage", result: "usage" };

/** `--minutes N`: a whole number from 1 to the maximum; absent, the default; anything else, null. */
function minutesOf(args: readonly string[]): number | null {
  const at = args.indexOf("--minutes");
  if (at < 0) return LEGAL_DEFAULT_MINUTES;
  const raw = args[at + 1] ?? "";
  if (!/^\d+$/.test(raw)) return null;
  const minutes = Number(raw);
  return minutes >= 1 && minutes <= LEGAL_MAX_MINUTES ? minutes : null;
}

const clockTime = (ms: number): string => new Date(ms).toTimeString().slice(0, 5);

export async function legalCommand(
  args: readonly string[],
  context: LegalContext,
): Promise<LegalOutcome> {
  const sub = args[args.indexOf("legal") + 1];
  if (sub !== "open" && sub !== "close") return usage;
  const root = findProjectRoot(context.cwd);
  if (root === null) return { exitCode: 2, key: "legal_no_project", result: "no_project" };
  if (sub === "close") {
    // closing never opens anything, so it needs no terminal
    removeInside(root, LEGAL_OPEN_FILE);
    return { exitCode: 0, key: "legal_closed", result: "closed" };
  }
  if (!context.personTerminal) return { exitCode: 2, key: "legal_not_terminal", result: "not_terminal" }; // prettier-ignore
  const minutes = minutesOf(args);
  if (minutes === null) return usage;
  const code = newCode();
  const typed = await context.confirm(code);
  if ((typed ?? "").trim().toUpperCase() !== code) return { exitCode: 2, key: "legal_not_confirmed", result: "not_confirmed" }; // prettier-ignore
  const expires = context.now + minutes * MINUTE_MS;
  const window = { opened_at: new Date(context.now).toISOString(), expires_at: new Date(expires).toISOString() }; // prettier-ignore
  writeJsonFile(root, LEGAL_OPEN_FILE, window);
  return { exitCode: 0, key: "legal_opened", params: { minutes, until: clockTime(expires) }, result: "opened", data: { minutes, ...window } }; // prettier-ignore
}
