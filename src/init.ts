// The `graph/` folder written by `remotra init`. In a new project, it creates `graph/project.json` (the graph identity,
// the roots, the engine and the product method), `graph/records/` with its four folders,
// the `.gitignore` that keeps `graph/.local/` out of Git and the `.gitattributes`, makes sure the root `.gitignore`
// ignores the env files and the system litter (`ROOT_IGNORE`), and declares the code platform's
// entry as auxiliary. In a project from the source methodologies, it preserves the identity, the roots, the exclusions
// and all of `graph/records/`, and changes only `engine` and `methodology_path`. Running it again changes no byte. The
// product accepts only review records in the current format (schema 3): a folder that still has one of schema 1 or 2
// is refused before any byte is written, and the conversion is done beforehand, with the source engine.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { makeFolderInside, requireInside, writeInside } from "./inside.ts";
import { requireState } from "./state.ts";

/** The engine contract version the CLI fulfills (the corpus) and the fixed fingerprint of the product in place of the package. */
export const PRODUCT_ENGINE = {
  version: "2.2.0",
  package_digest: `sha256:${createHash("sha256").update("remotra-cli:facts/1:engine-2.2.0").digest("hex")}`,
} as const;

const GITIGNORE =
  "# Cache, ambiente, locks, staging e diagnósticos locais: derivados e por checkout.\n.local/\n__pycache__/\n";
const GITATTRIBUTES =
  "# Instantâneos do conteúdo revisado: texto exato (sem conversão de fim de linha), gerado pela review.\nrecords/snapshots/** -text -diff linguist-generated=true\n";
/** The root `.gitignore` lines `init` makes sure of: the env files (never the example) and the system litter. */
export const ROOT_IGNORE = [".env", ".env.*", "!.env.example", ".DS_Store", "Thumbs.db"] as const;

const RECORD_FOLDERS = ["reviews", "snapshots", "operations", "attachments"].map((name) => `graph/records/${name}`); // prettier-ignore

/** Adds to the root `.gitignore` only the lines it lacks, after the person's own (a second run changes no byte). */
function ensureRootIgnore(root: string, written: string[]): void {
  const path = join(root, ".gitignore");
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  const present = new Set(current.split(/\r?\n/).map((line) => line.trim()));
  const missing = ROOT_IGNORE.filter((line) => !present.has(line));
  if (!missing.length) return;
  const separator = current === "" || current.endsWith("\n") ? "" : "\n";
  writeInside(root, ".gitignore", `${current}${separator}${missing.join("\n")}\n`, { owned: true });
  written.push(".gitignore");
}

const PLATFORM_ENTRIES: [string, string][] = [
  [".github", ".github/**"],
  [".gitlab", ".gitlab/**"],
  [".gitlab-ci.yml", ".gitlab-ci.yml"],
  ["bitbucket-pipelines.yml", "bitbucket-pipelines.yml"],
];

/** The JSON as the engine writes it (`_pretty`): keys in order, indent of 2, without escaping non-ASCII. */
const pretty = (value: unknown): string => `${JSON.stringify(sortKeys(value), null, 2)}\n`;
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  return value;
}

const slug = (root: string) =>
  basename(root)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "projeto";

export interface GraphInit {
  readonly created: boolean;
  readonly migrated: boolean;
  readonly written: readonly string[];
  readonly project_id: string;
}

export class GraphLayoutError extends Error {
  readonly code: string;
  /** The review records of schema 1 or 2 (`reviews_legacy`). */
  readonly legacy: number;
  constructor(code: string, legacy = 0) {
    super(code);
    this.code = code;
    this.legacy = legacy;
  }
}

/** How many review records have schema 1 or 2 (a file that cannot be read does not count: it is the engine's `review_invalid`). */
export function legacyReviewCount(root: string): number {
  const folder = join(root, "graph", "records", "reviews");
  if (!existsSync(folder)) return 0;
  let count = 0;
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".json")) continue;
    try {
      const path = join(folder, name);
      if (!lstatSync(path).isFile()) continue;
      const record: unknown = JSON.parse(readFileSync(path, "utf8"));
      const version = (record as Record<string, unknown> | null)?.["schema_version"];
      if (version === 1 || version === 2) count++;
    } catch {
      // ilegível: fica como está
    }
  }
  return count;
}

/** Writes the file only if it does not exist or differs; returns whether it wrote. */
function put(root: string, rel: string, text: string, written: string[]): void {
  const path = join(root, rel);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return;
  writeInside(root, rel, text);
  written.push(rel);
}

/**
 * Whether the project has its extraction profiles: one `graph/profiles/<stage>.json` per stage, as the server's `init`
 * delivers them for the project's method version. The CLI package carries none.
 */
export function hasProfiles(root: string): boolean {
  return ["docs", "design", "dev"].every((stage) => {
    const path = join(root, "graph", "profiles", `${stage}.json`);
    return existsSync(path) && lstatSync(path).isFile();
  });
}

/**
 * Whether the folder is (or is becoming) a product project that must have its profiles: a new one, or one whose
 * `graph/project.json` carries the product's engine fingerprint. A project of the source methodologies keeps the
 * graph engine's rule, where the profiles are optional.
 */
export function needsProfiles(root: string): boolean {
  const configPath = join(root, "graph", "project.json");
  if (!existsSync(configPath)) return true;
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      engine?: { package_digest?: unknown };
    };
    return config.engine?.package_digest === PRODUCT_ENGINE.package_digest;
  } catch {
    return false;
  }
}

export function initGraph(root: string): GraphInit {
  const written: string[] = [];
  // every place this writes to, looked at before the first byte
  requireInside(root, RECORD_FOLDERS);
  requireInside(root, ["graph/project.json", "graph/.gitignore", "graph/.gitattributes"], "refuse");
  requireState(root);
  // the profiles first: `init` writes the product's fingerprint, and a product project reads only with its profiles, so
  // without them nothing is written, a project of the source methodologies included
  if (!hasProfiles(root)) throw new GraphLayoutError("profiles_missing");
  const configPath = join(root, "graph", "project.json");
  if (existsSync(join(root, "graph", "graph.py"))) throw new GraphLayoutError("layout_legacy");
  let existing: Record<string, unknown> | null = null;
  if (existsSync(configPath)) {
    existing = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    if (existing["schema_version"] !== 2 || typeof existing["project_id"] !== "string")
      throw new GraphLayoutError("layout_legacy");
  }
  const legacy = legacyReviewCount(root);
  if (legacy > 0) throw new GraphLayoutError("reviews_legacy", legacy);
  if (!existing) requireInside(root, [".gitignore"]);
  const config: Record<string, unknown> = existing
    ? { ...existing, engine: PRODUCT_ENGINE, methodology_path: null }
    : {
        schema_version: 2, project_id: randomUUID(), project_slug: slug(root),
        roots: { dossier: "dossier", codebase: existsSync(join(root, "codebase")) ? "codebase" : null },
        engine: PRODUCT_ENGINE, methodology_path: null, entrypoints: [], profiles: [],
        extensions: { node_kinds: [], relation_types: [] }, config_templates: [],
        auxiliary: PLATFORM_ENTRIES.filter(([entry]) => existsSync(join(root, entry))).map(([, glob]) => glob),
        exclusions: [], props: {},
      }; // prettier-ignore
  put(root, "graph/project.json", pretty(config), written);
  if (!existsSync(join(root, "graph", ".gitignore")))
    put(root, "graph/.gitignore", GITIGNORE, written);
  if (!existsSync(join(root, "graph", ".gitattributes")))
    put(root, "graph/.gitattributes", GITATTRIBUTES, written);
  // only in a new project: a migration changes only `engine` and `methodology_path`, and a clone brings its own
  if (!existing) ensureRootIgnore(root, written);
  for (const folder of RECORD_FOLDERS) makeFolderInside(root, folder);
  return {
    created: !existing,
    migrated: Boolean(existing) && written.includes("graph/project.json"),
    written,
    project_id: config["project_id"] as string,
  };
}
