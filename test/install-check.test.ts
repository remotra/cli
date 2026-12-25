// The CLI refuses to run when it is not the verified install,
// `<folder>/node_modules/@remotra/cli/dist/remotra.mjs` with `<folder>/package-lock.json` recording this version from
// the npm registry with a sha512 integrity. The function, the refusal of every command, and the built executable.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; // prettier-ignore
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/cli.ts";
import { checkInstall, installFolderOf, registryTarball } from "../src/install-check.ts";
import { CLI_VERSION } from "../src/version.ts";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const dirs: string[] = [];
const fresh = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "remotra-install-check-")));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const entry = (overrides: Record<string, unknown> = {}) => ({
  version: CLI_VERSION,
  resolved: registryTarball(CLI_VERSION),
  integrity: INTEGRITY,
  ...overrides,
});

/** What `npm install --prefix <folder> @remotra/cli@<version>` leaves; returns the running file. */
function install(
  folder: string,
  lock: unknown = { packages: { "node_modules/@remotra/cli": entry() } },
  body = "",
): string {
  // prettier-ignore
  const file = join(folder, "node_modules", "@remotra", "cli", "dist", "remotra.mjs");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  if (lock !== null) writeFileSync(join(folder, "package-lock.json"), typeof lock === "string" ? lock : JSON.stringify(lock)); // prettier-ignore
  return file;
}

describe("o CLI confere a própria instalação (ISSUE-REVIEW-CLD-20)", () => {
  it("a instalação conferida: a pasta com o package-lock.json desta versão, do registro, com o sha512", () => {
    const folder = join(fresh(), ".remotra-cli");
    expect(checkInstall(install(folder), false)).toEqual({ ok: true });
  });

  it("por um atalho (~/.local/bin/remotra) que aponta para a instalação conferida: vale a pasta real", () => {
    const home = fresh();
    const file = install(join(home, ".remotra-cli"));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync(file, join(home, ".local", "bin", "remotra"));
    expect(checkInstall(join(home, ".local", "bin", "remotra"), false)).toEqual({ ok: true });
  });

  it("a instalação global (sem package-lock.json na pasta): recusa", () => {
    const prefix = join(fresh(), "lib");
    const file = install(prefix, null);
    expect(checkInstall(file, false)).toEqual({ ok: false, reason: "lock_unreadable", path: prefix }); // prettier-ignore
  });

  it.each([
    ["outra versão", entry({ version: "0.3.4" }), "lock_entry_mismatch"],
    ["outro registro", entry({ resolved: `https://registro.exemplo/@remotra/cli/-/cli-${CLI_VERSION}.tgz` }), "lock_entry_mismatch"], // prettier-ignore
    ["um .tgz local", entry({ resolved: `file:../remotra-cli-${CLI_VERSION}.tgz` }), "lock_entry_mismatch"], // prettier-ignore
    ["o resumo sha1", entry({ integrity: `sha1-${"A".repeat(27)}=` }), "lock_entry_mismatch"],
    ["sem resumo", entry({ integrity: undefined }), "lock_entry_mismatch"],
  ])("o package-lock.json com %s: recusa", (_name, wrong, reason) => {
    const folder = join(fresh(), "pasta");
    const result = checkInstall(install(folder, { packages: { "node_modules/@remotra/cli": wrong } }), false); // prettier-ignore
    expect(result).toEqual({ ok: false, reason, path: folder });
  });

  it("o package-lock.json sem a entrada do pacote, ou ilegível: recusa", () => {
    const missing = join(fresh(), "pasta");
    expect(checkInstall(install(missing, { packages: { "node_modules/outro": entry() } }), false)).toEqual({ ok: false, reason: "lock_entry_missing", path: missing }); // prettier-ignore
    const corrupt = join(fresh(), "pasta");
    expect(checkInstall(install(corrupt, '{"packages": {'), false)).toEqual({ ok: false, reason: "lock_unreadable", path: corrupt }); // prettier-ignore
  });

  it("um arquivo copiado fora de node_modules: recusa contra a produção; contra outra API, roda (desenvolvimento)", () => {
    const file = join(fresh(), "remotra.mjs");
    writeFileSync(file, "");
    expect(checkInstall(file, false)).toEqual({ ok: false, reason: "outside_install", path: file });
    expect(checkInstall(file, true)).toEqual({ ok: true });
  });

  it("o código-fonte em TypeScript (um checkout do repositório) roda; o pacote só leva o .mjs construído", () => {
    const source = join(fresh(), "src", "main.ts");
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, "");
    expect(checkInstall(source, false)).toEqual({ ok: true });
    const built = join(fresh(), "main.mjs");
    writeFileSync(built, "");
    expect(checkInstall(built, false).ok).toBe(false);
  });

  it("dentro de node_modules, nem uma API fora da produção dispensa o package-lock.json", () => {
    const prefix = join(fresh(), "lib");
    expect(checkInstall(install(prefix, null), true).ok).toBe(false);
  });

  it("sem o caminho do arquivo que roda, ou com um caminho que não existe: recusa", () => {
    expect(checkInstall(undefined, true)).toEqual({ ok: false, reason: "path_unknown", path: "" });
    expect(checkInstall(join(fresh(), "nada.mjs"), true).ok).toBe(false);
  });

  it("a pasta da instalação só com node_modules/@remotra/cli, nunca outro pacote chamado cli", () => {
    expect(installFolderOf(join("/x", "node_modules", "@remotra", "cli", "dist", "remotra.mjs"))).toBe(join("/x")); // prettier-ignore
    expect(installFolderOf(join("/x", "node_modules", "@outro", "cli", "dist", "remotra.mjs"))).toBeNull(); // prettier-ignore
    expect(installFolderOf(join("/x", "vendor", "@remotra", "cli", "dist", "remotra.mjs"))).toBeNull(); // prettier-ignore
  });
});

describe("a recusa de cada comando quando a instalação não confere (ISSUE-REVIEW-CLD-20)", () => {
  const refused = { ok: false, reason: "outside_install", path: "/usr/local/bin/remotra" } as const;
  const options = (cwd: string, LANG = "pt_BR.UTF-8") => ({ cwd, env: { LANG }, nodeVersion: process.versions.node, install: refused }); // prettier-ignore

  it("nada roda nem é gravado: init, sync, login, note; saída 2, a linha nos três idiomas", async () => {
    const folder = fresh();
    for (const args of [
      ["init"],
      ["sync"],
      ["login"],
      ["note", "x", "--when", "design", "--title", "X"],
    ]) {
      expect(await run(args, options(folder))).toEqual({
        exitCode: EXIT.notExecuted,
        stdout: "Este Remotra CLI não roda de uma instalação conferida (/usr/local/bin/remotra). Nada foi feito. Peça ao agente para instalar o CLI com a versão e o resumo que o init deu e rodá-lo pelo caminho completo da pasta da instalação.\n", // prettier-ignore
      });
    }
    expect(readdirSync(folder)).toEqual([]);
    expect((await run(["sync"], options(folder, "en_US.UTF-8"))).stdout).toBe(
      "This Remotra CLI is not running from a verified install (/usr/local/bin/remotra). Nothing was done. Ask the agent to install the CLI with the version and integrity that init gave and to run it by the full path of the install folder.\n", // prettier-ignore
    );
    expect((await run(["sync"], options(folder, "es_419.UTF-8"))).stdout).toBe(
      "Este Remotra CLI no se ejecuta desde una instalación verificada (/usr/local/bin/remotra). No se hizo nada. Pídele al agente que instale el CLI con la versión y el resumen que dio init y que lo ejecute por la ruta completa de la carpeta de instalación.\n", // prettier-ignore
    );
  });

  it("--json traz o motivo e o caminho; --version ainda responde", async () => {
    const folder = fresh();
    const json = JSON.parse((await run(["sync", "--json"], options(folder))).stdout) as Record<string, unknown>; // prettier-ignore
    expect(json).toMatchObject({ ok: false, result: "cli_install_unverified", exit_code: EXIT.notExecuted, reason: "outside_install", path: "/usr/local/bin/remotra" }); // prettier-ignore
    expect(await run(["--version"], options(folder))).toMatchObject({ exitCode: EXIT.ok });
  });
});

// The executable itself: the built file copied into a verified folder runs; the same file elsewhere, against the
// production API, refuses before reading anything.
// One build for the file; other test files build at the same time, into their own folders (hence `--bypass-lock`).
let built: string;
beforeAll(() => {
  const out = fresh();
  execFileSync(process.execPath, [join(cliRoot, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", out, "--logLevel", "warn", "--bypass-lock"], { cwd: cliRoot, stdio: "pipe" }); // prettier-ignore
  built = join(out, "remotra.mjs");
}, 90_000);

/** A home whose last `remotra login` went to staging, as an agent's rehearsal leaves it. */
const home = (): string => {
  const dir = fresh();
  mkdirSync(join(dir, ".config", "remotra"), { recursive: true });
  writeFileSync(join(dir, ".config", "remotra", "login.json"), '{"api_origin":"https://api-staging.remotra.dev"}\n'); // prettier-ignore
  return dir;
};

const exec = (file: string, args: string[], cwd: string, extra: Record<string, string> = {}) =>
  spawnSync(process.execPath, [file, ...args], { cwd, env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8", HOME: home(), ...extra }, encoding: "utf8" }); // prettier-ignore

describe("o executável construído (ISSUE-REVIEW-CLD-20)", () => {
  it("na pasta conferida, o comando roda; o mesmo arquivo copiado para fora recusa e não grava nada, mesmo com o login guardado no staging", () => {
    const verified = install(join(fresh(), ".remotra-cli"));
    cpSync(built, verified);
    const project = fresh();
    const ok = exec(verified, ["sync"], project);
    expect(ok.stdout).toBe(
      "This folder has no remotra.json. Ask the agent to start the project.\n",
    );
    const stray = join(fresh(), "remotra.mjs");
    cpSync(built, stray);
    const other = fresh();
    const refusal = exec(stray, ["init"], other);
    expect(refusal.status).toBe(EXIT.notExecuted);
    expect(refusal.stdout).toContain(
      `This Remotra CLI is not running from a verified install (${stray}).`,
    );
    expect(readdirSync(other)).toEqual([]);
    expect(existsSync(join(other, "remotra.json"))).toBe(false);
  });
});

describe("o executável construído, em desenvolvimento (ISSUE-REVIEW-CLD-20)", () => {
  it("fora de node_modules, roda só com REMOTRA_API_URL de uma API que não é a da produção", () => {
    const file = join(fresh(), "remotra.mjs");
    cpSync(built, file);
    const base = { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8", HOME: fresh() };
    const local = spawnSync(process.execPath, [file, "sync"], { cwd: fresh(), env: { ...base, REMOTRA_API_URL: "http://127.0.0.1:9" }, encoding: "utf8" }); // prettier-ignore
    expect(local.stdout).toBe(
      "This folder has no remotra.json. Ask the agent to start the project.\n",
    );
    const production = spawnSync(process.execPath, [file, "sync"], { cwd: fresh(), env: { ...base, REMOTRA_API_URL: "https://api.remotra.dev" }, encoding: "utf8" }); // prettier-ignore
    expect(production.stdout).toContain("This Remotra CLI is not running from a verified install");
  });
});
