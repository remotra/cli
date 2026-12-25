// The CLI's own check that it runs from a verified install: the
// AGENTS.md block tells the agent to install the exact version in a user folder, compare the integrity in that folder's
// package-lock.json and run the CLI only by its full path; an agent resuming a session may still run a `remotra` from
// PATH or from `~/.local/bin` first. From this version on, the CLI itself refuses to run unless the file running is
// `<folder>/node_modules/@remotra/cli/dist/remotra.mjs` and `<folder>/package-lock.json` records this very version,
// downloaded from the npm registry, with a sha512 integrity: what `npm install --prefix <folder>` leaves, and what a
// global install, a copied file or an install from a local `.tgz` do not.
// What it does not prove: that the integrity is the one `init` gave (the CLI never receives it; the agent compares it
// in step 2) nor the provenance (step 3). An old copy, from before this version, is not changed by it.
// A development run: the TypeScript source always (the package ships only the built `.mjs`); a build outside
// `node_modules`, only against a non-production API.
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CLI_VERSION } from "./version.ts";

export const PACKAGE = "@remotra/cli";

/** Why the running CLI is not a verified install. */
export type InstallReason =
  | "path_unknown"
  | "outside_install"
  | "lock_unreadable"
  | "lock_entry_missing"
  | "lock_entry_mismatch";

export type InstallCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: InstallReason; readonly path: string };

/** The tarball address npm records in the lock for this version, from the public registry. */
export const registryTarball = (version: string): string =>
  `https://registry.npmjs.org/${PACKAGE}/-/cli-${version}.tgz`;

const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** The install folder when `file` is `<folder>/node_modules/@remotra/cli/<file inside the package>`, or null. */
export function installFolderOf(file: string): string | null {
  for (let at = dirname(file); dirname(at) !== at; at = dirname(at)) {
    if (basename(at) === "cli" && basename(dirname(at)) === "@remotra")
      return basename(dirname(dirname(at))) === "node_modules" ? dirname(dirname(dirname(at))) : null; // prettier-ignore
  }
  return null;
}

/** What the lock must say about this package: this version, from the registry, with a sha512 integrity. */
export function lockEntryProblem(lock: unknown, version: string): InstallReason | null {
  const entry = (lock as { packages?: Record<string, unknown> } | null)?.packages?.[`node_modules/${PACKAGE}`] as { version?: unknown; resolved?: unknown; integrity?: unknown } | undefined; // prettier-ignore
  if (!entry || typeof entry !== "object") return "lock_entry_missing";
  if (
    entry.version !== version ||
    entry.resolved !== registryTarball(version) ||
    typeof entry.integrity !== "string" ||
    !INTEGRITY.test(entry.integrity)
  )
    return "lock_entry_mismatch";
  return null;
}

/**
 * Whether the file running (`process.argv[1]`) is a verified install of this version. `nonProduction`: the API of
 * this run is not the production one (`REMOTRA_API_URL` set to another origin), where a development run may go.
 */
export function checkInstall(
  cliPath: string | undefined,
  nonProduction: boolean,
  version: string = CLI_VERSION,
): InstallCheck {
  if (!cliPath) return { ok: false, reason: "path_unknown", path: "" };
  let file: string;
  try {
    file = realpathSync(cliPath);
  } catch {
    return { ok: false, reason: "path_unknown", path: cliPath };
  }
  // the TypeScript source, run in a checkout of the repository (development and its tests): never what the package ships
  if (file.endsWith(".ts")) return { ok: true };
  const folder = installFolderOf(file);
  if (folder === null) return nonProduction ? { ok: true } : { ok: false, reason: "outside_install", path: file }; // prettier-ignore
  let lock: unknown;
  try {
    lock = JSON.parse(readFileSync(join(folder, "package-lock.json"), "utf8"));
  } catch {
    return { ok: false, reason: "lock_unreadable", path: folder };
  }
  const problem = lockEntryProblem(lock, version);
  return problem ? { ok: false, reason: problem, path: folder } : { ok: true };
}
