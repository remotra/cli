// The local files of the hooks, in `graph/.local/remotra-cli/` (outside Git): the marks, written by the events, which may run in parallel (losing one only repeats a
// summary); the install record, written only by `install` and `remove`; and `launch.json`, the path of the installed
// CLI. Each write goes through a temporary file and an atomic rename, so a reader never sees half a file.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Locale, localeOfTag } from "../messages.ts";
import { STATE_DIRECTORY, writeStateFile } from "../state.ts";

export const MARKS_FILE = join(STATE_DIRECTORY, "hooks-marks.json");
export const INSTALL_FILE = join(STATE_DIRECTORY, "hooks-install.json");
export const LAUNCH_FILE = join(STATE_DIRECTORY, "launch.json");

export interface StoredAttention {
  readonly generation: number | null;
  readonly digest: string;
  readonly items: readonly AttentionItem[];
  readonly received_at: string;
}

export interface AttentionItem {
  readonly code: string;
  readonly count: number;
  readonly addresses: readonly string[];
  /** Of what waits for the person, how many stopped the work, as the server says it. */
  readonly stops?: number;
}

export interface SessionMark {
  readonly last_shown_digest: string | null;
  readonly last_shown_at: string | null;
  /** Turns (or responses) since the summary was last shown, for the bounded repetition. */
  readonly shown_count_since: number;
  /** The last set the person was told about at the end of a turn. */
  readonly last_noticed_digest?: string | null;
}

export interface HookMarks {
  readonly delivered_at: string | null;
  readonly dirty_since: string | null;
  readonly last_edit_at?: string | null;
  /** The CLI version the server last refused as below its minimum (`cli_version_unsupported`); cleared by a sync
   * that passes. The hooks of that version count as inactive here. */
  readonly cli_below_minimum?: { readonly version: string; readonly minimum: string } | null;
  /** The digest of the files under `dossier/`, by size and time, at the last shell call, to see a shell edit there. */
  readonly dossier_view?: string | null;
  readonly attention: StoredAttention | null;
  readonly sessions: Readonly<Record<string, SessionMark>>;
  readonly cli_line: { readonly last_shown_digest: string | null; readonly last_shown_at: string | null; readonly shown_count_since?: number }; // prettier-ignore
  /** The automatic sync after edits: when a hook started it again (`catchup_at`), when it began syncing and how it
   * ended (`ok`, or the reason). A turn hook reads it to restart an overdue sync once and to say a failed one. */
  readonly auto_sync?: {
    readonly catchup_at?: string | null;
    readonly started_at?: string | null;
    readonly finished_at?: string | null;
    readonly result?: string | null;
  };
}

export const EMPTY_MARKS: HookMarks = {
  delivered_at: null,
  dirty_since: null,
  attention: null,
  sessions: {},
  cli_line: { last_shown_digest: null, last_shown_at: null },
};

export type Group = "context" | "turn" | "sync" | "git" | "guards";
export const GROUPS: readonly Group[] = ["context", "turn", "sync", "git", "guards"];

export interface InstalledFile {
  readonly path: string;
  readonly created: boolean;
  readonly before_sha256: string | null;
  readonly after_sha256: string;
  /** The bytes before the install, so that `remove` returns them exactly (base64; null when the file was created). */
  readonly before_content: string | null;
}

export interface InstallRecord {
  /** When the person said no to every group (`--consent none`): the hooks are decided, and none is installed. */
  readonly declined_at?: string;
  readonly agents: readonly {
    readonly agent: string;
    readonly groups: readonly Group[];
    /** The CLI that made the install; absent from one before 1.0.0. */
    readonly cli_version?: string;
    readonly files: readonly InstalledFile[];
  }[];
}

export interface LaunchInfo {
  readonly cli_path: string;
}

/** Reads a JSON file of the state; a missing or unreadable one is `null` (the caller starts from empty). */
export function readJsonFile<T>(root: string, file: string): T | null {
  try {
    const value = JSON.parse(readFileSync(join(root, file), "utf8")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as T)
      : null;
  } catch {
    return null;
  }
}

/** Writes a file of the state through a temporary file and an atomic rename (the folder ignores itself in Git). */
export function writeJsonFile(root: string, file: string, value: unknown): void {
  writeStateFile(root, file, value);
}

export function readMarks(root: string): HookMarks {
  const marks = readJsonFile<Partial<HookMarks>>(root, MARKS_FILE);
  if (!marks) return EMPTY_MARKS;
  return {
    ...EMPTY_MARKS,
    ...marks,
    sessions: typeof marks.sessions === "object" && marks.sessions !== null ? marks.sessions : {},
    cli_line: marks.cli_line ?? EMPTY_MARKS.cli_line,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Writes the marks, dropping the session marks older than a day. */
export function writeMarks(root: string, marks: HookMarks, now: number): void {
  const sessions = Object.fromEntries(
    Object.entries(marks.sessions).filter(([, mark]) => {
      const at = Date.parse(mark.last_shown_at ?? "");
      return Number.isNaN(at) || now - at < DAY_MS;
    }),
  );
  writeJsonFile(root, MARKS_FILE, { ...marks, sessions });
}

export const readInstall = (root: string): InstallRecord | null => {
  const record = readJsonFile<InstallRecord>(root, INSTALL_FILE);
  return record && Array.isArray(record.agents) ? record : null;
};

export const readLaunch = (root: string): LaunchInfo | null => {
  const launch = readJsonFile<LaunchInfo>(root, LAUNCH_FILE);
  return launch && typeof launch.cli_path === "string" ? launch : null;
};

/** The project's language (`authoring_locale` of `remotra.json`) for the lines the person reads, or the fallback. */
export function projectLocale(root: string, fallback: Locale): Locale {
  try {
    return localeOfTag((JSON.parse(readFileSync(join(root, "remotra.json"), "utf8")) as { authoring_locale?: unknown }).authoring_locale) ?? fallback; // prettier-ignore
  } catch {
    return fallback;
  }
}

/** Walks up from a folder to the project root, the folder with `remotra.json`. */
export function findProjectRoot(start: string): string | null {
  let folder = start;
  for (;;) {
    if (existsSync(join(folder, "remotra.json"))) return folder;
    const up = dirname(folder);
    if (up === folder) return null;
    folder = up;
  }
}
