// The one way the CLI starts another program. A bare name is not enough: Windows looks in the current folder before the
// PATH, and on any system a relative entry of the PATH is a folder of wherever the command runs, so a project folder
// that carries a file named like the program would have it run. Here a name becomes a whole path first:
//
// - the system's own tools, by the path the system gives them;
// - any other program, from the PATH alone, skipping an entry that is not a whole path and a file that is in the
//   project, also through a link.
//
// The program started receives the PATH without those entries too, for what it starts in turn.
import {
  type ChildProcess,
  type SpawnOptions,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
  spawn,
  spawnSync,
} from "node:child_process";
import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join as joinPath, posix, win32 } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

export interface ProgramPlace {
  readonly env?: Env;
  readonly platform?: NodeJS.Platform;
  /** The folder the command runs in: its project is never a source of programs. */
  readonly cwd?: string;
  /** The real path of a program file, or null when there is none there (tests replace the disk). */
  readonly look?: (path: string) => string | null;
}

/** Folders of the system's own tools on Windows, under the system folder. */
const WINDOWS_TOOLS: Readonly<Record<string, readonly string[]>> = {
  "powershell.exe": ["System32", "WindowsPowerShell", "v1.0", "powershell.exe"],
  "rundll32.exe": ["System32", "rundll32.exe"],
};
const MAC_TOOLS: Readonly<Record<string, string>> = { open: "/usr/bin/open" };

const onDisk = (path: string): string | null => {
  try {
    if (!statSync(path).isFile()) return null;
    accessSync(path, constants.X_OK);
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/** The value of a variable, whose name has no case on Windows. */
function variable(env: Env, name: string, platform: NodeJS.Platform): [string, string] | null {
  const key = platform === "win32" ? Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase()) : name; // prettier-ignore
  const value = key === undefined ? undefined : env[key];
  return key === undefined || value === undefined ? null : [key, value];
}

/** A path that means the same from any folder: on Windows, with its drive or its server. */
const isWhole = (path: string, platform: NodeJS.Platform): boolean =>
  platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(path) : path.startsWith("/");

function isUnder(path: string, folder: string, platform: NodeJS.Platform): boolean {
  const { relative, isAbsolute, sep } = platform === "win32" ? win32 : posix;
  // macOS and Windows give the same file under another case
  const fold = (text: string) => (platform === "linux" ? text : text.toLowerCase());
  const rel = relative(fold(folder), fold(path));
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The folder as it is written and, when it is another, as it really is. */
function asWritten(folder: string): string[] {
  try {
    return [...new Set([folder, realpathSync.native(folder)])];
  } catch {
    return [folder];
  }
}

function* upFrom(folder: string): Generator<string> {
  for (let at = folder, up = dirname(at); ; at = up, up = dirname(at)) {
    yield at;
    if (up === at) return;
  }
}

/** The person's own folder, or one that holds it: what is kept in it is of the machine, though it may be a repository. */
const holdsHome = (folder: string): boolean =>
  asWritten(homedir()).some((home) => isUnder(home, folder, process.platform));

/**
 * The folders no program comes from: every project the folder is in, and not only the nearest. What marks a project came
 * with it, so a second `remotra.json` planted deeper cannot leave the outer folders in reach, nor can the lack of one:
 * the repository counts as well and, without either, the folder itself does.
 */
function projectFolders({ cwd = process.cwd(), look }: ProgramPlace): string[] {
  if (look) return [cwd];
  const starts = asWritten(cwd);
  const marked = starts.flatMap((start) => [...upFrom(start)]).filter((folder) => existsSync(joinPath(folder, "remotra.json")) || (existsSync(joinPath(folder, ".git")) && !holdsHome(folder))); // prettier-ignore
  const projects = marked.length ? marked : starts.filter((folder) => !holdsHome(folder));
  return [...new Set(projects.flatMap(asWritten))];
}

/** The entries of the PATH a program may come from, in order. */
function entries(place: ProgramPlace, platform: NodeJS.Platform, projects: string[]): string[] {
  const path = variable(place.env ?? process.env, "PATH", platform)?.[1] ?? (platform === "win32" ? "" : "/usr/bin:/bin"); // prettier-ignore
  return path
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => (platform === "win32" ? entry.replaceAll('"', "").trim() : entry))
    .filter((e) => isWhole(e, platform))
    .filter((e) => !(place.look ? [e] : asWritten(e)).some((at) => projects.some((folder) => isUnder(at, folder, platform)))); // prettier-ignore
}

/** The whole path of one of the system's own tools, or null when the name is not one. */
function systemTool(name: string, env: Env, platform: NodeJS.Platform): string | null {
  if (platform === "darwin") return MAC_TOOLS[name] ?? null;
  const tool = platform === "win32" ? WINDOWS_TOOLS[name.toLowerCase()] : undefined;
  if (!tool) return null;
  const system = variable(env, "SystemRoot", platform)?.[1] ?? "";
  return win32.join(isWhole(system, platform) ? system : "C:\\Windows", ...tool);
}

/** The whole path of the program to start, or null when this machine has none outside the project. */
export function programPath(name: string, place: ProgramPlace = {}): string | null {
  const platform = place.platform ?? process.platform;
  const known = isWhole(name, platform)
    ? name
    : systemTool(name, place.env ?? process.env, platform);
  if (known !== null) return known;
  const look = place.look ?? onDisk;
  const projects = projectFolders(place);
  const inProject = (real: string) => projects.some((folder) => isUnder(real, folder, platform));
  const { join } = platform === "win32" ? win32 : posix;
  const file = platform === "win32" && !/\.(?:exe|com)$/i.test(name) ? `${name}.exe` : name;
  for (const entry of entries(place, platform, projects)) {
    const real = look(join(entry, file));
    if (real !== null && !inProject(real)) return join(entry, file);
  }
  return null;
}

/** The environment of the program started: the same, with the PATH it may look in. */
function environment(place: ProgramPlace): NodeJS.ProcessEnv {
  const env = place.env ?? process.env;
  const key = variable(env, "PATH", process.platform)?.[0];
  if (key === undefined) return { ...env };
  const kept = entries(place, process.platform, projectFolders(place));
  const path = { [key]: kept.join(process.platform === "win32" ? ";" : ":") };
  // Windows leaves the current folder out of its own search when this name exists: for what the program starts in turn
  return {
    ...env,
    ...path,
    ...(process.platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}),
  };
}

const placeOf = (options: { cwd?: string | URL | undefined; env?: NodeJS.ProcessEnv | undefined }): ProgramPlace => ({
  ...(typeof options.cwd === "string" ? { cwd: options.cwd } : {}),
  ...(options.env ? { env: options.env } : {}),
}); // prettier-ignore

/** Starts a program without waiting for it; null when this machine has none outside the project. */
export function startProgram(
  name: string,
  args: readonly string[],
  options: SpawnOptions,
): ChildProcess | null {
  const place = placeOf(options);
  const path = programPath(name, place);
  return path === null ? null : spawn(path, args, { ...options, env: environment(place) });
}

const MISSING: SpawnSyncReturns<string> = { pid: 0, output: [], stdout: "", stderr: "", status: null, signal: null, error: new Error("program_not_found") }; // prettier-ignore

const NO_WATCHER = ["-c", "core.fsmonitor=false"];
// nor another content in the place of an object (`refs/replace`): what is looked at is what goes into the commit
const gitEnvironment = (place: ProgramPlace) => ({
  ...environment(place),
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
});

/**
 * Asks Git something and waits for the answer. The repository's own configuration names no program to start while its
 * files are compared (`core.fsmonitor`), nor to fetch an object that is missing (`GIT_NO_LAZY_FETCH`, which an older
 * Git does not know): the folder may have come with it. No question here may be one that runs a filter or a converter of
 * that configuration: none compares the files of the folder, and a diff says `--no-textconv`.
 */
export function runGit(
  args: readonly string[],
  options: SpawnSyncOptions & { readonly cwd: string },
): SpawnSyncReturns<string> {
  const place = placeOf(options);
  const path = programPath("git", place);
  if (path === null) return MISSING;
  return spawnSync(path, [...NO_WATCHER, ...args], { ...options, encoding: "utf8", env: gitEnvironment(place) }); // prettier-ignore
}

/** The same question, with the answer given in pieces as it comes; ends with it, or at the time given. */
export function readGit(
  args: readonly string[],
  options: { readonly cwd: string; readonly input: string; readonly until: number },
  read: (piece: Buffer) => void,
): Promise<void> {
  const place = { cwd: options.cwd };
  const path = programPath("git", place);
  if (path === null) return Promise.resolve();
  return new Promise((resolve) => {
    const child = spawn(path, [...NO_WATCHER, ...args], { cwd: options.cwd, env: gitEnvironment(place), stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); // prettier-ignore
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      child.kill();
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, options.until - Date.now()));
    child.stdout.on("data", (piece: Buffer) => {
      if (!over) read(piece);
      if (Date.now() >= options.until) done();
    });
    child.stdin.on("error", () => {}); // it left before reading everything: what it did not answer stays unread
    child.on("error", done);
    child.on("close", done);
    child.stdin.end(options.input);
  });
}
