// The notices of the embedded libraries and the SBOM of the Remotra CLI, read from the list the build writes
// (`dist/embedded.json`, the modules that went into the file), never from a hand-written list. No third-party
// dependency or action.
//   node scripts/notices.ts write   writes THIRD-PARTY-NOTICES
//   node scripts/notices.ts check   checks that THIRD-PARTY-NOTICES covers every embedded library; exits with 1 if not
//   node scripts/notices.ts sbom    prints the SBOM (CycloneDX 1.5, JSON) of the embedded libraries
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Library {
  readonly name: string;
  readonly version: string;
  readonly license: string;
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOTICES = join(root, "THIRD-PARTY-NOTICES");

export const readEmbedded = (dir = root): Library[] =>
  JSON.parse(readFileSync(join(dir, "dist", "embedded.json"), "utf8")) as Library[];

/** The installed folder of a library, by pnpm's layout (`node_modules/.pnpm/<name>@<version>…`). */
export function libraryDir(library: Library, from = root): string {
  const flat = library.name.replace("/", "+");
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    const store = join(dir, "node_modules", ".pnpm");
    if (existsSync(store))
      for (const entry of readdirSync(store))
        if (
          entry === `${flat}@${library.version}` ||
          entry.startsWith(`${flat}@${library.version}_`)
        ) {
          const path = join(store, entry, "node_modules", library.name);
          if (existsSync(join(path, "package.json"))) return path;
        }
    if (dirname(dir) === dir)
      throw new Error(`${library.name}@${library.version} não está instalado`);
  }
}

/** The license text that the library ships in its package. */
export function licenseText(library: Library, from = root): string {
  const dir = libraryDir(library, from);
  const file = readdirSync(dir).find((name) => /^licen[cs]e([-.][\w.-]+)?$/i.test(name));
  if (!file) throw new Error(`${library.name}@${library.version} não traz o arquivo da licença`);
  return readFileSync(join(dir, file), "utf8").trim();
}

export function renderNotices(libraries: readonly Library[], from = root): string {
  const parts = libraries.map(
    (library) =>
      `${library.name} ${library.version} (${library.license})\n${"-".repeat(72)}\n${licenseText(library, from)}\n`,
  );
  return `Remotra CLI: libraries embedded in the published file, with their licenses.\n\n${parts.join("\n")}`;
}

/** The embedded libraries that THIRD-PARTY-NOTICES does not cover (name, version and license in the heading). */
export function missingNotices(libraries: readonly Library[], notices: string): string[] {
  return libraries
    .filter(
      (library) => !notices.includes(`${library.name} ${library.version} (${library.license})\n`),
    )
    .map((library) => `${library.name}@${library.version}`);
}

export function sbom(libraries: readonly Library[], version: string): unknown {
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: { component: { type: "application", name: "@remotra/cli", version } },
    components: libraries.map((library) => ({
      type: "library",
      name: library.name,
      version: library.version,
      purl: `pkg:npm/${library.name.replace("@", "%40")}@${library.version}`,
      licenses: [{ license: { id: library.license } }],
    })),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  try {
    const libraries = readEmbedded();
    if (command === "write") writeFileSync(NOTICES, renderNotices(libraries));
    else if (command === "check") {
      const missing = missingNotices(libraries, readFileSync(NOTICES, "utf8"));
      for (const name of missing) console.error(`THIRD-PARTY-NOTICES sem ${name}`);
      if (missing.length > 0) process.exit(1);
      console.log(`THIRD-PARTY-NOTICES cobre as ${libraries.length} bibliotecas embutidas`);
    } else if (command === "sbom") {
      const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version; // prettier-ignore
      console.log(JSON.stringify(sbom(libraries, version), null, 2));
    } else {
      console.error("uso: notices.ts <write|check|sbom>");
      process.exit(2);
    }
  } catch (error) {
    console.error(`notices.ts: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
