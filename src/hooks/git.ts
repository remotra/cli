// The Git hooks, for any agent and for the person. `pre-commit` reads only the files of Git's index (never the working
// tree): it refuses a secret pattern, a `.env` or `.env.*` (except `.env.example`) and a record of `graph/records/`
// outside the engine's schema. `pre-push` reads the facts of the whole tree with the CLI's local resolver and refuses a
// declared relation whose target does not exist. The message says the file and the reason, never the content; both
// write nothing when they pass.
import { basename } from "node:path";
import { readGit, runGit } from "../program.ts";
import { recordErrors } from "../graph/record-schema.ts";
import { LocalGraph } from "../graph/resolve.ts";
import { type Locale, format } from "../messages.ts";
import { COMMIT_SECRETS } from "../secrets.ts";
import { isEnvFile } from "./guards.ts";

export interface GitHookOutput {
  readonly exitCode: number;
  readonly stderr: string;
}

const PASS: GitHookOutput = { exitCode: 0, stderr: "" };
/** How long the commit may wait for the search of the files that are read whole. */
const SEARCH_MS = 10_000;
/** The largest graph record that is read for its schema. */
const MAX_RECORD = 2 * 1024 * 1024;

/** One staged file, by its path and the object that goes in, and what the search found. */
interface StagedFile {
  readonly path: string;
  readonly object: string;
  /** The kind of secret found; `null`, none; `undefined`, it was not searched to the end. */
  secret?: string | null;
}

/** Every staged file of the repository, whatever folder of it the project is in (`diff.relative`). */
const DIFF_OPTIONS = [
  "-c",
  "diff.relative=false",
  "diff",
  "--cached",
  "--no-color",
  "--no-ext-diff",
  // a converter named by the repository would run, and what it answers would be searched instead of what goes in
  "--no-textconv",
  "--no-renames",
  // a submodule is a commit of another repository: nothing of it goes in here
  "--ignore-submodules=all",
  // `T`: a link whose place a regular file took
  "--diff-filter=ACMT",
];

/**
 * The staged changes, from the index against `HEAD`: the exact names and objects from `--raw -z` (NUL-separated, never
 * quoted, so a tab or a double quote in a name hides nothing) and the lines each file adds from one `-U0` patch, whose
 * file sections come in the same order. The patch is parsed by its hunks: after `@@ -a,b +c,d @@`, every `+` line is
 * content, even one that reads `+++ ` (an added line beginning with `++ `). A secret already in Git before this commit
 * is not this commit's. Two process starts in all (each costs, on Windows above all), and two more when a file has to be
 * searched whole: one Git calls binary, also when the project's `.gitattributes` says so of a text.
 */
async function stagedFiles(root: string, until: number): Promise<StagedFile[] | null> {
  const opts = { cwd: root, maxBuffer: 256 * 1024 * 1024 };
  const raw = runGit([...DIFF_OPTIONS, "--raw", "--no-abbrev", "-z"], opts);
  if (raw.status !== 0) return null;
  const files = rawFiles(raw.stdout);
  const diff = runGit([...DIFF_OPTIONS, "-U0", "--src-prefix=a/", "--dst-prefix=b/"], opts); // prettier-ignore
  const sections = diff.status === 0 ? patchSections(diff.stdout) : [];
  // a patch too large, or that does not line up with the names (a link that became a file has two sections): all whole
  const aligned = sections.length === files.length;
  if (aligned)
    for (const [n, file] of files.entries())
      if (!sections[n]!.binary) file.secret = secretIn(sections[n]!.added.join("\n"));
  await searchWhole(root, files.filter((file) => file.secret === undefined), until); // prettier-ignore
  return files;
}

/** The files of a `--raw -z` answer: `:<modes> <old object> <new object> <status>`, then the path. */
function rawFiles(answer: string): StagedFile[] {
  const parts = answer.split("\0");
  const out: StagedFile[] = [];
  for (let n = 0; n + 1 < parts.length; n += 2)
    out.push({ path: parts[n + 1]!, object: parts[n]!.split(" ")[3]! });
  return out;
}

/** One pass for every pattern; which one it was is asked only when one is there. */
const ANY_SECRET = new RegExp(COMMIT_SECRETS.map((s) => `(?:${s.pattern.source})`).join("|"));
const named = (text: string): string | null =>
  ANY_SECRET.test(text) ? (COMMIT_SECRETS.find((s) => s.pattern.test(text))?.name ?? null) : null;
/** The text as it is, where a NUL ends a word; and without the NULs, for one of two bytes per character. */
const secretIn = (text: string): string | null =>
  named(text) ?? (text.includes("\0") ? named(text.replaceAll("\0", "")) : null);

/** What is kept of the text before, so that a secret cut between two pieces is seen; a longer one may not be. */
const OVERLAP = 8192;

/**
 * Searches the whole content of the files as Git gives it, piece by piece, from the smallest to the largest, so that a
 * large one never keeps another out; what is left when the time ends stays unsearched. The files are asked for by their
 * objects: no name can get in the way.
 */
async function searchWhole(root: string, files: readonly StagedFile[], until: number) {
  if (!files.length) return;
  const answer = runGit(["cat-file", "--batch-check=%(objectsize)"], { cwd: root, input: files.map((f) => `${f.object}\n`).join("") }); // prettier-ignore
  const sizes = (answer.stdout ?? "").split("\n").map((line) => (/^\d+$/.test(line) ? Number(line) : null)); // prettier-ignore
  const queue = files
    .map((file, n) => ({ file, size: sizes[n] ?? null }))
    .filter((entry): entry is { file: StagedFile; size: number } => entry.size !== null)
    .toSorted((a, b) => a.size - b.size);
  if (!queue.length) return;
  let at = 0;
  let head = ""; // the line with the size, before each content
  let left = -1; // the bytes still due of this content; -1 while its line is read
  let kept = "";
  let found: string | null = null;
  const end = () => {
    queue[at++]!.file.secret = found;
    [left, kept, found] = [-1, "", null];
  };
  const read = (piece: Buffer) => {
    let from = 0;
    while (from < piece.length && at < queue.length) {
      if (left < 0) {
        const line = piece.indexOf(10, from);
        head += piece.toString("latin1", from, line < 0 ? piece.length : line);
        if (line < 0) return;
        from = line + 1;
        left = Number(head) + 1; // and the line break after it
        head = "";
      }
      const part = piece.subarray(from, from + left);
      from += part.length;
      left -= part.length;
      if (found === null) {
        const text = kept + part.toString("latin1");
        found = secretIn(text);
        kept = text.slice(-OVERLAP);
        if (found !== null) queue[at]!.file.secret = found; // said even if the time ends in this file
      }
      if (left === 0) end();
    }
  };
  await readGit(["cat-file", "--batch=%(objectsize)"], { cwd: root, input: queue.map((q) => `${q.file.object}\n`).join(""), until }, read); // prettier-ignore
}

interface Section {
  readonly added: string[];
  binary: boolean;
}
/** The old and new lines still due in the current hunk. */
interface Hunk {
  left: number;
  right: number;
}

/** The file sections of a `-U0` patch, in order: the lines each adds, and whether Git called it binary. */
function patchSections(patch: string): Section[] {
  const out: Section[] = [];
  const hunk: Hunk = { left: 0, right: 0 };
  for (const line of patch.split("\n")) {
    if (hunk.left > 0 || hunk.right > 0) hunkLine(line, hunk, out.at(-1));
    else headerLine(line, hunk, out);
  }
  return out;
}

/** A line inside a hunk: every `+` line is content, whatever follows it. */
function hunkLine(line: string, hunk: Hunk, file: Section | undefined): void {
  // "\ No newline at end of file" takes no count
  if (line[0] === "+") file?.added.push(line.slice(1));
  if (line[0] === "+" || line[0] === " ") hunk.right--;
  if (line[0] === "-" || line[0] === " ") hunk.left--;
}

/** A line between hunks: a new file section, a hunk header with its counts, or the binary mark. */
function headerLine(line: string, hunk: Hunk, out: Section[]): void {
  if (line.startsWith("diff --git ")) out.push({ added: [], binary: false });
  else if (!out.length) return;
  else if (line.startsWith("@@ ")) {
    const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    hunk.left = counts ? Number(counts[1] ?? "1") : 0;
    hunk.right = counts ? Number(counts[2] ?? "1") : 0;
  } else if (line.startsWith("Binary files ") || line === "GIT binary patch") out.at(-1)!.binary = true; // prettier-ignore
}

/** The whole staged content of one file (only the graph records need it, for the schema). */
function stagedBlob(root: string, path: string): string | null {
  const blob = runGit(["cat-file", "blob", `:0:${path}`], { cwd: root, maxBuffer: MAX_RECORD * 2 }); // prettier-ignore
  return blob.status === 0 ? blob.stdout : null;
}

const safe = (path: string) => [...path].map((c) => (c < " " || c === "\u007f" ? "?" : c)).join("");

/** How many ways a graph record leaves the engine's schema; none for any other file. */
function recordProblems(root: string, path: string): number {
  const record = /^graph\/records\/(reviews|operations|attachments)\/[^/]+\.json$/.exec(path);
  if (!record) return 0;
  try {
    return recordErrors(record[1]!, JSON.parse(stagedBlob(root, path) ?? "")).length;
  } catch {
    return 1;
  }
}

/** The person reads these lines in the terminal: in the project's language. */
export async function preCommit(
  root: string,
  locale: Locale = "en",
  budget = SEARCH_MS,
): Promise<GitHookOutput> {
  const files = await stagedFiles(root, Date.now() + budget);
  // the commit goes on, and the person knows that nobody looked
  if (files === null)
    return { exitCode: 0, stderr: `${format(locale, "git_commit_not_searched")}\n` };
  const problems: string[] = [];
  const unread: string[] = [];
  for (const { path, secret } of files) {
    if (isEnvFile(basename(path))) {
      problems.push(format(locale, "git_problem_env", { path: safe(path) }));
      continue;
    }
    if (secret === undefined) unread.push(safe(path));
    if (secret) problems.push(format(locale, "git_problem_secret", { path: safe(path), kind: secret })); // prettier-ignore
    const errors = recordProblems(root, path);
    if (errors) problems.push(format(locale, "git_problem_record", { path: safe(path), count: errors })); // prettier-ignore
  }
  const skipped = unread.length
    ? `${format(locale, "git_commit_unread", { count: unread.length, paths: `${unread.slice(0, 5).join(", ")}${unread.length > 5 ? ", …" : ""}` })}\n`
    : "";
  if (!problems.length) return { exitCode: 0, stderr: skipped };
  return { exitCode: 1, stderr: `${format(locale, "git_commit_refused")}\n${problems.map((p) => `- ${p}`).join("\n")}\n${format(locale, "git_commit_unstage")}\n${skipped}` }; // prettier-ignore
}

export function prePush(root: string, locale: Locale = "en"): GitHookOutput {
  let graph: LocalGraph;
  try {
    graph = new LocalGraph(root);
  } catch {
    // a folder the CLI cannot read as a project: the push goes on (help fails open)
    return PASS;
  }
  const broken = [...graph.edges.values()].filter((e) => e.fact.origin === "declared" && e.resolution === "missing"); // prettier-ignore
  if (!broken.length) return PASS;
  const lines = broken.slice(0, 20).map((e) => `- ${format(locale, "git_problem_relation", { path: safe(e.fact.declared_by), key: safe(e.fact.key) })}`); // prettier-ignore
  const more = broken.length > 20 ? `\n- +${broken.length - 20}` : "";
  return { exitCode: 1, stderr: `${format(locale, "git_push_refused", { count: broken.length })}\n${lines.join("\n")}${more}\n` }; // prettier-ignore
}
