// The folder's facts in batches: the outline of each file that changed since `base_generation`, the paths that left and,
// complete in every upload, the relations, the reviews (only the comparison fields), the declarations and the
// warnings. No batch exceeds the limits; a file that alone exceeds a limit is left out, with the `file_over_limit`
// warning. The content never leaves here: only digests, keys and addresses.
import { createHash, randomUUID } from "node:crypto";
import { relative, sep } from "node:path";
import { BATCH_BUDGET, itemBytes, prepareFacts, type PreparedFacts } from "./graph/outline.ts";
import { type LoadedProfile, loadProfiles } from "./graph/facts.ts";
import { digestOf } from "./graph/records.ts";
import type { LocalState } from "./state.ts";
import { CLI_VERSION } from "./version.ts";

/** The limits of a batch: the CLI never sends above them. */
export const FACTS_LIMITS = {
  maxFilesPerBatch: 500,
  maxBatchBytes: 4_000_000,
  maxUnitsPerFile: 5_000,
  maxKeyLength: 120,
  maxRelationsPerFile: 5_000,
} as const;

/** A path in the folder that cannot be read (permission, a file that vanished midway): the relative one, never the absolute. */
export class UnreadablePath extends Error {
  readonly path: string;
  constructor(path: string) {
    super("unreadable");
    this.path = path;
  }
}

/** The folder's facts, by the given profiles; a path without permission becomes `UnreadablePath`, with the relative path. */
export const collectFacts = (root: string, profiles?: readonly LoadedProfile[]): PreparedFacts => readable(root, () => prepareFacts(root, profiles)); // prettier-ignore

/** The profiles of the folder, read once for the whole command. */
export const collectProfiles = (root: string): LoadedProfile[] => readable(root, () => loadProfiles(root)); // prettier-ignore

function readable<T>(root: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (
      err &&
      (err.code === "EACCES" || err.code === "EPERM" || err.code === "ENOENT") &&
      typeof err.path === "string"
    )
      throw new UnreadablePath(relative(root, err.path).split(sep).join("/") || ".");
    throw error;
  }
}

export interface PublishedFacts {
  readonly generation: number;
  readonly files: Readonly<Record<string, string>>;
  readonly meta?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * What the server is known to have, for `planBatches`. A file of an upload that was never answered has no known digest: it
 * goes again if it is in the folder, and as removed if it is not.
 */
export function knownFacts(state: LocalState): PublishedFacts | null {
  const unconfirmed = state.unconfirmed ?? [];
  if (!state.facts_ref && !unconfirmed.length) return null;
  return {
    generation: state.facts_ref?.generation ?? 0,
    files: { ...state.files, ...Object.fromEntries(unconfirmed.map((path) => [path, ""])) },
    ...(state.meta ? { meta: state.meta } : {}),
    ...(state.headers ? { headers: state.headers } : {}),
  };
}

/**
 * The mark of what a document sends of its header; `undefined` when it sends nothing of it. Which keys go is the profile's
 * to say, and a new profile changes that without changing the document.
 */
const headerMark = (frontmatter: Record<string, unknown> | undefined): string | undefined =>
  frontmatter && Object.keys(frontmatter).length
    ? createHash("sha256").update(JSON.stringify(frontmatter)).digest("hex").slice(0, 16)
    : undefined;

/** The marks of every document that sends something of its header. */
export const headerMarks = (facts: PreparedFacts): Record<string, string> =>
  Object.fromEntries(
    [...facts.outlines].flatMap(([path, { frontmatter }]) => {
      const mark = headerMark(frontmatter);
      return mark === undefined ? [] : [[path, mark]];
    }),
  );

/**
 * The mark of each document as this folder would send it now, whatever its own digest: what the profile gives it and what it
 * sends of its header. An upload goes on only while what it already sent has the marks of now.
 */
export const sentMarks = (facts: PreparedFacts): Record<string, string> => {
  const headers = headerMarks(facts);
  return Object.fromEntries(
    [...facts.outlines].map(([path, outline]) => [
      path,
      `${outlineMeta(outline, facts.note_paths?.has(path)).slice(0, 16)}.${headers[path] ?? ""}`,
    ]),
  );
};

/** The files a batch says something of. */
export const pathsIn = (items: readonly Record<string, unknown>[]): string[] =>
  items.flatMap(
    (item) =>
    "outlines" in item ? [(item.outlines as { path: string }).path] : "removed" in item ? [item.removed as string] : [], // prettier-ignore
  );

/** The key of what the index reads from the outline without changing the file digest: the applied profile and the role. A change of
 * profile, attachment or declaration changes the node without changing the file, and the outline is sent again. The line
 * numbers of the outline are included too: the local state of an earlier CLI does not have them, and the first
 * `remotra sync` after it sends all the outlines again, since the facts stored before did not have them. */
export const outlineMeta = (
  outline: {
    profile: unknown;
    role: unknown;
    line_count: unknown;
    head_end: unknown;
    journal_line: unknown;
  },
  ofNote = false,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        FACTS_FORMAT,
        outline.profile,
        outline.role,
        outline.line_count,
        outline.head_end,
        outline.journal_line,
        // a file that becomes a note, or part of one, goes again without its text, even when the file itself did not change
        ...(ofNote ? ["note"] : []),
      ]),
    ) // prettier-ignore
    .digest("hex");

/**
 * The version of the facts format this CLI sends, stored in the local state inside the key of each outline
 * (`outlineMeta`): the CLI that adds the `excerpt_digest` of the sections (a digest of each section's normalized excerpt)
 * bumps the version, and the first `remotra sync` after the update sends all the outlines again, since the facts
 * stored before did not have it. `nt1`: a note sends nothing of its body, and the outlines an earlier CLI sent of it are
 * replaced the same way. `ru1`: an upload of an earlier CLI, cut short and resumed over a folder that had changed, could
 * leave the server without a file, or with an old text of it, and this state sure that all was well; everything goes again,
 * once, so nobody has to find out.
 */
export const FACTS_FORMAT = "facts/1+xd1+nt1+ru1";

export interface BatchPlan {
  /** The digest of each file that goes in the outline, for the local state after it is published. */
  readonly files: Record<string, string>;
  /** The key of the profile and role of each file (`outlineMeta`), for the local state after it is published. */
  readonly meta: Record<string, string>;
  /** The mark of what each document sends of its header (`headerMark`), for the local state after it is published. */
  readonly headers: Record<string, string>;
  /** The digest of the complete lists (relations, reviews, declarations and warnings), for `remotra sync --last`. */
  readonly lists: string;
  readonly batches: Record<string, unknown>[][];
  readonly outlines: number;
  readonly removed: string[];
}

/**
 * Splits the facts into batches: the outlines of the changed files (up to 500 files, counting the removed ones, and up
 * to the byte budget), and then the complete lists, which the server joins when it publishes. `skip` are the paths
 * already accepted in an interrupted upload, with the digest that was sent: they are left out of this split.
 */
// oxlint-disable-next-line eslint/complexity -- 24, predates the rule; revisit when the function changes
export function planBatches(
  facts: PreparedFacts,
  previous: PublishedFacts | null,
  skip: Readonly<Record<string, string>> = {},
): BatchPlan {
  const before = previous?.files ?? {};
  const files: Record<string, string> = {};
  const meta: Record<string, string> = {};
  const headers = headerMarks(facts);
  const beforeMeta = previous?.meta ?? {};
  const changed: unknown[] = [];
  for (const [path, outline] of [...facts.outlines].toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    files[path] = outline.digest;
    meta[path] = outlineMeta(outline, facts.note_paths?.has(path));
    if (skip[path] === outline.digest) continue;
    // a state of an earlier CLI says nothing of the headers: only a document with a block, which no earlier one sent, goes
    // again for it
    const sameHeader = previous?.headers ? previous.headers[path] === headers[path] : !facts.blocks?.has(path); // prettier-ignore
    if (before[path] === outline.digest && beforeMeta[path] === meta[path] && sameHeader) continue;
    changed.push(outline);
  }
  const omitted = new Set(facts.omitted.map((o) => o.path));
  // what was not read (the `read_failed` warning) does not count as removed: neither the file nor what was in the folder
  const unread = (path: string) =>
    facts.read_failed.some((p) => path === p || path.startsWith(`${p}/`));
  const removed = Object.keys(before)
    .filter((path) => !(path in files) && !omitted.has(path) && !(path in skip) && !unread(path))
    .toSorted();
  type Item = {
    list: "outlines" | "removed" | "relations" | "reviews" | "declarations" | "warnings";
    value: unknown;
    file: boolean;
  };
  const items: Item[] = [
    ...changed.map((value) => ({ list: "outlines" as const, value, file: true })),
    ...removed.map((value) => ({ list: "removed" as const, value, file: true })),
    ...facts.relations.map((r) => ({
      list: "relations" as const,
      value: {
        edge_id: r.edge_id,
        type: r.type,
        source: r.source,
        // oxlint-disable-next-line no-control-regex -- a target with a control character is not sent
        target: /^[^\s\u0000-\u001f\u007f]{1,1200}$/.test(r.target) ? r.target : null,
        declared_by: r.declared_by,
        origin: r.origin,
        definition_digest: r.definition_digest,
        // the full form: names and values of closed lists
        target_ref: r.target_ref,
        producer: r.producer,
        inverted: r.inverted,
        context: r.context,
        source_lifecycle: r.source_lifecycle,
        amends_state: r.amends_state,
        applied_by: r.applied_by,
        locator_line: r.locator_line,
        located_anchor: r.located_anchor,
      },
      file: false,
    })),
    ...facts.reviews.map((value) => ({ list: "reviews" as const, value, file: false })),
    ...facts.declarations.map((value) => ({ list: "declarations" as const, value, file: false })),
    ...facts.warnings.map((value) => ({ list: "warnings" as const, value, file: false })),
  ];
  const batches: Record<string, unknown>[][] = [];
  let current: Item[] = [];
  let bytes = 0;
  let filesInBatch = 0;
  const perDeclarer = new Map<string, number>();
  const flush = () => {
    batches.push(current.map((item) => ({ [item.list]: item.value })));
    current = [];
    bytes = 0;
    filesInBatch = 0;
    perDeclarer.clear();
  };
  for (const item of items) {
    const bytesOfItem = itemBytes(item.value);
    const declarer =
      item.list === "relations" ? (item.value as { declared_by: string }).declared_by : null;
    const declared = declarer ? (perDeclarer.get(declarer) ?? 0) : 0;
    if (
      current.length &&
      (bytes + bytesOfItem > BATCH_BUDGET ||
        (item.file && filesInBatch >= FACTS_LIMITS.maxFilesPerBatch) ||
        declared >= FACTS_LIMITS.maxRelationsPerFile)
    )
      flush();
    current.push(item);
    bytes += bytesOfItem;
    if (item.file) filesInBatch++;
    if (declarer) perDeclarer.set(declarer, (perDeclarer.get(declarer) ?? 0) + 1);
  }
  if (current.length || !batches.length) flush();
  const complete = items.filter((item) => !item.file).map(({ list, value }) => ({ list, value }));
  return {
    files,
    meta,
    headers,
    lists: digestOf(complete),
    batches,
    outlines: changed.length,
    removed,
  };
}

export interface BatchInput {
  readonly projectId: string;
  readonly checkoutRef: string;
  readonly baseGeneration: number | null;
  readonly uploadId: string;
  readonly index: number;
  readonly last: boolean;
  readonly items: readonly Record<string, unknown>[];
  /** Whether the agent hooks are active on this copy; absent sends nothing. */
  readonly hooksState?: "active" | "inactive";
}

/** The body of `POST /v1/facts` for a batch: the `cli/1` envelope and the `FactsBatch`. */
export function buildBatch({
  projectId,
  checkoutRef,
  baseGeneration,
  uploadId,
  index,
  last,
  items,
  hooksState,
}: BatchInput) {
  const lists = { outlines: [] as unknown[], removed: [] as unknown[], relations: [] as unknown[], reviews: [] as unknown[], declarations: [] as unknown[], warnings: [] as unknown[] }; // prettier-ignore
  for (const item of items)
    for (const [list, value] of Object.entries(item)) lists[list as keyof typeof lists].push(value);
  return {
    contract_version: "cli/1" as const,
    cli_version: CLI_VERSION,
    client_request_id: randomUUID(),
    purpose: "remotra sync",
    facts_version: 1 as const,
    project_id: projectId,
    checkout_ref: checkoutRef,
    base_generation: baseGeneration,
    part: { upload_id: uploadId, index, last },
    ...lists,
    ...(hooksState ? { hooks_state: hooksState } : {}),
  };
}
