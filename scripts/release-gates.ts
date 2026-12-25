// The gates that this repository repeats on its own before publishing (publish.yml), after the build: the release
// script of the private repository already checked them, but a tag pushed by mistake must not publish without them.
// 1. the tag is the version in package.json;
// 2. every versioned file is on the allowlist;
// 3. no source map and no secret in the versioned files;
// 4. the SHA-256 of the dist/remotra.mjs built here is the one the annotated tag states (that of the private build);
// 5. CHANGELOG.md has the entry of the version, with the heading `## [x.y.z] - YYYY-MM-DD` and its text;
// 6. the license is the Remotra CLI License, in package.json, in LICENSE and in NOTICE.
// Writes to GITHUB_OUTPUT the version, whether it is the bootstrap version (which the maintainer publishes by hand)
// and the SHA-256.
//   node scripts/release-gates.ts <tag>
//   node scripts/release-gates.ts --notes <tag>   prints the changelog entry of the version (the release text)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { licenseProblems } from "./check-pack.ts";

export const ALLOWED = [
  /^src\/[\w./-]+\.(ts|json)$/,
  /^shared\/(excerpt|folder)\.ts$/,
  /^test\/[\w.-]+\.ts$/,
  /^test\/fixtures\/(?:[\w-]+\/)*[\w.-]+\.json$/,
  /^scripts\/(check-pack|notices|release-gates|verify-install)\.ts$/,
  /^\.github\/workflows\/(publish|verify)\.yml$/,
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|release\.json|tsconfig\.json)$/,
  /^(vite\.config\.ts|vitest\.config\.ts|README(\.pt-BR|\.es)?\.md|CHANGELOG\.md|LICENSE|NOTICE|THIRD-PARTY-NOTICES|\.gitignore)$/,
];

export const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
  /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\brtt1\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/,
  /\bpdl_(?:live|sdbx)_apikey_[A-Za-z0-9_]{20,}/,
  /\bnapi_[A-Za-z0-9]{40,}/,
  /\bCLOUDFLARE_API_(?:TOKEN|KEY)["']?\s*[:=]\s*["']?[A-Za-z0-9_-]{37,}/,
  /\b(?:AWS_SECRET_ACCESS_KEY|aws_secret_access_key)["']?\s*[:=]\s*["']?[A-Za-z0-9/+]{40}/,
];
const MAP = /(?:\/\/|\/\*)[#@]\s*sourceMappingURL\s*=|"sourcesContent"\s*:/;

/**
 * The text of a version's changelog entry (Keep a Changelog): what follows the heading `## [x.y.z] - YYYY-MM-DD`, up
 * to the next heading; `null` without the heading, with a date that does not exist, or without text.
 */
/** The date in the title of the version's entry, or `null` without the title. */
export function changelogDate(changelog: string | undefined, version: string): string | null {
  for (const line of (changelog ?? "").split(/\r?\n/)) {
    const match = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/.exec(line);
    if (match?.[1] === version) return match[2]!;
  }
  return null;
}

export function changelogEntry(changelog: string | undefined, version: string): string | null {
  if (changelog === undefined) return null;
  const lines = changelog.split(/\r?\n/);
  const heading = lines.findIndex((line) => {
    const match = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/.exec(line);
    return match?.[1] === version && validDate(match[2]!);
  });
  if (heading < 0) return null;
  const next = lines.findIndex((line, index) => index > heading && line.startsWith("## "));
  const body = lines
    .slice(heading + 1, next < 0 ? undefined : next)
    .join("\n")
    .trim();
  return body === "" ? null : body;
}

/** Whether the version's entry still has an item marked as going in only on a condition: the mark, or the item, has to
 * leave before the version is published. The mark may be cut by the end of a line. */
export const hasConditionalItem = (changelog: string | undefined, version: string): boolean =>
  /\(only\s+if\s+it\s+goes\s+in\)/i.test(changelogEntry(changelog, version) ?? "");

/** A YYYY-MM-DD date that exists on the calendar. */
function validDate(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });

export interface Inputs {
  readonly tag: string;
  readonly version: string;
  readonly files: ReadonlyMap<string, string>;
  readonly tagMessage: string;
  /** The object type the tag points to (`git cat-file -t`): only an annotated tag (`tag`) carries the SHA-256. */
  readonly tagType: string;
  readonly distSha256: string;
  /** Today, `YYYY-MM-DD` (UTC): the entry of the version cannot be dated after it. */
  readonly today?: string;
}

/** What the entry of the version still lacks to be published: it exists, says all it has to and is not of a day to come. */
function changelogProblems(inputs: Inputs): string[] {
  const problems: string[] = [];
  if (changelogEntry(inputs.files.get("CHANGELOG.md"), inputs.version) === null)
    problems.push(`o CHANGELOG.md não tem a entrada da versão (## [${inputs.version}] - AAAA-MM-DD, com o texto)`); // prettier-ignore
  if (hasConditionalItem(inputs.files.get("CHANGELOG.md"), inputs.version))
    problems.push(`a entrada ${inputs.version} do CHANGELOG.md ainda tem a marca (only if it goes in)`); // prettier-ignore
  const dated = changelogDate(inputs.files.get("CHANGELOG.md"), inputs.version);
  if (inputs.today && dated && dated > inputs.today)
    problems.push(`a entrada ${inputs.version} do CHANGELOG.md tem a data ${dated}, depois de hoje (${inputs.today})`); // prettier-ignore
  return problems;
}

export function gateProblems(inputs: Inputs): string[] {
  const problems: string[] = [];
  if (inputs.tag !== `v${inputs.version}`) problems.push(`a tag ${inputs.tag} não é a versão ${inputs.version}`); // prettier-ignore
  for (const [file, text] of inputs.files) {
    if (!ALLOWED.some((pattern) => pattern.test(file))) problems.push(`${file}: fora da lista permitida`); // prettier-ignore
    if (file.endsWith(".map") || MAP.test(text)) problems.push(`${file}: mapa de código`);
    if (SECRETS.some((pattern) => pattern.test(text))) problems.push(`${file}: segredo`);
  }
  problems.push(...changelogProblems(inputs));
  problems.push(...licenseProblems((name) => inputs.files.get(name)));
  // a lightweight tag reads the commit message: it is never the source of the SHA-256
  if (inputs.tagType !== "tag") problems.push(`a tag ${inputs.tag} não é anotada`);
  const recorded = /dist\/remotra\.mjs sha256: ([0-9a-f]{64})/.exec(inputs.tagMessage)?.[1];
  if (!recorded) problems.push("a tag anotada não diz o SHA-256 do dist/remotra.mjs");
  else if (recorded !== inputs.distSha256) problems.push(`o dist/remotra.mjs daqui (${inputs.distSha256}) não é o da tag (${recorded})`); // prettier-ignore
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--notes") {
  // the text of the GitHub release: the changelog entry of the tag's version
  const version = (process.argv[3] ?? "").replace(/^v/, "");
  const entry = changelogEntry(readFileSync("CHANGELOG.md", "utf8"), version);
  if (entry === null) {
    console.error(`release-gates.ts: o CHANGELOG.md não tem a entrada da ${version}`);
    process.exit(1);
  }
  console.log(entry);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2] ?? "";
  try {
    const files = new Map(
      git("ls-files", "-z")
        .split("\0")
        .filter(Boolean)
        .map((file) => [file, readFileSync(file, "utf8")] as const),
    );
    const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string })
      .version;
    const distSha256 = createHash("sha256").update(readFileSync("dist/remotra.mjs")).digest("hex");
    const problems = gateProblems({
      tag,
      version,
      files,
      tagMessage: git("tag", "-l", "--format=%(contents)", tag),
      tagType: git("cat-file", "-t", `refs/tags/${tag}`).trim(),
      today: new Date().toISOString().slice(0, 10),
      distSha256,
    });
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    const bootstrap = (JSON.parse(readFileSync("release.json", "utf8")) as { bootstrap?: string }).bootstrap === version; // prettier-ignore
    const out = process.env.GITHUB_OUTPUT;
    if (out)
      appendFileSync(out, `version=${version}\nbootstrap=${bootstrap}\nsha256=${distSha256}\n`);
    console.log(`os portões conferem: ${tag}, ${files.size} arquivos, dist ${distSha256}${bootstrap ? " (versão de partida: o autor publica)" : ""}`); // prettier-ignore
  } catch (error) {
    console.error(`release-gates.ts: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
