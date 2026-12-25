import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, transformWithEsbuild, type Plugin } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The libraries the build embeds, with the version and license of each: `dist/embedded.json`, outside the package
 * (`files` carries only `remotra.mjs`), from which `THIRD-PARTY-NOTICES` and the SBOM come. Read from the modules that
 * went into the file, not from a hand-written list.
 */
/**
 * The origin comments of each module (`// ../node_modules/.pnpm/…`) depend on where the build runs: inside the
 * monorepo or at the root of the public repository. Normalized, the built file is the same in both places, and the
 * release checks that by SHA-256.
 */
const stableModuleComments = (): Plugin => ({
  name: "remotra-stable-module-comments",
  renderChunk(code) {
    return code
      .replace(/^\/\/ (?:\.\.\/)+node_modules\//gm, "// node_modules/")
      .replace(
        /^\/\/ (?:\.\.\/)+packages\/shared\/src\/(excerpt|folder)\.ts$/gm,
        "// shared/$1.ts",
      );
  },
});

const embeddedLibraries = (): Plugin => ({
  name: "remotra-embedded-libraries",
  generateBundle() {
    const found = new Map<string, { name: string; version: string; license: string }>();
    for (const id of this.getModuleIds()) {
      const match = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id);
      if (!match) continue;
      const pkg = JSON.parse(readFileSync(join(match[1]!, "package.json"), "utf8")) as Record<string, string>; // prettier-ignore
      found.set(`${pkg.name}@${pkg.version}`, { name: pkg.name!, version: pkg.version!, license: pkg.license ?? "UNKNOWN" }); // prettier-ignore
    }
    const libraries = [...found.values()].toSorted((a, b) => (a.name < b.name ? -1 : 1));
    this.emitFile({ type: "asset", fileName: "embedded.json", source: `${JSON.stringify(libraries, null, 2)}\n` }); // prettier-ignore
  },
});

// In the public repository, the two rules shared with the server (the excerpt digest and the list of what a panel reads)
// live in `shared/`; in the monorepo, the workspace package resolves them.
const publicShared = (name: string) => join(here, "shared", `${name}.ts`);

// The embedded libraries (`markdown-it` and `js-yaml`) go in without their comments: the usage examples they carry
// (`import … from 'markdown-it'`, `require('tlds')`) are not code and must not look like module loading to the
// package scan. The CLI's own code stays readable, unminified.
const stripLibraryComments = (): Plugin => ({
  name: "remotra-strip-library-comments",
  async transform(code, id) {
    if (!id.includes("/node_modules/")) return null;
    const result = await transformWithEsbuild(code, id, {
      minifyWhitespace: true,
      legalComments: "none",
    });
    return { code: result.code, map: null };
  },
});

// The `remotra` CLI in a single file: `vite build` in library mode, only `node:` APIs left external, for the minimum
// Node today (22).
export default defineConfig({
  plugins: [stripLibraryComments(), stableModuleComments(), embeddedLibraries()],
  // `cli/public/` holds the files meant only for the public repository, not Vite assets
  publicDir: false,
  ...(existsSync(publicShared("excerpt"))
    ? {
        resolve: {
          alias: {
            "@remotra/shared/excerpt": publicShared("excerpt"),
            "@remotra/shared/folder": publicShared("folder"),
          },
        },
      }
    : {}),
  build: {
    target: "node22",
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    lib: { entry: "src/main.ts", formats: ["es"], fileName: () => "remotra.mjs" },
    rollupOptions: {
      external: [/^node:/],
      output: { banner: "#!/usr/bin/env node" },
    },
  },
});
