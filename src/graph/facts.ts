// The facts half for a folder: the file inventory, each Markdown file's outline (the document's three digests, the
// anchored sections, the codes, the criteria and the tasks) and the document identity, by the rule of graph engine
// 2.2.0. Nothing here resolves a relation or computes a review state: that is the index half, on the server.
import { createHash } from "node:crypto";
import {
  type Dirent,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { requireInside, requireOutsideGit } from "../inside.ts";
import { holdsPersonWords } from "../note-form.ts";
import {
  canonicalJson,
  classifyHref,
  DOCUMENT_LIMIT,
  GraphError,
  headCd1,
  headCd2,
  isRecord,
  KEY_RE,
  linesText,
  linkLines,
  linkNormalizedSpans,
  linkNormalizedWhole,
  type MarkdownDoc,
  normalizeText,
  parse,
  pyStrip,
  sha256Hex,
  spanDigest,
  spanNormalized,
  unitDigest,
  unitNormalized,
  unitSpans,
  unquote,
  wholeDigest,
  wholeNormalized,
  zeroFree,
  HEAD_SEPARATOR,
} from "./markdown.ts";
import {
  compileProfile,
  markersFor,
  matchClass,
  PatternSet,
  type Profile,
  type ProfileClass,
  ProfileError,
  ProfileSet,
} from "./profiles.ts";
import { declaredPaths, loadDeclarations } from "./declarations.ts";
import { type Attachment, formerNames, loadAttachments, operationMoves } from "./records.ts";
import type { DeclarationFile } from "./relations.ts";
import { withoutOuterLines } from "./strip.ts";

const INFRA_DIRS = new Set([".git", ".hg", ".svn", "node_modules", ".venv", "venv", "env", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox", ".nox", "dist", "build", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".parcel-cache", "coverage", ".coverage", "htmlcov", "target", "vendor", ".gradle", ".idea", ".terraform", ".serverless", "Pods", "DerivedData", ".expo"]); // prettier-ignore
const INFRA_FILES = new PatternSet([".DS_Store", "Thumbs.db", "*.pyc", "*.pyo", "*.swp", "*.log"]);
const SECRET_FILES = new PatternSet([".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "id_rsa*", "id_dsa*", "id_ecdsa*"]); // prettier-ignore
/**
 * Whether the name of a file says that it holds secrets, or the file is Git's own: asked of the file that is read, not
 * only of the link that leads to it, and without regard to case, which macOS and Windows ignore when they open it.
 */
export const isSecretPath = (real: string): boolean =>
  SECRET_FILES.match(real.toLowerCase()) || /(?:^|\/)\.git(?:\/|$)/i.test(real);
// the engine's readers: the limit of each one; above it, the file is `size_limit`
const READER_MAX = {
  markdown: 2_097_152,
  python: 2_097_152,
  text: 52_428_800,
  binary: 536_870_912,
} as const;
const TEXT_EXTENSIONS = [".txt", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".xml", ".csv", ".tsv", ".html", ".htm", ".css", ".scss", ".sass", ".less", ".sql", ".graphql", ".proto", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".vue", ".svelte", ".astro", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".rb", ".php", ".cs", ".swift", ".m", ".mm", ".c", ".h", ".cc", ".cpp", ".hpp", ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".lua", ".dart", ".ex", ".exs", ".erl", ".clj", ".r", ".jl", ".tf", ".hcl", ".gradle", ".lock", ".example", ".sample", ".template", ".env.example", ".gitignore", ".editorconfig", ".dockerignore", ".svg"]; // prettier-ignore
const TEXT_FILENAMES = new Set([
  "Dockerfile",
  "Makefile",
  "Procfile",
  "Gemfile",
  "Rakefile",
  "LICENSE",
  "README",
  "CODEOWNERS",
]);

export function readerFor(path: string): keyof typeof READER_MAX {
  const name = path.split("/").at(-1)!;
  const lower = name.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".py")) return "python";
  if (TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext)) || TEXT_FILENAMES.has(name)) return "text";
  return "binary";
}

function statSafe(abs: string): number {
  try {
    return statSync(abs).size;
  } catch {
    return 0;
  }
}
export const EPHEMERAL_PROJECT_ID = "00000000-0000-4000-8000-000000000000";

export interface Diagnostic {
  code: string;
  severity: "error" | "warning" | "info";
  path: string | null;
  entity: string | null;
}

export interface UnitFact {
  address: string;
  document_id: string;
  kind: "document" | "section" | "code";
  /** The engine's selector: `anchor`, `criterion` or `task` (the whole document, `null`). */
  selector_kind: string | null;
  key: string | null;
  path: string;
  line: number;
  end_line: number;
  level: number | null;
  /** The folded title, only on a section without an anchor. */
  fold: string | null;
  words: number;
  digest: string;
  normalized_digest: string | null;
  link_normalized_digest: string | null;
}

export interface DocumentFact {
  path: string;
  id: string | null;
  class: string | null;
  parts: string[];
  parent: string | null;
}

export interface ProjectConfig {
  project_id: string;
  layout: "project" | "legacy" | "ephemeral";
  roots: { dossier: string; codebase: string | null };
  exclusions: string[];
  auxiliary: string[];
  splitMode: boolean;
  /** The frontmatter profiles of `graph/project.json`: the first whose glob matches. */
  frontmatterProfiles: Record<string, unknown>[];
}

export interface FolderFacts {
  config: ProjectConfig;
  profiles: ProfileSet;
  /** Every inventory file, by relative path with `/`; `excluded` says why it is not read. */
  files: Map<string, { role: string; excluded: string | null }>;
  documents: DocumentFact[];
  units: UnitFact[];
  /** All units, including those of documents without an identity (`file:…#key`), which only local resolution uses. */
  allUnits: Set<string>;
  /** The units of documents without an identity, with their digests: they go in the file's outline, without an address. */
  technicalUnits: {
    address: string;
    path: string;
    key: string;
    line: number;
    digest: string;
    normalized_digest: string;
  }[];
  diagnostics: Diagnostic[];
  /** The outline read from each Markdown file (for relations, reviews and snapshots). */
  extractions: Map<string, Extraction>;
  /** The node of each file: the registered document's `id` or `file:<role>:<path>`. */
  fileNode: Map<string, string>;
  registered: Set<string>;
  sets: Map<string, string[]>;
  declarationFiles: DeclarationFile[];
  /** The target of a link by the identity of the file it points to (`⟦id⟧` or `⟦path⟧`), for the `cdl`. */
  linkToken: (docPath: string, dest: string) => string | null;
  /** The `inputs_digest` of each `_ds_graph.json` (`FactsBatch.declarations`). */
  declarationInputs: Map<string, string>;
  /** The valid attachments from `graph/records/attachments/`: identity and relations. */
  attachments: { attachment: Attachment; id: string; path: string | null }[];
  /** Destination → origin of the `reconcile` moves: the previous names for the `lookup`. */
  previous: Map<string, string>;
  /** The files and folders that could not be read (permission, a file that vanished midway): a read error, not a format one.
   * They go in the batch as the `read_failed` warning. */
  readFailed: string[];
}

// ------------------------------------------------------------------------------------------------ the configuration

/** The folders and the file of `graph/` that the facts are computed from: none of them leads outside the project. */
const GRAPH_PATHS = ["graph/project.json", "graph/profiles", "graph/records/reviews", "graph/records/snapshots", "graph/records/operations", "graph/records/attachments"]; // prettier-ignore

// oxlint-disable-next-line eslint/complexity -- 18, predates the rule; revisit when the function changes
export function readConfig(root: string): ProjectConfig {
  // what the folder says of itself never points this machine's other files out to whoever reads the facts
  requireInside(root, GRAPH_PATHS);
  const path = join(root, "graph", "project.json");
  let raw: Record<string, unknown> | null = null;
  try {
    raw = existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)
      : null;
  } catch {
    raw = null;
  }
  // a graph/project.json without the graph identity is not a configuration: the folder mode without graph/ applies
  if (
    raw &&
    typeof raw["project_id"] === "string" &&
    raw["roots"] &&
    typeof raw["roots"] === "object"
  ) {
    const roots = (raw["roots"] as Record<string, string | null>) ?? {};
    const schema = (raw["schema_version"] as number | undefined) ?? 1;
    const legacy = existsSync(join(root, "graph", "graph.py")) && schema < 2;
    const written = [roots["dossier"] ?? "dossier", ...(roots["codebase"] ? [roots["codebase"]] : [])]; // prettier-ignore
    requireInside(root, written);
    requireOutsideGit(written);
    return {
      project_id: raw["project_id"] as string,
      layout: legacy ? "legacy" : "project",
      roots: { dossier: roots["dossier"] ?? "dossier", codebase: roots["codebase"] ?? null },
      exclusions: (raw["exclusions"] as string[] | undefined) ?? [],
      auxiliary: (raw["auxiliary"] as string[] | undefined) ?? [],
      splitMode: !legacy || schema >= 2,
      frontmatterProfiles: Array.isArray(raw["frontmatter_profiles"])
        ? (raw["frontmatter_profiles"] as unknown[]).filter(isRecord)
        : [],
    };
  }
  requireInside(root, ["dossier"]);
  const dossier = existsSync(join(root, "dossier")) ? "dossier" : ".";
  return {
    project_id: EPHEMERAL_PROJECT_ID, layout: "ephemeral", roots: { dossier, codebase: null },
    exclusions: [], auxiliary: [], splitMode: true, frontmatterProfiles: [],
  }; // prettier-ignore
}

/** A file of `graph/profiles/` as it was read, once: what is asked about and what is obeyed are the same object. */
export interface LoadedProfile {
  /** The name of the file, without its ending. */
  readonly name: string;
  /** `null` when it is not a JSON object. */
  readonly raw: Record<string, unknown> | null;
}

export function loadProfiles(root: string): LoadedProfile[] {
  const folder = join(root, "graph", "profiles");
  if (!existsSync(folder)) return [];
  const loaded: LoadedProfile[] = [];
  for (const file of readdirSync(folder).toSorted()) {
    if (!file.endsWith(".json") || file.startsWith(".")) continue;
    const path = join(folder, file);
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) continue;
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    loaded.push({ name: file.slice(0, -5), raw: isRecord(raw) ? raw : null });
  }
  return loaded;
}

export function readProfiles(
  root: string,
  config: ProjectConfig,
  diagnostics: Diagnostic[],
  loaded: readonly LoadedProfile[] = loadProfiles(root),
): ProfileSet {
  const profiles: Profile[] = [];
  for (const { name, raw } of loaded)
    try {
      if (raw === null) throw new ProfileError(name);
      profiles.push(compileProfile(raw, name));
    } catch (error) {
      if (!(error instanceof ProfileError)) throw error;
      diagnostics.push({
        code: "profile_invalid",
        severity: "error",
        path: `graph/profiles/${name}.json`,
        entity: null,
      });
    }
  const base = config.roots.dossier === "." ? "" : config.roots.dossier;
  return new ProfileSet(profiles, base);
}

// -------------------------------------------------------------------------------------------------- the inventory

function dirExcluded(rel: string, name: string, patterns: readonly string[]): boolean {
  for (const pattern of patterns) {
    let base = pattern.replace(/\/+$/, "");
    if (base.endsWith("/**")) base = base.slice(0, -3);
    else if (base.endsWith("**")) continue;
    if (!base.includes("/")) {
      if (new PatternSet([base]).match(name)) return true;
    } else if (new PatternSet([base]).match(rel)) return true;
  }
  return false;
}

const TRIES = 3;
const BETWEEN_MS = 100;
export const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Something that the folder had just listed was gone when it was looked at: what was read so far is of no one moment. */
class Moved extends Error {}

/** One of the tries to read the folder while other programs may be changing it. */
export interface Try {
  /** On the last one, what is gone is told as not read: that never counts as removed. */
  readonly last: boolean;
  /** The roots that an earlier try found: one that is gone now was not absent, it left while it was being read. */
  readonly roots: Set<string>;
}

/**
 * Reads the folder, and again from the start, after a pause, when something went away in the middle. A temporary file is
 * then simply not there, and it is no error; a file that an editor is replacing is back; and a document or a folder that got
 * another name is read by the new one, and not only told to the server as removed by the old one.
 */
export function readStill<T>(read: (attempt: Try) => T): T {
  const roots = new Set<string>();
  for (let n = 1; n < TRIES; n++) {
    try {
      return read({ last: false, roots });
    } catch (error) {
      if (!(error instanceof Moved)) throw error;
    }
    pause(BETWEEN_MS);
  }
  return read({ last: true, roots });
}

/** Says that the folder moved, when the error is of something that is gone and there is still another try. */
export function throwIfMoved(error: unknown, { last }: Try): void {
  const { code } = (error ?? {}) as NodeJS.ErrnoException;
  // on Windows, a file that is being deleted is refused for a moment before it is gone
  const isGone = code === "ENOENT" || (process.platform === "win32" && code === "EPERM");
  if (isGone && !last) throw new Moved();
}
const LAST_TRY: Try = { last: true, roots: new Set() };

export function inventory(
  root: string,
  config: ProjectConfig,
  profiles: ProfileSet,
  readFailed: string[] = [],
  attempt: Try = LAST_TRY,
): FolderFacts["files"] {
  const entries = new Map<string, { role: string; excluded: string | null }>();
  const exclusions = new PatternSet(config.exclusions);
  const aux = new PatternSet(config.auxiliary);
  const realRoot = realpathSync(root);
  const classify = (rel: string, role: string, abs: string) => {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
      let real: string;
      try {
        real = realpathSync(abs);
      } catch {
        entries.set(rel, { role, excluded: "symlink_outside_scope" });
        return;
      }
      if (real !== realRoot && !real.startsWith(`${realRoot}/`)) {
        entries.set(rel, { role, excluded: "symlink_outside_scope" });
        return;
      }
      // the rules of the secrets and of the person's words look at the file that is read, not only at the name of the link
      const led = relative(realRoot, real).split(sep).join("/");
      if (isSecretPath(led) || holdsPersonWords(led, config.roots.dossier))
        return void entries.set(rel, { role, excluded: "secret" });
    }
    if (INFRA_FILES.match(rel)) return;
    if (isSecretPath(rel)) return void entries.set(rel, { role, excluded: "secret" });
    if (exclusions.match(rel))
      return void entries.set(rel, { role, excluded: "project_exclusion" });
    if (profiles.profiles.length) {
      if (profiles.declarationProfile(rel))
        return void entries.set(rel, { role, excluded: "declarations" });
      if (profiles.excluded(rel))
        return void entries.set(rel, { role, excluded: "profile_exclusion" });
    }
    const size = st.isSymbolicLink() ? statSafe(abs) : st.size;
    if (size > READER_MAX[readerFor(rel)])
      return void entries.set(rel, { role, excluded: "size_limit" });
    entries.set(rel, { role, excluded: null });
  };
  const walk = (baseRel: string, role: string, skip: Set<string>, auxOnly: boolean) => {
    const baseAbs = baseRel ? join(root, baseRel) : root;
    if (!existsSync(baseAbs)) {
      if (attempt.roots.has(baseRel)) readFailed.push(baseRel);
      return;
    }
    if (baseRel && !attempt.last) attempt.roots.add(baseRel);
    // oxlint-disable-next-line eslint/complexity -- 24, predates the rule; revisit when the function changes
    const visit = (dirRel: string, dirAbs: string) => {
      let listed: Dirent[];
      try {
        listed = readdirSync(dirAbs, { withFileTypes: true });
      } catch (error) {
        throwIfMoved(error, attempt);
        // a folder that cannot be read: the `read_failed` warning, and what was in it does not count as removed
        if (dirRel && unreadable(error)) return void readFailed.push(dirRel);
        throw error;
      }
      const children = listed.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const child of children) {
        const rel = dirRel ? `${dirRel}/${child.name}` : child.name;
        const abs = join(dirAbs, child.name);
        if (child.isDirectory()) {
          if (
            INFRA_DIRS.has(child.name) ||
            skip.has(rel) ||
            rel === "graph" ||
            rel.startsWith("graph/")
          )
            continue;
          if (dirExcluded(rel, child.name, config.exclusions)) continue;
          visit(rel, abs);
        } else if (child.isFile() || child.isSymbolicLink()) {
          if (child.name === ".git") continue;
          if (child.isSymbolicLink() && existsSync(abs) && lstatSync(abs).isSymbolicLink()) {
            try {
              if (realpathSync(abs) && readdirSafe(abs)) continue; // link to a folder: not followed
            } catch {
              // link quebrado: tratado como arquivo
            }
          }
          if (auxOnly && !aux.match(rel)) continue;
          if (entries.has(rel)) continue;
          try {
            classify(rel, role, abs);
          } catch (error) {
            throwIfMoved(error, attempt);
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            // told as not read, but for the names that never leave the folder: the ones that `classify` leaves out
            const isLeftOut = INFRA_FILES.match(rel) || isSecretPath(rel) || exclusions.match(rel) || profiles.excluded(rel); // prettier-ignore
            if (!isLeftOut) readFailed.push(rel);
          }
        }
      }
    };
    visit(baseRel === "." ? "" : baseRel, baseAbs);
  };
  const roots: [string, string][] = [["dossier", config.roots.dossier]];
  if (config.roots.codebase) roots.push(["codebase", config.roots.codebase]);
  for (const [role, rel] of roots) walk(rel === "." ? "" : rel, role, new Set(), false);
  if (config.auxiliary.length)
    walk("", "auxiliary", new Set([...roots.map(([, r]) => r), "graph"]), true);
  return new Map([...entries].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The read error (permission, a file that vanished midway), not a format one. */
export const unreadable = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM" || code === "ENOENT";
};

function readdirSafe(abs: string): boolean {
  try {
    readdirSync(abs);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------------------- the extraction

export interface Extraction {
  path: string;
  doc: MarkdownDoc;
  profile: Profile | null;
  cls: ProfileClass | null;
  drop: Set<string>;
  id: string | null;
  owner: "native" | "frontmatter" | null;
  digest: string;
  normalized: string;
  split: {
    parts?: string[];
    parent?: string;
    head?: { cd1: string; cd2: string };
    body?: { cd1: string; cd2: string };
  };
  units: ExtractedUnit[];
  /** The evidences of `graph.execution.evidence_refs`: the `evidence` unit of each one, with the criteria it verifies.
   * Only the key and the digest; the title, the command and the notes never leave here. */
  evidence: { key: string; criteria: string[]; digest: string }[];
  diagnostics: Diagnostic[];
  bytes: number;
}

interface ExtractedUnit {
  key: string;
  kind: string;
  selectorKind: string;
  line: number;
  endLine: number;
  spans: [number, number][];
  idSource: string | null;
  level: number | null;
  digest: string;
  normalized: string;
  /** The spec task mark (`[x]`); `null` outside tasks. */
  checked: boolean | null;
}

const EMPTY_DIGEST = `cd1:${sha256Hex("")}`;
const diag = (code: string, severity: Diagnostic["severity"], path: string | null, entity: string | null = null): Diagnostic => ({ code, severity, path, entity }); // prettier-ignore

export function headDrop(
  profile: Profile | null,
  cls: ProfileClass | null,
  fm: Record<string, unknown>,
): Set<string> {
  if (!profile) return new Set();
  const drop = new Set(profile.relationKeys);
  if (cls) {
    for (const key of cls.stateKeys) drop.add(key);
    const rule = cls.lifecycle;
    if (rule && rule.key in fm) {
      const value = fm[rule.key];
      const mapped = typeof value === "string" ? rule.values[value] : undefined;
      if (mapped === undefined || mapped === "draft" || mapped === "active") drop.add(rule.key);
      else drop.delete(rule.key);
    }
  }
  return drop;
}

export function docRelative(docPath: string, rawTarget: string): string | null {
  let target = pyStrip(unquote(rawTarget));
  if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
  if (!target) return null;
  const joined = target.startsWith("/")
    ? target.replace(/^\/+/, "")
    : posix.join(posix.dirname(docPath), target);
  const norm = posix.normalize(joined).replace(/\/+$/, "");
  if (norm.startsWith("../") || norm === ".." || norm === ".") return null;
  return norm;
}

export function bodyText(lines: readonly (string | null)[], start: number): string {
  const kept = lines.slice(start).filter((l): l is string => l !== null);
  while (kept.length && !pyStrip(kept[0]!)) kept.shift();
  while (kept.length && !pyStrip(kept.at(-1)!)) kept.pop();
  return kept.join("\n");
}

// oxlint-disable-next-line eslint/complexity -- 49, predates the rule; revisit when the function changes
export function extractMarkdown(
  path: string,
  data: Buffer,
  profiles: ProfileSet,
  splitMode: boolean,
): Extraction | { path: string; error: string } {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  const profile = profiles.reading(path);
  const rel = profiles.rel(path) ?? path;
  let doc: MarkdownDoc;
  try {
    doc = profile
      ? parse(text, path, {
          markers: markersFor(profile, rel),
          serial: profile.serial,
          codeAliases: profile.codePrefixes,
        })
      : parse(text, path);
  } catch (error) {
    if (error instanceof GraphError) return { path, error: error.code };
    throw error;
  }
  const diagnostics: Diagnostic[] = [];
  if (data.length > DOCUMENT_LIMIT) diagnostics.push(diag("document_over_200kb", "warning", path));
  const fm = doc.frontmatter ?? {};
  const graphMeta = fm["graph"];
  const cls = profile && graphMeta === undefined ? matchClass(profile, fm, rel) : null;
  const drop = headDrop(profile, cls, fm);
  let id: string | null = null;
  let owner: Extraction["owner"] = null;
  if (graphMeta !== undefined) {
    const gid = isRecord(graphMeta) ? graphMeta["id"] : undefined;
    if (typeof gid === "string" && KEY_RE.test(gid)) [id, owner] = [gid, "native"];
  } else if (Object.keys(fm).length) {
    const fmId = fm["id"];
    if (typeof fmId === "string") {
      if (KEY_RE.test(fmId)) [id, owner] = [fmId, "frontmatter"];
      else diagnostics.push(diag("frontmatter_id_invalid", "warning", path));
    }
  }
  const split: Extraction["split"] = {};
  if (splitMode) {
    const parts = fm["parts"];
    if (
      Array.isArray(parts) &&
      parts.length &&
      parts.every((p) => typeof p === "string") &&
      id !== null
    ) {
      split.parts = parts.map((p: string) => docRelative(path, p) ?? p);
      split.head = { cd1: headCd1(doc.frontmatter), cd2: headCd2(doc.frontmatter, drop) };
    }
    const parent = fm["parent"];
    if (!split.parts && typeof parent === "string" && graphMeta === undefined && !("id" in fm))
      split.parent = docRelative(path, parent) ?? parent;
    if (split.parts || split.parent)
      split.body = {
        cd1: bodyText(doc.digestLines, doc.bodyStart),
        cd2: bodyText(doc.normLines, doc.bodyStart),
      };
  }
  if (cls && graphMeta === undefined && !split.parent) {
    const fmId = fm["id"];
    if (cls.idRequired && typeof fmId !== "string")
      diagnostics.push(diag("id_missing", "error", path));
    else if (typeof fmId === "string") {
      if (cls.idPattern && !cls.idPattern.test(fmId))
        diagnostics.push(diag("id_pattern_mismatch", "error", path));
      else if (cls.idEqualsKey && fm[cls.idEqualsKey] !== fmId)
        diagnostics.push(diag("id_pattern_mismatch", "error", path));
    }
  }
  const units = unitsOf(path, doc, diagnostics);
  const evidence: Extraction["evidence"] = [];
  const execution = owner === "native" && isRecord(graphMeta) ? graphMeta["execution"] : undefined;
  if (isRecord(execution) && Array.isArray(execution["evidence_refs"])) {
    const keys = new Set(units.map((u) => u.key));
    for (const ref of execution["evidence_refs"] as unknown[]) {
      if (!isRecord(ref) || typeof ref["key"] !== "string" || !Array.isArray(ref["criteria"])) continue; // prettier-ignore
      if (keys.has(ref["key"])) {
        diagnostics.push(diag("unit_duplicate", "error", path));
        continue;
      }
      keys.add(ref["key"]);
      evidence.push({
        key: ref["key"],
        criteria: (ref["criteria"] as unknown[]).filter((c): c is string => typeof c === "string"),
        digest: `cd1:${sha256Hex(canonicalJson(ref))}`,
      });
    }
  }
  idUnits(path, doc, units, diagnostics, Boolean(cls?.strictUnits));
  if (profile) unitChecks(path, doc, cls, diagnostics);
  return {
    path, doc, profile, cls, drop, id, owner, digest: wholeDigest(doc), normalized: wholeNormalized(doc, drop),
    split, units, evidence, diagnostics, bytes: data.length,
  }; // prettier-ignore
}

// oxlint-disable-next-line eslint/complexity -- 18, predates the rule; revisit when the function changes
function unitsOf(path: string, doc: MarkdownDoc, diagnostics: Diagnostic[]): ExtractedUnit[] {
  const units: ExtractedUnit[] = [];
  const journal = doc.journal;
  for (const anchor of doc.anchors.values()) {
    const digest = spanDigest(doc, anchor.line, anchor.end);
    const inJournal =
      journal !== null &&
      ((journal[0] <= anchor.line && anchor.line < journal[1]) ||
        (anchor.heading !== null && anchor.heading === doc.journalHeading));
    if (inJournal) diagnostics.push(diag("anchor_in_journal", "warning", path));
    else if (digest === EMPTY_DIGEST) diagnostics.push(diag("anchor_span_empty", "warning", path));
    if (doc.invalidAnchors.has(anchor.id)) continue;
    units.push({
      key: anchor.id, kind: "section", selectorKind: "anchor", line: anchor.line + 1, endLine: anchor.end,
      spans: [[anchor.line, anchor.end]], idSource: null,
      level: anchor.heading !== null ? doc.headings[anchor.heading]!.level : null, digest,
      normalized: spanNormalized(doc, anchor.line, anchor.end), checked: null,
    }); // prettier-ignore
  }
  // the repeated key goes in the warning: the index resolves `ambiguous` by it
  for (const key of doc.duplicateAnchors)
    diagnostics.push(diag("anchor_duplicate", "error", path, key));
  const keys = new Set(units.map((u) => u.key));
  const criteria = new Set<string>();
  const tasks = new Set<string>();
  for (const item of doc.profile) {
    const bucket = item.kind === "criterion" ? criteria : tasks;
    if (bucket.has(item.key) || (item.kind === "task" && criteria.has(item.key))) continue;
    bucket.add(item.key);
    if (keys.has(item.key)) continue;
    keys.add(item.key);
    units.push({
      key: item.key, kind: item.kind, selectorKind: item.kind, line: item.line + 1, endLine: item.end,
      spans: [[item.line, item.end]], idSource: null, level: null,
      digest: spanDigest(doc, item.line, item.end), normalized: spanNormalized(doc, item.line, item.end),
      checked: item.kind === "task" ? item.checked : null,
    }); // prettier-ignore
  }
  return units;
}

function idUnits(
  path: string,
  doc: MarkdownDoc,
  units: ExtractedUnit[],
  diagnostics: Diagnostic[],
  strict: boolean,
): void {
  const used = new Set([
    ...units.map((u) => u.key),
    ...doc.anchors.keys(),
    ...doc.profile.map((i) => i.key),
  ]);
  for (const unit of [...doc.idUnits.values()].toSorted((a, b) => a.line - b.line)) {
    if (used.has(unit.key)) continue;
    const spans = unitSpans(unit);
    units.push({
      key: unit.key, kind: "section", selectorKind: "anchor", line: unit.line + 1,
      endLine: Math.max(...spans.map(([, e]) => e)), spans, idSource: unit.source, level: null,
      digest: unitDigest(doc, unit), normalized: unitNormalized(doc, unit), checked: null,
    }); // prettier-ignore
  }
  for (const key of doc.duplicateIds)
    diagnostics.push(diag("id_duplicate", strict ? "error" : "info", path, key));
}

// oxlint-disable-next-line eslint/complexity -- 22, predates the rule; revisit when the function changes
function unitChecks(
  path: string,
  doc: MarkdownDoc,
  cls: ProfileClass | null,
  diagnostics: Diagnostic[],
): void {
  const strict = Boolean(cls?.strictUnits);
  if (cls?.anchorsRequired) {
    const journal = doc.journal;
    for (const [idx, heading] of doc.headings.entries()) {
      if (heading.level !== 2 && heading.level !== 3) continue;
      if (
        journal !== null &&
        ((journal[0] <= heading.line && heading.line < journal[1]) || idx === doc.journalHeading)
      )
        continue;
      if (!heading.anchors.some((a) => KEY_RE.test(a)))
        diagnostics.push(diag("section_without_anchor", "warning", path));
    }
  }
  if (cls?.anchorPattern)
    for (const key of [...doc.anchors.keys()].toSorted())
      if (!cls.anchorPattern.test(key))
        diagnostics.push(diag("anchor_pattern_mismatch", "error", path));
  for (const _ of doc.codeFormInvalid) diagnostics.push(diag("code_form_invalid", "error", path));
  const groups = new Map<string, Set<string>>();
  for (const key of [...doc.idUnits.keys(), ...[...doc.duplicateIds].toSorted()]) {
    const group = groups.get(zeroFree(key)) ?? new Set();
    group.add(key);
    groups.set(zeroFree(key), group);
  }
  for (const variants of groups.values())
    if (variants.size > 1)
      diagnostics.push(diag("code_zero_variant", strict ? "error" : "warning", path));
}

// -------------------------------------------------------------------------------- identity and units

/** The words of a digest excerpt: the space-separated tokens. */
const words = (text: string) => text.split(/\s+/u).filter(Boolean).length;

/** The facts of the folder, as it is at one moment. */
export const computeFacts = (root: string): FolderFacts => readStill((attempt) => computeFactsOnce(root, attempt)); // prettier-ignore

// oxlint-disable-next-line eslint/complexity -- 124, predates the rule; revisit when the function changes
export function computeFactsOnce(
  root: string,
  attempt: Try,
  given?: readonly LoadedProfile[],
): FolderFacts {
  const diagnostics: Diagnostic[] = [];
  const config = readConfig(root);
  const profiles = readProfiles(root, config, diagnostics, given);
  const readFailed: string[] = [];
  const files = inventory(root, config, profiles, readFailed, attempt);
  const declPaths = [...files].filter(([, e]) => e.excluded === "declarations").map(([p]) => p);
  // a path that a declarations file lists is read even if the profile excludes it
  for (const rel of [...declaredPaths(root, declPaths)].toSorted()) {
    const entry = files.get(rel);
    if (entry?.excluded === "profile_exclusion") files.set(rel, { ...entry, excluded: null });
  }
  const loaded = loadDeclarations(root, declPaths);
  diagnostics.push(...loaded.diagnostics);
  const extractions = new Map<string, Extraction>();
  for (const [path, entry] of files) {
    if (entry.excluded || !/\.(md|markdown)$/i.test(path)) continue;
    let data: Buffer;
    try {
      data = readFileSync(join(root, path));
    } catch (error) {
      throwIfMoved(error, attempt);
      if (unreadable(error)) readFailed.push(path);
      continue;
    }
    let result: ReturnType<typeof extractMarkdown>;
    try {
      result = extractMarkdown(path, data, profiles, config.splitMode);
    } catch (error) {
      if (error instanceof TypeError) continue; // not UTF-8: the engine refuses the file (encoding_invalid)
      throw error;
    }
    if ("error" in result) {
      diagnostics.push(diag(result.error, "error", path));
      continue;
    }
    extractions.set(path, result);
    diagnostics.push(...result.diagnostics);
  }
  for (const paths of profiles.overlaps.values())
    diagnostics.push(diag("profile_overlap", "warning", paths.toSorted()[0]!, null));

  // the declarations files: a path declared in two files, or that already has an id, is valid in neither
  const declByPath = new Map<
    string,
    { art: DeclarationFile["artifacts"][number]; file: string; isPart: boolean }
  >();
  const declConflict = new Set<string>();
  for (const item of loaded.files)
    for (const art of item.artifacts)
      for (const p of [art.path, ...art.parts]) {
        const held = declByPath.get(p);
        if (held && held.file !== item.path) {
          declConflict.add(p);
          diagnostics.push(diag("declaration_conflict", "error", p, art.id));
          continue;
        }
        declByPath.set(p, { art, file: item.path, isPart: p !== art.path });
      }
  for (const [p, held] of [...declByPath].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    const ext = extractions.get(p);
    if (!declConflict.has(p) && ext?.id) {
      declConflict.add(p);
      diagnostics.push(diag("declaration_conflict", "error", p, held.art.id));
    }
  }
  const declValid = new Map([...declByPath].filter(([p]) => !declConflict.has(p)));

  // identity: an id declared by more than one file is valid for none (duplicate_id)
  const ABSENT = "\u0000absent";
  const claims = new Map<string, string[]>();
  const claim = (id: string, path: string) => claims.set(id, [...(claims.get(id) ?? []), path]);
  for (const ext of extractions.values())
    if (ext.id && !declConflict.has(ext.path)) claim(ext.id, ext.path);
  for (const [p, held] of declValid)
    if (!held.isPart) {
      if (files.has(p)) claim(held.art.id, p);
      else diagnostics.push(diag("declaration_path_missing", "warning", p, held.art.id));
    }
  // the attachments: a file without its own `id` gets the attachment's; with native metadata, or with another
  // `id` in the frontmatter, the attachment is not valid; a path that does not exist becomes a missing artifact, without a file
  const attByPath = new Map<string, Attachment>();
  const attached: { attachment: Attachment; id: string; path: string | null }[] = [];
  for (const att of loadAttachments(root)) {
    const aid = String(att.record["artifact"]["id"]);
    const apath = typeof att.record["artifact"]["path"] === "string" ? (att.record["artifact"]["path"] as string) : null; // prettier-ignore
    if (apath !== null && declByPath.has(apath)) {
      diagnostics.push(diag("dual_authority", "error", apath, aid));
      continue;
    }
    const entry = apath !== null ? files.get(apath) : undefined;
    if (apath !== null && entry && !entry.excluded) {
      const ext = extractions.get(apath);
      if (ext?.owner === "native") {
        diagnostics.push(diag("dual_authority", "error", apath, aid));
        continue;
      }
      if (ext?.owner === "frontmatter" && ext.id !== aid) {
        diagnostics.push(diag("identity_conflict", "error", apath, aid));
        continue;
      }
      if (ext?.owner !== "frontmatter") claim(aid, apath);
      attByPath.set(apath, att);
      attached.push({ attachment: att, id: aid, path: apath });
    } else if (apath !== null && entry) {
      claim(aid, apath);
      attByPath.set(apath, att);
      attached.push({ attachment: att, id: aid, path: apath });
    } else {
      claim(aid, ABSENT);
      attached.push({ attachment: att, id: aid, path: null });
      if (att.record["metadata"]["lifecycle"] !== "archived")
        diagnostics.push(diag("attachment_path_missing", "warning", apath, aid));
    }
  }
  const ambiguous = new Set<string>();
  for (const [id, paths] of claims)
    if (paths.length > 1 && (new Set(paths).size > 1 || paths.includes(ABSENT))) {
      ambiguous.add(id);
      diagnostics.push(diag("duplicate_id", "error", paths.filter((p) => p !== ABSENT).toSorted()[0] ?? null, id)); // prettier-ignore
    }

  // the split document: the index and the parts are one document
  const sets = new Map<string, string[]>();
  const partOf = new Map<string, string>();
  if (config.splitMode) {
    for (const path of [...extractions.keys()].toSorted()) {
      const ext = extractions.get(path)!;
      if (!ext.split.parts || !ext.id || ambiguous.has(ext.id)) continue;
      const members = [path];
      for (const part of ext.split.parts) {
        const pext = extractions.get(part);
        if (pext?.split.parent !== path || partOf.has(part)) {
          diagnostics.push(diag("split_part_invalid", "warning", path, ext.id));
          continue;
        }
        members.push(part);
        partOf.set(part, path);
      }
      if (members.length > 1) sets.set(path, members);
    }
    for (const path of [...extractions.keys()].toSorted())
      if (extractions.get(path)!.split.parent && !partOf.has(path))
        diagnostics.push(diag("split_part_invalid", "warning", path));
  }
  for (const [p, held] of [...declValid].toSorted(([a], [b]) => (a < b ? -1 : 1)))
    if (held.isPart && declValid.has(held.art.path) && files.has(p)) {
      sets.set(held.art.path, [...(sets.get(held.art.path) ?? [held.art.path]), p]);
      partOf.set(p, held.art.path);
    }
  for (const [index, members] of sets) {
    const held = declValid.get(index);
    if (held) members.splice(1, members.length - 1, ...held.art.parts.filter((p) => partOf.has(p)));
  }

  const fileNode = new Map<string, string>();
  const registered = new Set<string>();
  const nodeOf = (path: string) => {
    const ext = extractions.get(path);
    if (ext?.id && !ambiguous.has(ext.id) && !declConflict.has(path)) return ext.id;
    const held = declValid.get(path);
    if (held && !held.isPart && !ambiguous.has(held.art.id)) return held.art.id;
    const att = attByPath.get(path);
    const aid = att ? String(att.record["artifact"]["id"]) : null;
    if (aid !== null && !ambiguous.has(aid)) return aid;
    return `file:${files.get(path)?.role ?? "dossier"}:${path}`;
  };
  for (const [path, entry] of files) {
    if (entry.excluded === "declarations" || partOf.has(path)) continue;
    const rid = nodeOf(path);
    fileNode.set(path, rid);
    if (!rid.startsWith("file:")) registered.add(rid);
    for (const part of sets.get(path)?.slice(1) ?? []) fileNode.set(part, rid);
  }
  const attachments = attached.filter((a) => !ambiguous.has(a.id) && (a.path === null ? !registered.has(a.id) : fileNode.get(a.path) === a.id || extractions.get(a.path)?.id === a.id)); // prettier-ignore
  for (const a of attachments) if (a.path === null) registered.add(a.id);

  const previous = operationMoves(root);
  const token = (docPath: string, dest: string): string | null => {
    const cls = classifyHref(pyStrip(dest));
    if (!cls || cls[0] !== "path") return null;
    let target = docRelative(docPath, cls[1]);
    if (target === null) return null;
    if (!fileNode.has(target)) {
      const candidates = [...fileNode.keys()].filter(
        (p) => p.normalize("NFC") === target!.normalize("NFC"),
      );
      if (candidates.length !== 1) return null;
      target = candidates[0]!;
    }
    const node = fileNode.get(target)!;
    // a file without an identity enters by the first name in the chain of moves
    const name = registered.has(node) ? node : (formerNames(target, previous).at(-1) ?? target);
    const stripped = pyStrip(dest);
    const hash = stripped.indexOf("#");
    return `⟦${name}⟧${hash >= 0 ? `#${stripped.slice(hash + 1)}` : ""}`;
  };

  const documents: DocumentFact[] = [];
  const units: UnitFact[] = [];
  const allUnits = new Set<string>();
  const technicalUnits: FolderFacts["technicalUnits"] = [];
  for (const [path, entry] of files) {
    if (entry.excluded || partOf.has(path)) continue;
    const ext = extractions.get(path);
    if (!ext) {
      // a file that is not Markdown, with an identity from the declarations file: the whole-document unit
      const rid = nodeOf(path);
      if (!registered.has(rid) || /\.(md|markdown)$/i.test(path)) continue;
      let data: Buffer;
      try {
        data = readFileSync(join(root, path));
      } catch (error) {
        throwIfMoved(error, attempt);
        if (!unreadable(error)) throw error;
        if (!readFailed.includes(path)) readFailed.push(path);
        continue;
      }
      let digest: string;
      try {
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
        digest = `cd1:${sha256Hex(withoutOuterLines(normalizeText(text)))}`;
      } catch {
        digest = `cd1:${createHash("sha256").update(data).digest("hex")}`;
      }
      documents.push({ path, id: rid, class: null, parts: [], parent: null });
      units.push({ address: rid, document_id: rid, kind: "document", selector_kind: null, key: null, path, line: 1, end_line: 1, level: null, fold: null, words: 0, digest, normalized_digest: null, link_normalized_digest: null }); // prettier-ignore
      allUnits.add(rid);
      continue;
    }
    const rid = nodeOf(path);
    const isRegistered = registered.has(rid);
    const members = sets.get(path) ?? [path];
    documents.push({
      path,
      id: isRegistered ? rid : null,
      class: ext.cls?.name ?? null,
      parts: members.slice(1),
      parent: null,
    });
    if (!isRegistered) {
      for (const member of members)
        for (const unit of extractions.get(member)!.units) {
          allUnits.add(`${rid}#${unit.key}`);
          technicalUnits.push({
            address: `${rid}#${unit.key}`,
            path: member,
            key: unit.key,
            line: unit.line,
            digest: unit.digest,
            normalized_digest: unit.normalized,
          });
        }
      continue;
    }
    let digest = ext.digest;
    let normalized = ext.normalized;
    let link: string;
    if (members.length > 1) {
      const bodies1: string[] = [];
      const bodies2: string[] = [];
      const bodiesL: string[] = [];
      for (const member of members) {
        const m = extractions.get(member)!;
        const cd1 = m.split.body?.cd1 ?? bodyText(m.doc.digestLines, m.doc.bodyStart);
        const cd2 = m.split.body?.cd2 ?? bodyText(m.doc.normLines, m.doc.bodyStart);
        // a part that is all journal (one split by date) adds nothing to the two digests of the content, not even the
        // blank line between two bodies; the one of the links keeps it, as the source engine does
        if (member === path || m.doc.journal === null || cd1 || cd2) {
          bodies1.push(cd1);
          bodies2.push(cd2);
        }
        bodiesL.push(
          bodyText(
            linkLines(m.doc, m.doc.bodyStart, m.doc.lines.length, (d) => token(member, d)),
            0,
          ),
        );
      }
      const head = ext.split.head ?? {
        cd1: headCd1(ext.doc.frontmatter),
        cd2: headCd2(ext.doc.frontmatter, ext.drop),
      };
      digest = `cd1:${sha256Hex(head.cd1 + HEAD_SEPARATOR + bodies1.join("\n\n"))}`;
      normalized = `cd2:${sha256Hex(head.cd2 + HEAD_SEPARATOR + bodies2.join("\n\n"))}`;
      link = `cdl:${sha256Hex(head.cd2 + HEAD_SEPARATOR + bodiesL.join("\n\n"))}`;
    } else link = linkNormalizedWhole(ext.doc, (d) => token(path, d), ext.drop);
    const lineCount = ext.doc.lines.length - (ext.doc.lines.at(-1) === "" ? 1 : 0);
    units.push({
      address: rid, document_id: rid, kind: "document", selector_kind: null, key: null, path, line: 1,
      end_line: lineCount || 1, level: null, fold: null, words: members.reduce((n, m) => n + words(linesText(extractions.get(m)!.doc.digestLines.slice(extractions.get(m)!.doc.bodyStart))), 0),
      digest, normalized_digest: normalized, link_normalized_digest: link,
    }); // prettier-ignore
    const seenKeys = new Map<string, number>();
    const dupKeys = new Set<string>();
    const memberUnits: UnitFact[] = [];
    for (const member of members) {
      const m = extractions.get(member)!;
      for (const unit of m.units) {
        if (seenKeys.has(unit.key) || dupKeys.has(unit.key)) {
          dupKeys.add(unit.key);
          diagnostics.push(
            diag(
              unit.idSource ? "id_duplicate" : "anchor_duplicate",
              unit.idSource ? "info" : "error",
              member,
              `${rid}#${unit.key}`,
            ),
          );
          continue;
        }
        seenKeys.set(unit.key, memberUnits.length);
        memberUnits.push({
          address: `${rid}#${unit.key}`, document_id: rid, kind: unit.idSource ? "code" : "section",
          selector_kind: unit.selectorKind, key: unit.key, path: member, line: unit.line, end_line: unit.endLine,
          level: unit.level, fold: null, words: words(unit.spans.map(([s, e]) => linesText(m.doc.digestLines.slice(s, e))).join("\n")),
          digest: unit.digest, normalized_digest: unit.normalized,
          link_normalized_digest: linkNormalizedSpans(m.doc, unit.spans, (d) => token(member, d)),
        }); // prettier-ignore
      }
    }
    units.push(...memberUnits.filter((u) => !dupKeys.has(u.key!)));
    for (const u of memberUnits) if (!dupKeys.has(u.key!)) allUnits.add(u.address);
    // the unit of each execution evidence: only address and digest, without an excerpt
    for (const member of members)
      for (const ev of extractions.get(member)!.evidence) {
        const address = `${rid}#${ev.key}`;
        if (allUnits.has(address)) continue;
        units.push({ address, document_id: rid, kind: "section", selector_kind: "evidence", key: ev.key, path: member, line: 1, end_line: 1, level: null, fold: null, words: 0, digest: ev.digest, normalized_digest: null, link_normalized_digest: null }); // prettier-ignore
        allUnits.add(address);
      }
    if (members.length > 1) {
      const groups = new Map<string, Set<string>>();
      for (const u of memberUnits)
        if (u.kind === "code")
          groups.set(zeroFree(u.key!), new Set([...(groups.get(zeroFree(u.key!)) ?? []), u.key!]));
      for (const variants of groups.values())
        if (variants.size > 1) diagnostics.push(diag("code_zero_variant", "warning", path, rid));
    }
  }
  return {
    linkToken: token,
    declarationFiles: loaded.files,
    declarationInputs: loaded.inputsDigest,
    attachments,
    previous,
    readFailed: readFailed.toSorted(),
    config,
    profiles,
    files,
    documents,
    allUnits,
    technicalUnits,
    units: units.toSorted((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0)),
    diagnostics,
    extractions,
    fileNode,
    registered,
    sets,
  };
}

export { canonicalJson };
