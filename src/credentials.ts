// Where the `remotra` CLI stores the authorization: in the system credential store, through the tools the system
// already ships, called as child processes, with the secret passed on standard input and never on the command line
// (macOS `security`, Windows data protection through PowerShell, Linux `secret-tool` when present); with none of them,
// in a file in the user's configuration folder, readable only by the user, and the terminal says where. Never in the
// project folder, never printed. Only `node:` APIs.
import { createHash, randomBytes } from "node:crypto";
import { access, chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { startProgram } from "./program.ts";

export interface Credentials {
  readonly access_token: string;
  readonly refresh_token: string;
  /** When the access token expires, in milliseconds. */
  readonly expires_at: number;
  readonly account: { readonly email: string; readonly organization_slug: string };
  /** Only in the file, and only of a login the person made: the last one is here, whatever the system store has. */
  readonly last_login?: true;
}

/** A place of this machine that keeps one secret per API. */
export interface SecretStore<T> {
  readonly kind: "system" | "file";
  /** The path of the file, when it is the file (the terminal says it). */
  readonly location?: string;
  read(): Promise<T | null>;
  write(value: T): Promise<void>;
  /** Saves something that is no authorization, in the same place and way, and erases it: whether `write` would work now.
   * What is saved there stays as it was. */
  canWrite(): Promise<boolean>;
  /** Whether the store itself says that it has no authorization; `false` when it could not be asked. */
  isEmpty(): Promise<boolean>;
  /** Takes what is of this API out, and nothing else. */
  erase(): Promise<void>;
}
export type CredentialStore = SecretStore<Credentials>;

/** What a store keeps. Each kind has entries of its own, so that saving one never writes over the other. */
export interface Kept<T> {
  /** Goes after the API in the name of the entry of the system store. */
  readonly entry: string;
  /** The name of its file, in the user's configuration folder. */
  readonly file: string;
  /** What was read, when it has everything it must have; otherwise, `null`. */
  readonly whole: (value: unknown) => T | null;
  /** It is there only for a while: its file goes with the last entry. */
  readonly passing?: true;
}

/** The account of the trial entry of this command: no API has this origin. */
const trialOf = (account: string) => `${account} (trial ${process.pid})`;
const TRIAL = "remotra";

const SERVICE = "remotra-cli";

export interface ToolResult {
  readonly code: number;
  readonly stdout: string;
}

/** Runs a system tool with the secret on standard input; never on the command line. */
export type ToolRunner = (
  command: string,
  args: readonly string[],
  input?: string,
) => Promise<ToolResult>;

/** The tools of this machine, never a program of the project the command runs in. */
export const toolRunner =
  (env: Readonly<Record<string, string | undefined>>, cwd: string): ToolRunner =>
  (command, args, input) =>
    new Promise((resolvePromise) => {
      let stdout = "";
      let child;
      try {
        child = startProgram(command, args, {
          cwd,
          env,
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        });
      } catch {
        resolvePromise({ code: -1, stdout: "" });
        return;
      }
      if (child === null || !child.stdout || !child.stdin)
        return resolvePromise({ code: -1, stdout: "" });
      const timer = setTimeout(() => child.kill(), 10_000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolvePromise({ code: -1, stdout: "" });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ code: code ?? -1, stdout });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
    });

const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** An authorization with everything it must have, or `null`. */
function whole(read: unknown): Credentials | null {
  const value = read as Credentials | null | undefined;
  const right =
    typeof value?.access_token === "string" &&
    value.access_token !== "" &&
    typeof value.refresh_token === "string" &&
    value.refresh_token !== "" &&
    Number.isFinite(value.expires_at) &&
    typeof value.account?.email === "string";
  return right ? value : null;
}

const AUTHORIZATION: Kept<Credentials> = { entry: "", file: "credentials", whole };

function decode<T>(text: string, kept: Kept<T>): T | null {
  try {
    return kept.whole(JSON.parse(Buffer.from(text.trim(), "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

/** The key of each API (production, staging, local): its origin. */
export const accountKey = (apiUrl: string) => new URL(apiUrl).origin;

/** What `security` answers when the keychain was read and has no such entry; a locked one answers something else. */
const NOT_FOUND = 44;

function keychainMac<T>(apiUrl: string, run: ToolRunner, kept: Kept<T>): SecretStore<T> {
  const account = accountKey(apiUrl) + kept.entry;
  return {
    kind: "system",
    async read() {
      const found = await run("/usr/bin/security", [
        "find-generic-password",
        "-s",
        SERVICE,
        "-a",
        account,
        "-w",
      ]);
      return found.code === 0 ? decode(found.stdout, kept) : null;
    },
    async write(value) {
      // `security -i` reads the commands from standard input: the secret never shows up in the process list.
      const command = `add-generic-password -U -s ${SERVICE} -a "${account}" -w ${encode(value)}\n`;
      const result = await run("/usr/bin/security", ["-i"], command);
      if (result.code !== 0) throw new Error("o chaveiro do macOS recusou a gravação");
    },
    async canWrite() {
      const trial = `-s ${SERVICE} -a "${trialOf(account)}"`;
      const added = await run("/usr/bin/security", ["-i"], `add-generic-password -U ${trial} -w ${TRIAL}\n`); // prettier-ignore
      await run("/usr/bin/security", ["-i"], `delete-generic-password ${trial}\n`);
      return added.code === 0;
    },
    async isEmpty() {
      const asked = await run("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", account]); // prettier-ignore
      return asked.code === NOT_FOUND;
    },
    async erase() {
      const erased = await run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", account]); // prettier-ignore
      if (erased.code !== 0 && erased.code !== NOT_FOUND)
        throw new Error("o chaveiro do macOS recusou a remoção");
    },
  };
}

function secretToolLinux<T>(apiUrl: string, run: ToolRunner, kept: Kept<T>): SecretStore<T> {
  const account = accountKey(apiUrl) + kept.entry;
  return {
    kind: "system",
    async read() {
      const found = await run("secret-tool", ["lookup", "service", SERVICE, "account", account]);
      return found.code === 0 ? decode(found.stdout, kept) : null;
    },
    async write(value) {
      const result = await run(
        "secret-tool",
        ["store", "--label", "Remotra CLI", "service", SERVICE, "account", account],
        encode(value),
      );
      if (result.code !== 0) throw new Error("o secret-tool recusou a gravação");
    },
    async canWrite() {
      const trial = ["service", SERVICE, "account", trialOf(account)];
      const stored = await run("secret-tool", ["store", "--label", "Remotra CLI", ...trial], TRIAL);
      await run("secret-tool", ["clear", ...trial]);
      return stored.code === 0;
    },
    async isEmpty() {
      // `lookup` answers the same for no entry and for a store that is locked: one that takes a trial is open, and the
      // trial comes first, because the person may open the store when it asks
      if (!(await this.canWrite())) return false;
      const asked = await run("secret-tool", ["lookup", "service", SERVICE, "account", account]);
      return asked.code === 1;
    },
    async erase() {
      const erased = await run("secret-tool", ["clear", "service", SERVICE, "account", account]);
      if (erased.code !== 0) throw new Error("o secret-tool recusou a remoção");
    },
  };
}

/** Windows data protection (DPAPI, per user), through PowerShell, with the secret on standard input. */
export function dpapiScripts(path: string): { readonly write: string; readonly read: string } {
  const quoted = `'${path.replaceAll("'", "''")}'`;
  return {
    write:
      "$t=[Console]::In.ReadToEnd();" +
      "$s=ConvertTo-SecureString -String $t -AsPlainText -Force;" +
      `New-Item -ItemType Directory -Force -Path (Split-Path ${quoted}) | Out-Null;` +
      `ConvertFrom-SecureString -SecureString $s | Set-Content -NoNewline -Path ${quoted}`,
    read:
      `$e=Get-Content -Raw -Path ${quoted};` +
      "$s=ConvertTo-SecureString -String $e;" +
      "[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))",
  };
}

const powershellArgs = (script: string) => ["-NoProfile", "-NonInteractive", "-Command", script];

function dpapiWindows<T>(
  apiUrl: string,
  env: Readonly<Record<string, string | undefined>>,
  run: ToolRunner,
  kept: Kept<T>,
): SecretStore<T> {
  const base = env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  const name = createHash("sha256").update(accountKey(apiUrl)).digest("hex").slice(0, 16);
  const path = join(base, "remotra", `${kept.file}-${name}.dpapi`);
  const scripts = dpapiScripts(path);
  const trial = join(base, "remotra", `${kept.file}-${name}.${process.pid}.trial`);
  return {
    kind: "system",
    async read() {
      const found = await run("powershell.exe", powershellArgs(scripts.read));
      return found.code === 0 ? decode(found.stdout, kept) : null;
    },
    async write(value) {
      const result = await run("powershell.exe", powershellArgs(scripts.write), encode(value));
      if (result.code !== 0) throw new Error("a proteção de dados do Windows recusou a gravação");
    },
    async canWrite() {
      // PowerShell goes on after a line that failed: the file that is there is the answer
      const quoted = `'${trial.replaceAll("'", "''")}'`;
      const script = `${dpapiScripts(trial).write};if(!(Test-Path ${quoted})){exit 1};Remove-Item -Force -Path ${quoted}`;
      return (await run("powershell.exe", powershellArgs(script), TRIAL)).code === 0;
    },
    isEmpty: () => access(path).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT"), // prettier-ignore
    erase: () => rm(path, { force: true }),
  };
}

/** The file in the user's configuration folder (`~/.config/remotra/credentials`), readable only by the user. */
export function credentialsFile(env: Readonly<Record<string, string | undefined>>): string {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return join(base, "remotra", "credentials");
}

function fileStore<T>(apiUrl: string, authorization: string, kept: Kept<T>): SecretStore<T> {
  const key = accountKey(apiUrl);
  const path = join(dirname(authorization), kept.file);
  /** Every API's entry; a file that is no table of them counts as empty. */
  const readAll = async (): Promise<Record<string, unknown>> => {
    try {
      const all = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown> | null;
      return typeof all === "object" && all !== null && !Array.isArray(all) ? all : {};
    } catch {
      return {};
    }
  };
  /** A file next to the authorization, readable only by the user: what is saved takes its place from there. */
  const writeBeside = async (text: string): Promise<string> => {
    const directory = resolve(path, "..");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    // two commands may save at once
    const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, text, { mode: 0o600 });
      await chmod(temporary, 0o600);
      return temporary;
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  };
  const replace = async (all: Record<string, unknown>): Promise<void> => {
    const temporary = await writeBeside(`${JSON.stringify(all, null, 2)}\n`);
    try {
      await rename(temporary, path);
    } catch (error) {
      // the authorization is never left in a file that nobody will use
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  };
  return {
    kind: "file",
    location: path,
    async read() {
      return kept.whole((await readAll())[key]);
    },
    async write(value) {
      await replace({ ...(await readAll()), [key]: value });
    },
    async isEmpty() {
      return !Object.hasOwn(await readAll(), key);
    },
    async erase() {
      const all = await readAll();
      if (!Object.hasOwn(all, key)) return;
      delete all[key];
      if (kept.passing && Object.keys(all).length === 0) await rm(path, { force: true });
      else await replace(all);
    },
    async canWrite() {
      try {
        await rm(await writeBeside(TRIAL));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function isInside(child: string, parent: string): boolean {
  const path = relative(resolve(parent), resolve(child));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

export interface StoreOptions {
  readonly apiUrl: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly run: ToolRunner;
  /** Only outside the production API (development, test, staging): forces the file. */
  readonly forceFile: boolean;
}

/**
 * The storage of this machine: the system one, when its tool exists and answers; otherwise, the file. A file inside the
 * project folder is refused (the token never goes to the repository).
 */
export function fallbackStore(options: Pick<StoreOptions, "apiUrl" | "env">): CredentialStore;
export function fallbackStore<T>(
  options: Pick<StoreOptions, "apiUrl" | "env">,
  kept: Kept<T>,
): SecretStore<T>;
export function fallbackStore(
  options: Pick<StoreOptions, "apiUrl" | "env">,
  kept: Kept<unknown> = AUTHORIZATION,
) {
  return fileStore(options.apiUrl, credentialsFile(options.env), kept);
}

/** The user's configuration folder is inside the project folder: the token would go to the repository. */
export class ConfigInsideProject extends Error {
  constructor() {
    super("a pasta de configuração do usuário fica dentro da pasta do projeto");
    this.name = "ConfigInsideProject";
  }
}

/** Whether the credentials file would fall inside the project folder (`HOME` or `XDG_CONFIG_HOME` inside it). */
export const isConfigInsideProject = (
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): boolean => isInside(credentialsFile(env), cwd);

export async function chooseStore(options: StoreOptions): Promise<CredentialStore>;
export async function chooseStore<T>(options: StoreOptions, kept: Kept<T>): Promise<SecretStore<T>>;
export async function chooseStore(options: StoreOptions, kept: Kept<unknown> = AUTHORIZATION) {
  const path = credentialsFile(options.env);
  if (isInside(path, options.cwd)) throw new ConfigInsideProject();
  if (!options.forceFile) {
    if (options.platform === "darwin") {
      if ((await options.run("/usr/bin/security", ["help"])).code !== -1) {
        return keychainMac(options.apiUrl, options.run, kept);
      }
    } else if (options.platform === "win32") {
      if (
        (
          await options.run("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "exit 0",
          ])
        ).code === 0
      ) {
        return dpapiWindows(options.apiUrl, options.env, options.run, kept);
      }
    } else if (options.env.DBUS_SESSION_BUS_ADDRESS) {
      if ((await options.run("secret-tool", ["--version"])).code === 0) {
        return secretToolLinux(options.apiUrl, options.run, kept);
      }
    }
  }
  return fileStore(options.apiUrl, path, kept);
}
