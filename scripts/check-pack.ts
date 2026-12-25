// The check of the Remotra CLI package before publishing, on the tarball that `pnpm pack` produced, not on the
// folder. The package carries only the built file, the manifest, the README, the license and the notices; no runtime
// dependency; no install script; the built file loads only `node:` modules and carries no source map.
// The hooks' loader is the one exception: a fixed one-line text the CLI writes into the agents' adapter files, never run
// by the CLI itself. It is read from `src/hooks/adapters.ts`, the source the file was built from, and only that exact
// literal, once at most, leaves the scan; any other loading form, anywhere in the file, still fails.
//   pnpm pack --json --pack-destination <folder> | node scripts/check-pack.ts
// Exits with 1 and one line per problem; an unreadable tarball also exits with 1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

export const EXPECTED_FILES = [
  "CHANGELOG.md",
  "LICENSE",
  "NOTICE",
  // npm puts every README* in the package; the translations go along
  "README.es.md",
  "README.md",
  "README.pt-BR.md",
  "THIRD-PARTY-NOTICES",
  "dist/remotra.mjs",
  "package.json",
];
const RUNTIME_DEPENDENCIES = ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies"]; // prettier-ignore
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "prepublish"];

/** The content of each file of a `.tgz` (ustar, with the `path` of the pax header when there is one). */
export function tarballFiles(bytes: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(bytes);
  const entries = new Map<string, Buffer>();
  let paxPath: string | undefined;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number) =>
      header.toString("utf8", start, start + length).replace(/\0.*$/s, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1) || "0";
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (type === "x") paxPath = /\d+ path=([^\n]*)\n/.exec(body.toString("utf8"))?.[1];
    else if (type !== "g") {
      const prefix = field(345, 155);
      const name = paxPath ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
      entries.set(name.replace(/^package\//, ""), Buffer.from(body));
      if (type !== "0") entries.set(`${name}:type-${type}`, Buffer.alloc(0));
      paxPath = undefined;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

const ALLOWED_IMPORTS = [
  /^import\s*(?:[\w*{}\s,$]+?\s*from\s*)?["']node:[\w/]+["']/,
  /^import\s*\(\s*["']node:[\w/]+["']\s*\)/,
  /^import\.meta\b/,
  /^import(?=:|\\)/,
];
const LOADERS = /\brequire\b|\bcreateRequire\b|\bdlopen\b|process\.binding\b|\b_load\b|\bmodule\.constructor\b|\beval\s*\(|\bFunction\s*\(/; // prettier-ignore

/** The license this package carries, said in three places: a package that says one and carries another does not go out. */
export const LICENSE_FIELD = "SEE LICENSE IN LICENSE";
const LICENSE_TITLE = /^Remotra CLI License \d+\.\d+\r?\n/;

/** What is wrong with the license, by a reader of the files: the `license` field, the title of the text and the notice. */
export function licenseProblems(read: (name: string) => string | undefined): string[] {
  let field: unknown;
  try {
    field = (JSON.parse(read("package.json") ?? "{}") as { license?: unknown }).license;
  } catch {
    field = "ilegível";
  }
  const problems: string[] = [];
  if (field !== LICENSE_FIELD) problems.push(`a licença do package.json é «${String(field)}», e não «${LICENSE_FIELD}»`); // prettier-ignore
  if (!LICENSE_TITLE.test(read("LICENSE") ?? "")) problems.push("o LICENSE não é a Remotra CLI License"); // prettier-ignore
  if (!read("NOTICE")?.includes("under the Remotra CLI License")) problems.push("o NOTICE não diz a Remotra CLI License"); // prettier-ignore
  return problems;
}

/** The published manifest: no runtime dependency, no install script, the `bin` pointing at the built file. */
function manifestProblems(files: Map<string, Buffer>): string[] {
  const problems: string[] = [];
  const manifest = JSON.parse(files.get("package.json")?.toString("utf8") ?? "{}") as Record<string, unknown>; // prettier-ignore
  for (const field of RUNTIME_DEPENDENCIES)
    if (manifest[field] !== undefined) problems.push(`${field} no manifesto publicado`);
  const scripts = (manifest.scripts ?? {}) as Record<string, unknown>;
  for (const hook of INSTALL_SCRIPTS)
    if (hook in scripts) problems.push(`script de instalação: ${hook}`);
  const bin = (manifest.bin ?? {}) as Record<string, unknown>;
  if (bin.remotra !== "dist/remotra.mjs" || Object.keys(bin).length !== 1)
    problems.push("bin fora do arquivo construído");
  return problems;
}

/**
 * The built file without the hooks' loader, the exact literal the source declares: it must appear once at most, so a
 * second copy, or a changed one, is scanned like the rest of the file. With no loader given, the file is scanned whole.
 */
export function withoutHookLoader(code: string, hookLoader: string | undefined): string {
  if (hookLoader === undefined) return code;
  const parts = code.split(JSON.stringify(hookLoader));
  if (parts.length > 2) throw new Error("o carregador dos hooks aparece mais de uma vez no arquivo construído"); // prettier-ignore
  return parts.join('""');
}

/** The built file: only `node:` modules, no code loader, no source map. */
export function codeProblems(source: string | undefined, hookLoader?: string): string[] {
  if (source === undefined) return ["dist/remotra.mjs ausente"];
  const problems: string[] = [];
  let code: string;
  try {
    code = withoutHookLoader(source, hookLoader);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const strays = [...code.matchAll(/\bimport\b/g)]
    .map((match) => code.slice(match.index, match.index + 400))
    .filter((at) => !ALLOWED_IMPORTS.some((form) => form.test(at)));
  if (strays.length > 0) problems.push(`import fora de node: (${strays.length})`);
  const loader = LOADERS.exec(code)?.[0];
  if (loader) problems.push(`carregador de código: ${loader}`);
  if (/sourceMappingURL|sourcesContent/.test(code))
    problems.push("mapa de código no arquivo construído");
  return problems;
}

export function packProblems(files: Map<string, Buffer>, hookLoader?: string): string[] {
  const names = [...files.keys()].toSorted();
  const listed =
    names.join("\n") === EXPECTED_FILES.join("\n")
      ? []
      : [`arquivos do pacote: ${names.join(", ")}`];
  return [
    ...listed,
    ...manifestProblems(files),
    ...licenseProblems((name) => files.get(name)?.toString("utf8")),
    ...codeProblems(files.get("dist/remotra.mjs")?.toString("utf8"), hookLoader),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const text = readFileSync(0, "utf8");
    const report = JSON.parse(text.slice(text.search(/[[{]/))) as { filename: string } | { filename: string }[]; // prettier-ignore
    const filename = Array.isArray(report) ? report[0]!.filename : report.filename;
    // the loader as the source declares it, next to this script in the public tree (`scripts/` and `src/`)
    const adapters = new URL("../src/hooks/adapters.ts", import.meta.url).href;
    const { LOADER } = (await import(adapters)) as { LOADER: string };
    const problems = packProblems(tarballFiles(readFileSync(filename)), LOADER);
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    console.log(
      `o pacote confere: ${EXPECTED_FILES.length} arquivos, sem dependência nem script de instalação`,
    );
  } catch (error) {
    console.error(`check-pack.ts: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
