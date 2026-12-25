// The verified install of the Remotra CLI, as the agent does it (the AGENTS.md install block):
// 0. waits until the registry answers for the version (a fresh publish takes a moment to show);
// 1. installs the exact registry version in a user folder, taken by its real path, with --ignore-scripts, without
//    administrator rights;
// 2. compares the integrity in the folder's package-lock.json with the expected one; if it differs, deletes the folder
//    and stops;
// 3. requires from `npm audit signatures --json --include-attestations` the provenance attestation of @remotra/cli,
//    from the remotra/cli repository and the .github/workflows/publish.yml workflow; without it, or from another
//    origin, deletes the folder and stops. Only npm 11 or newer lists the attestations in the JSON; with an older
//    npm (Node 22 ships npm 10), the step runs through the pinned AUDIT_NPM, as the AGENTS.md block says;
// 4. only then runs `remotra --version` by its full path.
// Nothing from the package runs before step 4. An install from a local .tgz does not satisfy step 3 (npm does not
// check it).
//   node scripts/verify-install.ts <version> <expected integrity> <folder>
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE = "@remotra/cli";
export const SOURCE_REPOSITORY = "https://github.com/remotra/cli";
export const SOURCE_WORKFLOW = ".github/workflows/publish.yml";
const SLSA = "https://slsa.dev/provenance/v1";
/** The npm that runs step 3 when the machine's npm is older than 11; pinned, from the same registry as the package. */
export const AUDIT_NPM = "npm@11.20.0";
/** How long step 0 waits for the registry: attempts and the pause between them. */
export const REGISTRY_ATTEMPTS = 20;
export const REGISTRY_PAUSE_MS = 15_000;
const AUDIT = ["audit", "signatures", "--json", "--include-attestations"];

/** The arguments of step 3: the machine's npm from 11 on, otherwise the pinned AUDIT_NPM through `npm exec`. */
export function auditArgs(npmVersion: string): string[] {
  const major = Number(/^(\d+)\./.exec(npmVersion.trim())?.[1] ?? NaN);
  return major >= 11 ? AUDIT : ["exec", "--yes", `--package=${AUDIT_NPM}`, "--", "npm", ...AUDIT];
}

/** The integrity that npm recorded for the package at install time (and checked against the downloaded bytes). */
export function lockIntegrity(lock: unknown): string | null {
  const entry = (lock as { packages?: Record<string, { integrity?: unknown }> } | null)?.packages?.[`node_modules/${PACKAGE}`]; // prettier-ignore
  return typeof entry?.integrity === "string" ? entry.integrity : null;
}

interface AuditEntry {
  readonly name?: string;
  readonly attestationBundles?: readonly {
    readonly predicateType?: string;
    readonly bundle?: { readonly dsseEnvelope?: { readonly payload?: string } };
  }[];
}

type Workflow = { repository?: unknown; path?: unknown } | undefined;
type Statement = {
  predicate?: { buildDefinition?: { externalParameters?: { workflow?: Workflow } } };
};

/** The repository and workflow of the package's SLSA attestation; `null` without it, `"unreadable"` if it cannot be read. */
function provenanceWorkflow(entry: AuditEntry): Workflow | null | "unreadable" {
  const bundle = (entry.attestationBundles ?? []).find(
    (item) => item.predicateType === SLSA && item.bundle?.dsseEnvelope?.payload,
  );
  if (!bundle) return null;
  try {
    const text = Buffer.from(bundle.bundle!.dsseEnvelope!.payload!, "base64").toString("utf8");
    return (JSON.parse(text) as Statement).predicate?.buildDefinition?.externalParameters?.workflow;
  } catch {
    return "unreadable";
  }
}

/** What is missing from the output of `npm audit signatures --json --include-attestations` for the provenance to hold. */
export function attestationProblems(audit: unknown): string[] {
  const report = audit as { invalid?: unknown[]; missing?: unknown[]; verified?: AuditEntry[] } | null; // prettier-ignore
  if (!report || !Array.isArray(report.verified)) return ["a saída do npm audit signatures não tem verified"]; // prettier-ignore
  const flagged = [...(report.invalid ?? []), ...(report.missing ?? [])];
  if (flagged.length > 0) return ["o npm audit signatures achou assinatura inválida ou ausente"];
  const entry = report.verified.find((item) => item.name === PACKAGE);
  if (!entry) return [`o ${PACKAGE} não está entre os verificados`];
  const workflow = provenanceWorkflow(entry);
  if (workflow === null) return [`o ${PACKAGE} não tem a atestação de proveniência (SLSA)`];
  if (workflow === "unreadable") return ["a atestação de proveniência não se lê"];
  const expected = { repository: SOURCE_REPOSITORY, path: SOURCE_WORKFLOW };
  if (JSON.stringify({ repository: workflow?.repository, path: workflow?.path }) !== JSON.stringify(expected))
    return [`a proveniência aponta para ${String(workflow?.repository)} ${String(workflow?.path)}`]; // prettier-ignore
  return [];
}

const windows = process.platform === "win32";

/** What the verified install uses from outside; tests replace npm and the program. */
export interface InstallDeps {
  readonly npm: (
    args: string[],
    cwd?: string,
  ) => { status: number | null; stdout: string; stderr: string };
  /** Runs the installed program; only after everything has been checked. */
  readonly runBin: (bin: string) => { status: number | null; stdout: string };
  /** The pause between registry attempts (step 0). */
  readonly sleep: (ms: number) => void;
}

export const realInstallDeps: InstallDeps = {
  npm: (args, cwd) => spawnSync(windows ? "npm.cmd" : "npm", args, { cwd, encoding: "utf8", shell: windows }), // prettier-ignore
  runBin: (bin) => spawnSync(bin, ["--version"], { encoding: "utf8", shell: windows }),
  sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
};

export type InstallResult =
  | { readonly ok: true; readonly bin: string; readonly output: string }
  | { readonly ok: false; readonly problems: readonly string[] };

/** A refusal: the install folder is deleted, and nothing from the package ran. */
function refused(dir: string, problems: string[]): InstallResult {
  rmSync(dir, { recursive: true, force: true });
  return { ok: false, problems: [...problems, `a instalação foi desfeita: ${dir}`] };
}

/** The install folder, created, by its real path; null when it cannot be created. */
function realFolder(dir: string): string | null {
  try {
    mkdirSync(dir, { recursive: true });
    return realpathSync(dir);
  } catch {
    return null;
  }
}

/** The verified install (steps 1 to 4 of the header); nothing from the package runs before everything checks out. */
export function verifyInstall(
  version: string,
  expected: string,
  given: string,
  deps: InstallDeps = realInstallDeps,
): InstallResult {
  let dir = given;
  let listed = false;
  for (let attempt = 0; attempt < REGISTRY_ATTEMPTS && !listed; attempt++) {
    if (attempt > 0) deps.sleep(REGISTRY_PAUSE_MS);
    listed = deps.npm(["view", `${PACKAGE}@${version}`, "version"]).stdout.trim() === version;
  }
  if (!listed) return refused(dir, [`o registro não mostrou ${PACKAGE}@${version} depois de ${REGISTRY_ATTEMPTS} tentativas`]); // prettier-ignore
  // the folder by its real path: with a symbolic link in the path (/tmp and /var on macOS), npm records the package in
  // the lock under a relative path to the real folder, and step 2 would not find it
  const real = realFolder(dir);
  if (real === null) return refused(dir, [`a pasta da instalação não pôde ser criada: ${dir}`]);
  dir = real;
  // prettier-ignore
  const install = deps.npm(["install", "--prefix", dir, `${PACKAGE}@${version}`, "--ignore-scripts", "--no-audit", "--no-fund"]); // prettier-ignore
  if (install.status !== 0) return refused(dir, [`npm install saiu com ${install.status}: ${install.stderr}`]); // prettier-ignore
  const lockPath = join(dir, "package-lock.json");
  let integrity: string | null = null;
  try {
    integrity = existsSync(lockPath) ? lockIntegrity(JSON.parse(readFileSync(lockPath, "utf8"))) : null; // prettier-ignore
  } catch {
    // a corrupt package-lock.json is a refusal, with the folder deleted
    return refused(dir, ["o package-lock.json da instalação não se lê"]);
  }
  if (integrity !== expected) return refused(dir, [`o resumo instalado (${integrity}) não é o esperado (${expected})`]); // prettier-ignore
  const audit = deps.npm(auditArgs(deps.npm(["--version"]).stdout), dir);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(audit.stdout);
  } catch {
    return refused(dir, [`o npm audit signatures não deu JSON (saída ${audit.status})`]);
  }
  const problems = attestationProblems(parsed);
  if (audit.status !== 0 || problems.length > 0) return refused(dir, [`npm audit signatures saiu com ${audit.status}`, ...problems]); // prettier-ignore
  const bin = join(dir, "node_modules", ".bin", windows ? "remotra.cmd" : "remotra");
  const run = deps.runBin(bin);
  return { ok: true, bin, output: `${run.stdout.trim()} (saída ${run.status})` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, expected, dir] = process.argv.slice(2);
  if (!version || !expected || !dir) {
    console.error("uso: verify-install.ts <versão> <integrity esperado> <pasta>");
    process.exit(2);
  }
  const result = verifyInstall(version, expected, dir);
  if (!result.ok) {
    for (const problem of result.problems) console.error(problem);
    process.exit(1);
  }
  console.log(`instalado e conferido: ${PACKAGE}@${version} em ${result.bin}; ${result.output}`);
}
