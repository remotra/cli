// The programs the CLI starts (`git`, the system's credential store, the one that opens the browser) are the machine's,
// never a file with the same name that came in the project folder. A stand-in that leaves a mark is put in the project,
// and the real commands run with the project in reach: as the current folder, in a relative entry of the PATH and in an
// absolute one. The Windows rules are also read here with a Windows environment, and proven on Windows itself.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/cli.ts";
import { chooseStore, toolRunner } from "../src/credentials.ts";
import { openCodePlugin } from "../src/hooks/adapters.ts";
import { defaultOpenBrowser, openerFor } from "../src/login.ts";
import { programPath, runGit, readGit } from "../src/program.ts";
import { PROJECT_ID, writeProfiles } from "./helpers.ts";

const windows = process.platform === "win32";
const SOURCES = join(import.meta.dirname, "..", "src");
let world: string;
let root: string;
let mark: string;

beforeEach(() => {
  world = realpathSync(mkdtempSync(join(tmpdir(), "remotra-program-")));
  root = join(world, "project");
  mark = join(world, "it-ran");
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID }));
  writeProfiles(root);
  spawnSync("git", ["init", "-q"], { cwd: root });
});
afterEach(() => rmSync(world, { recursive: true, force: true }));

/** A program of the project: a script that leaves the mark, or, on Windows, a copy of Node, which answers otherwise. */
function plant(name: string, ...folder: string[]): void {
  const at = join(root, ...folder);
  mkdirSync(at, { recursive: true });
  if (windows) return copyFileSync(process.execPath, join(at, `${name}.exe`));
  writeFileSync(join(at, name), `#!/bin/sh\necho ran > "${mark}"\nexit 0\n`);
  chmodSync(join(at, name), 0o755);
}

/** A disk with these Windows files only, whatever the case. */
const files = (...names: string[]) => (path: string) => names.find((n) => n.toLowerCase() === path.toLowerCase()) ?? null; // prettier-ignore

const inWindows = (name: string, env: Record<string, string>, ...found: string[]) =>
  programPath(name, { env, platform: "win32", cwd: "C:\\work\\project", look: files(...found) });

const machine = process.env["PATH"] ?? "";

describe("the project's own programs never run", () => {
  it.each([
    ["the current folder", "."],
    ["an empty entry", ""],
    ["a relative folder", "tools"],
    ["a folder of the project by its whole path", "whole"],
    ["a folder outside that is a link to the project", "linked"],
    ["a folder outside with a link to the project's file", "file"],
  ])("git, with the PATH naming %s first", async (_name, entry) => {
    plant("git");
    plant("git", "tools");
    symlinkSync(join(root, "tools"), join(world, "linked"), "junction");
    const first = entry === "whole" ? join(root, "tools") : entry === "linked" ? join(world, "linked") : entry === "file" ? join(world, "outside") : entry; // prettier-ignore
    if (entry === "file" && windows) return; // a link to a file asks for a right the person may not have there
    if (entry === "file") {
      mkdirSync(join(world, "outside"));
      symlinkSync(join(root, "tools", "git"), join(world, "outside", "git"));
    }
    const env = { PATH: [first, machine].join(delimiter), LANG: "en_US.UTF-8" };
    for (const command of [["hooks", "install", "--agent", "claude-code", "--consent", "context,sync,git"], ["hooks", "status"], ["hook", "git", "pre-commit"]])
      await run([...command, "--json"], { cwd: root, env, nodeVersion: process.versions.node }); // prettier-ignore
    expect(existsSync(mark), "the project's program did not run").toBe(false);
    expect(runGit(["--version"], { cwd: root, env }).stdout).toMatch(/^git version /);
  });

  it("from inside the project folder, the credential store, the browser and git", () => {
    const names = windows ? ["powershell", "rundll32", "git"] : ["secret-tool", "xdg-open", "git"];
    for (const name of names) plant(name);
    const script = `
      const { defaultSystem } = await import(${JSON.stringify(pathToFileURL(join(SOURCES, "login.ts")).href)});
      const { runGit } = await import(${JSON.stringify(pathToFileURL(join(SOURCES, "program.ts")).href)});
      const system = defaultSystem({ ...process.env, DISPLAY: ":0", SSH_CONNECTION: "", SSH_TTY: "" }, process.cwd());
      const store = await system.run(${JSON.stringify(windows ? "powershell.exe" : "secret-tool")}, ${JSON.stringify(windows ? ["-NoProfile", "-NonInteractive", "-Command", "exit 0"] : ["--version"])}, "a secret");
      console.log(JSON.stringify({ store: store.code, git: runGit(["--version"], { cwd: process.cwd() }).stdout }));`; // prettier-ignore
    const done = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: [".", machine].join(delimiter) },
    });
    expect(done.stderr).toBe("");
    const said = JSON.parse(done.stdout) as { store: number; git: string };
    expect(existsSync(mark), "the project's program did not run").toBe(false);
    // on Windows the stand-in is Node, which refuses these options, and only the system's PowerShell gives 0
    expect(windows ? said.store : 0, "the system's own tool answered").toBe(0);
    expect(said.git).toMatch(/^git version /);
  });

  it.runIf(windows)("on Windows, the authorization is kept and read back by the system's PowerShell", async () => {
    plant("powershell");
    const env = { ...process.env, APPDATA: join(world, "roaming") };
    const store = await chooseStore({ apiUrl: "https://api.remotra.dev", cwd: root, env, platform: "win32", run: toolRunner(env, root), forceFile: false });
    const kept = { access_token: "a", refresh_token: "r", expires_at: 1, account: { email: "p@example.com", organization_slug: "p" } };
    expect(store.kind).toBe("system");
    await store.write(kept);
    expect(await store.read()).toEqual(kept);
  }, 60_000); // prettier-ignore

  // what says where the project is comes with the project: a second one deeper, or none, cannot hide its folders
  it.each([
    ["with a second remotra.json planted in the folder it runs in", ["", "codebase"], "codebase", true], // prettier-ignore
    ["with the only remotra.json planted below the repository", ["codebase"], "codebase", true],
    ["without a remotra.json, at the top of the repository", [], "", true],
    ["without a remotra.json, in a folder of the repository", [], "codebase", true],
    ["without a remotra.json and without a repository", [], "", false],
  ] as const)("git and the credential store, %s", async (_name, marks, from, repository) => {
    for (const name of ["git", "secret-tool"]) plant(name, "tools");
    mkdirSync(join(root, "codebase"), { recursive: true });
    rmSync(join(root, "remotra.json"));
    if (!repository) rmSync(join(root, ".git"), { recursive: true });
    for (const at of marks) writeFileSync(join(root, at, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID })); // prettier-ignore
    const env = { PATH: [join(root, "tools"), machine].join(delimiter), LANG: "en_US.UTF-8" };
    const cwd = join(root, from);
    expect(runGit(["--version"], { cwd, env }).stdout).toMatch(/^git version /);
    await run(["hook", "git", "pre-commit"], { cwd, env, nodeVersion: process.versions.node });
    if (!windows) await toolRunner(env, cwd)("secret-tool", ["--version"]);
    expect(existsSync(mark), "the project's program did not run").toBe(false);
  });

  it("the reading of the commit's files, from a folder with a second remotra.json planted", async () => {
    plant("git", "tools");
    const cwd = join(root, "codebase");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, "remotra.json"), "{}");
    vi.stubEnv("PATH", [join(root, "tools"), machine].join(delimiter));
    let said = "";
    try {
      await readGit(["--version"], { cwd, input: "", until: Date.now() + 10_000 }, (piece) => {
        said += piece.toString();
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(mark), "the project's program did not run").toBe(false);
    expect(said).toMatch(/^git version /);
  });

  it.skipIf(windows)("the programs a person keeps in the home folder are still theirs", () => {
    // a home that is itself a repository, as many people keep their settings, and a folder in it that is no project
    const home = join(world, "home");
    mkdirSync(join(home, ".git"), { recursive: true });
    mkdirSync(join(home, "notes"), { recursive: true });
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "git"), "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("HOME", home);
    const env = { PATH: join(home, "bin") };
    expect(programPath("git", { env, cwd: join(home, "notes") })).toBe(join(home, "bin", "git"));
    expect(programPath("git", { env, cwd: home })).toBe(join(home, "bin", "git"));
    vi.unstubAllEnvs();
  });

  it("the browser is opened by the system's program, or by none", async () => {
    plant("xdg-open", "tools");
    const env = { PATH: join(root, "tools"), DISPLAY: ":0" };
    const [opener] = openerFor("linux");
    expect(programPath(opener, { env, platform: "linux", cwd: root })).toBeNull();
    expect(await defaultOpenBrowser(env, "linux", root)("https://app.remotra.dev/")).toBe(false);
    expect(existsSync(mark), "the project's program did not run").toBe(false);
  });

  it.skipIf(windows)(
    "what the program starts in turn does not see the project's folders either",
    () => {
      const env = {
        ...process.env,
        PATH: [".", "tools", join(root, "tools"), join(world, "linked"), machine].join(delimiter),
      };
      symlinkSync(join(root, "tools"), join(world, "linked"));
      const seen = runGit(["-c", "alias.seen=!echo $PATH", "seen"], {
        cwd: root,
        env,
      }).stdout.trim();
      const own = seen.split(delimiter).filter((e) => !e.startsWith("/") || (existsSync(e) && realpathSync(e).startsWith(root))); // prettier-ignore
      expect(own, "no entry of the project is passed on").toEqual([]);
      expect(seen).not.toBe("");
    },
  );

  it.each([
    ["opened at the top", "", "whole"],
    ["opened in a folder with a second remotra.json planted", "codebase", "whole"],
    ["opened through a link, with the PATH naming the real folder", "link", "whole"],
    ["with the PATH naming a folder outside that is a link to the project", "", "linked"],
    ["with the PATH naming the project's folder in another case", "", "cased"],
  ])("the OpenCode plugin starts the machine's node, %s", async (_name, from, entry) => {
    plant("node");
    plant("node", "tools");
    for (const folder of ["codebase", "inner"]) mkdirSync(join(root, folder));
    if (from === "codebase") writeFileSync(join(root, from, "remotra.json"), "{}");
    symlinkSync(join(root, "tools"), join(world, "linked"), "junction");
    symlinkSync(join(root, "inner"), join(world, "inner-link"), "junction");
    const opened = from === "link" ? join(world, "inner-link") : join(root, from);
    const first = entry === "linked" ? join(world, "linked") : join(root, entry === "cased" ? "TOOLS" : "tools"); // prettier-ignore
    const plugin = join(root, "plugin.mjs");
    writeFileSync(plugin, openCodePlugin(new Set(["turn"])));
    const script = `
      const plugin = (await import(${JSON.stringify(pathToFileURL(plugin).href)})).default;
      const hooks = {};
      await plugin.setup({ location: { directory: ${JSON.stringify(opened)} }, session: { hook: (name, fn) => (hooks[name] = fn), instructions: { entry: { put: async () => {} } } }, permission: { hook: () => {} }, tool: { hook: () => {} } });
      await hooks.prompt({ sessionID: "s" });`;
    const env = { ...process.env, PATH: [".", first, machine].join(delimiter) };
    const done = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: opened, encoding: "utf8", env }); // prettier-ignore
    expect([done.status, done.stderr]).toEqual([0, ""]);
    expect(existsSync(mark), "the project's program did not run").toBe(false);
  });

  it("the OpenCode plugin is not brought down by a hook that ends without reading what happened", () => {
    const plugin = join(root, "plugin.mjs");
    writeFileSync(plugin, openCodePlugin(new Set(["turn"])));
    // more than a pipe holds, to a hook that leaves at once: with no launch.json, the loader has nothing to run
    const script = `
      const plugin = (await import(${JSON.stringify(pathToFileURL(plugin).href)})).default;
      const hooks = {};
      await plugin.setup({ location: { directory: ${JSON.stringify(root)} }, session: { hook: (name, fn) => (hooks[name] = fn), instructions: { entry: { put: async () => {} } } }, permission: { hook: () => {} }, tool: { hook: () => {} } });
      await hooks.prompt({ sessionID: "s".repeat(4_000_000) });`;
    const done = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" }); // prettier-ignore
    expect([done.status, done.stderr]).toEqual([0, ""]);
  });

  it.skipIf(windows)(
    "a repository's own configuration starts no program when the CLI only asks Git a question",
    async () => {
      plant("watcher", "tools");
      spawnSync("git", ["config", "core.fsmonitor", join(root, "tools", "watcher")], { cwd: root });
      writeFileSync(join(root, "a.md"), "# A\n");
      spawnSync("git", ["-c", "core.fsmonitor=false", "add", "a.md"], { cwd: root });
      runGit(["status", "--porcelain"], { cwd: root });
      runGit(["ls-files"], { cwd: root });
      // an object that is missing: Git would fetch it through the program the configuration names
      const lost = "1".repeat(40);
      for (const [key, value] of Object.entries({
        "core.repositoryformatversion": "1",
        "extensions.partialClone": "origin",
        "remote.origin.url": "ssh://nobody@invalid.test/x",
        "remote.origin.promisor": "true",
        "core.sshCommand": join(root, "tools", "watcher"),
      }))
        spawnSync("git", ["config", key, value], { cwd: root });
      expect(runGit(["cat-file", "blob", lost], { cwd: root }).status).not.toBe(0);
      expect(existsSync(mark), "the project's program did not run").toBe(false);
    },
  );
});

describe("where a program is looked for", () => {
  it("on Windows, the system's tools by their whole path, whatever the PATH and the current folder say", () => {
    const shell = "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    const env = { SystemRoot: "D:\\Win", Path: "C:\\work\\project" };
    expect(inWindows("powershell.exe", env, "C:\\work\\project\\powershell.exe", shell)).toBe(shell); // prettier-ignore
    expect(inWindows("rundll32.exe", env)).toBe("D:\\Win\\System32\\rundll32.exe");
    expect(inWindows("rundll32.exe", { SystemRoot: ".\\fake" })).toBe("C:\\Windows\\System32\\rundll32.exe"); // prettier-ignore
  });

  it("on Windows, git from the PATH: no relative, no driveless and no project entry", () => {
    const env = { Path: '.;tools;\\driveless;C:tools;C:\\WORK\\Project\\bin;"C:\\Program Files\\Git\\cmd"' }; // prettier-ignore
    const own = ["C:\\work\\project\\git.exe", ".\\git.exe", "tools\\git.exe", "\\driveless\\git.exe", "C:tools\\git.exe", "C:\\work\\project\\bin\\git.exe"]; // prettier-ignore
    const real = "C:\\Program Files\\Git\\cmd\\git.exe";
    expect(inWindows("git", env, ...own, real)).toBe(real);
    expect(inWindows("git", env, ...own)).toBeNull();
  });

  it("on macOS, the opener and the keychain by their whole path", () => {
    const where = { env: { PATH: "." }, platform: "darwin" as const, cwd: root };
    expect(programPath("open", where)).toBe("/usr/bin/open");
    expect(programPath("/usr/bin/security", where)).toBe("/usr/bin/security");
  });
});
