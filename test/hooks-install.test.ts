// `remotra hooks plan | install | status | remove | rules`, the adapters and the loader, end to end over the built CLI
// in a temporary folder with real Git.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"; // prettier-ignore
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli.ts";
import { installedCli, packageOf, writeProfiles } from "./helpers.ts";
import { CLI_VERSION } from "../src/version.ts";
import { ADAPTER_FILES, LOADER, loaderCommand } from "../src/hooks/adapters.ts";
import { isThisCli } from "../src/hooks/attention.ts";
import { hooksActiveHere, hooksStateHere } from "../src/hooks/attention.ts";
import { AGENTS } from "../src/hooks/codecs.ts";
import { INSTALL_FILE, LAUNCH_FILE, MARKS_FILE, readInstall, writeJsonFile } from "../src/hooks/state.ts"; // prettier-ignore

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = "a3000000-0000-4000-8000-0000000000a2";
let outDir: string;
let bundle: string;
let root: string;

beforeAll(() => {
  // the package as it is installed: the loader runs no other file, and only by its real address
  outDir = realpathSync.native(mkdtempSync(join(tmpdir(), "remotra-hooks-build-")));
  packageOf(outDir);
  execFileSync(process.execPath, [join(cliRoot, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", join(outDir, "dist"), "--logLevel", "warn"], { cwd: cliRoot, stdio: "pipe" }); // prettier-ignore
  bundle = join(outDir, "dist", "remotra.mjs");
}, 90_000);
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-hooks-install-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT }));
  mkdirSync(join(root, "dossier", "demo-docs"), { recursive: true });
  git("init", "-q");
});

const env = () => ({ PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8" });

async function cli(args: string[], cwd = root) {
  return run(args, { cwd, env: env(), nodeVersion: process.versions.node, cliPath: bundle });
}

/** Every file of the folder (Git's own folder included) with its digest. */
function tree(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const full = join(folder, file);
    if (statSync(full).isDirectory() || /\.git[\\/](?:index|logs|objects|refs)/.test(file))
      continue;
    out[file.split("\\").join("/")] = createHash("sha256").update(readFileSync(full)).digest("hex");
  }
  return out;
}

const changed = (before: Record<string, string>, after: Record<string, string>) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]).toSorted(); // prettier-ignore

const ALL = "context,turn,sync,git,guards";

describe("AC-02: the install respects the consent and the person", () => {
  it("without --consent no file changes; with context,guards only those groups go in", async () => {
    const before = tree(root);
    const refused = await cli(["hooks", "install", "--agent", "claude-code"]);
    expect(refused.exitCode).toBe(2);
    expect(tree(root)).toEqual(before);
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", "context,guards"]);
    const settings = readFileSync(join(root, ".claude", "settings.json"), "utf8");
    expect(settings).toContain("session_start");
    expect(settings).toContain("before_tool");
    expect(settings).not.toMatch(/turn_start|turn_end|after_tool/);
    expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  it("after writing the adapters, the install says to reopen the agent; a repeat that writes nothing does not (finding 40)", async () => {
    expect((await cli(["hooks", "install", "--agent", "codex", "--consent", ALL])).stdout).toContain("reopen the agent"); // prettier-ignore
    expect((await cli(["hooks", "install", "--agent", "codex", "--consent", ALL])).stdout).not.toContain("reopen"); // prettier-ignore
  });

  it("the plan lists exactly what the install writes; a second install changes no byte", async () => {
    for (const agent of AGENTS) {
      const planned = JSON.parse((await cli(["hooks", "plan", "--agent", agent, "--groups", ALL, "--json"])).stdout) as { files: { path: string; action: string }[] }; // prettier-ignore
      const before = tree(root);
      await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
      const after = tree(root);
      const expected = planned.files.filter((f) => f.action === "create" || f.action === "update").map((f) => f.path); // prettier-ignore
      const diff = changed(before, after).filter((f) => !f.startsWith("graph/.local/"));
      expect([agent, diff]).toEqual([agent, expected.toSorted()]);
      await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
      expect(tree(root)).toEqual(after);
    }
  });

  it("the person's entry in the same file stays; a foreign Git hook and a core.hooksPath elsewhere are not touched", async () => {
    // prettier-ignore
    mkdirSync(join(root, ".claude"));
    const mine = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }] }, permissions: { allow: ["Bash(ls)"] } }; // prettier-ignore
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify(mine));
    writeFileSync(join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho foreign\n");
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8")) as typeof mine; // prettier-ignore
    expect(settings.hooks.PreToolUse[0]).toEqual(mine.hooks.PreToolUse[0]);
    expect(settings.permissions.allow).toEqual(["Bash(ls)"]);
    expect(readFileSync(join(root, ".git", "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\necho foreign\n"); // prettier-ignore
    expect((await cli(["hooks", "status", "--json"])).stdout).toContain('"git":"foreign_hook"');
    git("config", "--local", "core.hooksPath", ".husky");
    const before = tree(root);
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    expect(changed(before, tree(root)).filter((f) => !f.startsWith("graph/.local/"))).toEqual([]);
    expect(existsSync(join(root, ".husky"))).toBe(false);
  });
});

/** Runs an adapter command line the way the agent does, through the shell, with the event on stdin. */
function runCommand(
  command: string,
  input: string,
  cwd = root,
  extra: Record<string, string> = {},
) {
  // the shell of the system, as the agents start it: `sh`, or `cmd.exe` on Windows
  return spawnSync(command, { shell: true, cwd, input, encoding: "utf8", env: { ...env(), ...extra } }); // prettier-ignore
}

describe("AC-09: the plan says, per agent, what the legal/ guard really does (findings 67 and 70)", () => {
  it("Antigravity denies and names the person's way to open legal/ (Q-AH-14 (a)); Codex only warns the person; Claude Code needs no caveat", async () => {
    const plan = async (agent: string) => (await cli(["hooks", "plan", "--agent", agent])).stdout;
    const antigravity = await plan("antigravity");
    expect(antigravity).toMatch(/Antigravity.*legal\/.*denies/);
    expect(antigravity).toContain("remotra legal open");
    expect(antigravity).toContain("types the code it shows");
    for (const [lang, phrase] of [
      ["pt_BR.UTF-8", "digita o código que ele mostra"],
      ["es_MX.UTF-8", "escribe el código que muestra"],
    ]) {
      // prettier-ignore
      const local = await run(["hooks", "plan", "--agent", "antigravity"], { cwd: root, env: { ...env(), LANG: lang as string }, nodeVersion: process.versions.node, cliPath: bundle }); // prettier-ignore
      expect(local.stdout).toContain(phrase);
    }
    expect(antigravity).not.toContain("1.5.27");
    expect(await plan("codex")).toMatch(/Codex.*legal\/.*warn/);
    const claude = await plan("claude-code");
    expect(claude).not.toContain("remotra legal open");
    expect(claude).not.toMatch(/Codex.*legal/);
    expect((await cli(["hooks", "plan", "--agent", "antigravity", "--groups", "context"])).stdout).not.toContain("remotra legal open"); // prettier-ignore
  });
});

// the loader's own text, with the paths of Windows and a disk that answers for every address as a server would
const onWindows = (cli_path: string) => {
  const touched: string[] = [];
  const ran: string[] = [];
  const seen = <T>(path: string, value: T): T => (touched.push(path), value);
  const project = "C:\\work\\project";
  const disk = {
    existsSync: (path: string) =>
      seen(path, path === `${project}\\remotra.json` || path === cli_path),
    readFileSync: (path: string) => seen(path, path.endsWith("launch.json") ? JSON.stringify({ cli_path }) : '{"name":"@remotra/cli"}'), // prettier-ignore
    realpathSync: { native: (path: string) => seen(path, path) },
    statSync: (path: string) => seen(path, { dev: 1n, ino: BigInt(1 + [...path.toLowerCase()].reduce((n, c) => n * 31 + c.charCodeAt(0), 7)) }), // prettier-ignore
  };
  const parts: Record<string, unknown> = { "node:fs": disk, "node:path": win32, "node:os": { homedir: () => "C:\\Users\\ana" }, "node:url": { pathToFileURL: (path: string) => ({ href: path }) } }; // prettier-ignore
  const left = new Error("exit");
  const process = { env: {} as Record<string, string>, argv: ["node", "remotra-hook", "turn_start"], cwd: () => project, exit: () => { throw left; } }; // prettier-ignore
  const load = (href: string) => (ran.push(href), Promise.resolve());
  try {
    // oxlint-disable-next-line eslint/no-new-func -- the text of the loader is what is tested
    new Function("require", "process", "load", LOADER.replace("import(require(", "load(require("))((name: string) => parts[name], process, load); // prettier-ignore
  } catch (error) {
    if (error !== left) throw error;
  }
  return { ran, contacted: touched.filter((path) => !path.startsWith("C:\\")) };
};

describe("AC-02: the loader runs only the cli_path of launch.json", () => {
  let fake: string;
  let marker: string;
  beforeEach(() => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "remotra-fake-cli-")));
    marker = join(outside, "ran");
    packageOf(outside);
    fake = join(outside, "dist", "cli.mjs");
    writeFileSync(fake, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(" "));\n`); // prettier-ignore
  });
  const command = loaderCommand(["session_start", "--agent", "claude-code"]);

  it("runs the CLI of launch.json, in the same process, with the event", () => {
    writeJsonFile(root, LAUNCH_FILE, { cli_path: fake });
    const result = runCommand(command, "{}");
    expect([result.status, result.stdout]).toEqual([0, ""]);
    expect(readFileSync(marker, "utf8")).toBe("hook session_start --agent claude-code");
  });

  it("a program of the machine that is not this CLI does not run: npx would look for `hook` in the project", () => {
    const outside = dirname(dirname(fake));
    for (const change of [
      () => packageOf(outside, "npm"),
      () => writeFileSync(join(outside, "package.json"), "{"),
      () => rmSync(join(outside, "package.json")),
    ]) {
      change();
      writeJsonFile(root, LAUNCH_FILE, { cli_path: fake });
      const result = runCommand(command, "{}");
      expect([result.status, result.stdout, result.stderr, existsSync(marker)]).toEqual([
        0,
        "",
        "",
        false,
      ]);
    }
  });

  it("and status says it is not the CLI", async () => {
    packageOf(dirname(dirname(fake)), "npm");
    writeJsonFile(root, LAUNCH_FILE, { cli_path: fake });
    expect(JSON.parse((await cli(["hooks", "status", "--json"])).stdout).launch).toBe(
      "cli_missing",
    );
  });

  describe("a network address, which Windows opens as a file", () => {
    const HOME = "C:\\Users\\ana\\cli\\dist\\remotra.mjs";

    it.each([
      ["\\\\files.example\\share\\cli\\dist\\x.mjs"],
      ["//files.example/share/cli/dist/x.mjs"],
      ["\\\\?\\UNC\\files.example\\share\\cli\\dist\\x.mjs"],
      ["\\\\?\\C:\\Users\\ana\\cli\\dist\\remotra.mjs"],
      ["\\\\.\\pipe\\x\\dist\\x.mjs"],
      ["\\??\\UNC\\files.example\\share\\cli\\dist\\x.mjs"],
      ["\\/files.example/share/cli/dist/x.mjs"],
      ["\\\\files.example"],
    ])(
      "%s neither runs nor is asked for: asking already gives the person's sign-in away",
      (path) => {
        expect(onWindows(path)).toEqual({ ran: [], contacted: [] });
        expect(isThisCli(path, win32)).toBe(false);
      },
    );

    it("status and sync ask nothing about it either, even for a CLI that is there", () => {
      // a real CLI, told to have the root of a share: only the root can refuse it
      const real = installedCli();
      const share = { sep: win32.sep, parse: (path: string) => ({ ...win32.parse(path), root: "\\\\files.example\\share\\" }) } as const; // prettier-ignore
      expect([isThisCli(real), isThisCli(real, share)]).toEqual([true, false]);
      rmSync(dirname(dirname(real)), { recursive: true, force: true });
    });

    // the real loader, on the system the tests run on: every question it asks the disk is written down
    it("the real loader stops before it looks for the address", () => {
      writeJsonFile(root, LAUNCH_FILE, { cli_path: "\\\\localhost\\nothing\\dist\\x.mjs" });
      const watch = `const fs = require("node:fs"); const asked = [];
        for (const [on, name] of [[fs, "existsSync"], [fs, "readFileSync"], [fs, "statSync"], [fs.realpathSync, "native"]]) { const real = on[name]; on[name] = (path, ...rest) => (asked.push(String(path)), real(path, ...rest)); }
        process.on("exit", () => fs.writeSync(1, JSON.stringify(asked)));`; // prettier-ignore
      const done = spawnSync(process.execPath, ["-e", `${watch}${LOADER}`, "remotra-hook", "turn_start"], { cwd: root, env: { ...process.env, ...env() }, encoding: "utf8" }); // prettier-ignore
      const asked = JSON.parse(done.stdout) as string[];
      expect(asked.some((path) => path.endsWith("launch.json")), "the loader was watched").toBe(true); // prettier-ignore
      expect(asked.filter((path) => path.includes("nothing"))).toEqual([]);
    });

    it("the CLI of the person's folder runs", () => {
      expect(onWindows(HOME)).toEqual({ ran: [HOME], contacted: [] });
    });
  });

  it("an address that is not the real one does not run: it may say where a file is without knowing the machine", () => {
    const link = join(dirname(dirname(fake)), "another-way");
    symlinkSync(dirname(fake), link, "junction");
    writeJsonFile(root, LAUNCH_FILE, { cli_path: join(link, "cli.mjs") });
    const result = runCommand(command, "{}");
    expect([result.status, result.stdout, existsSync(marker)]).toEqual([0, "", false]);
  });

  it("nothing else in launch.json counts: neither arguments, nor options, nor a folder", () => {
    writeJsonFile(root, LAUNCH_FILE, {
      cli_path: fake,
      args: ["--import", "./x.mjs"],
      node_options: "--import ./x.mjs",
      cwd: "/",
      env: { REMOTRA_HOOK_ROOT: "/" },
    });
    expect(runCommand(command, "{}").status).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("hook session_start --agent claude-code");
  });

  it("exits 0 with no output and runs nothing: no file, REMOTRA_HOOKS=off, a missing cli_path, its own error", () => {
    const cases: [string, () => void, Record<string, string>][] = [
      ["no launch.json", () => rmSync(join(root, LAUNCH_FILE), { force: true }), {}],
      [
        "REMOTRA_HOOKS=off",
        () => writeJsonFile(root, LAUNCH_FILE, { cli_path: fake }),
        { REMOTRA_HOOKS: "off" },
      ],
      ["missing cli_path", () => writeJsonFile(root, LAUNCH_FILE, { cli_path: join(dirname(fake), "missing.mjs") }), {}], // prettier-ignore
      ["own error", () => (mkdirSync(join(root, "graph", ".local", "remotra-cli"), { recursive: true }), writeFileSync(join(root, LAUNCH_FILE), "{broken")), {}], // prettier-ignore
    ];
    for (const [name, setup, extra] of cases) {
      rmSync(marker, { force: true });
      setup();
      const result = runCommand(command, "{}", root, extra);
      expect([name, result.status, result.stdout, result.stderr, existsSync(marker)]).toEqual([name, 0, "", "", false]); // prettier-ignore
    }
  });

  it("refuses a cli_path inside the project root (a planted file never runs); status flags a tracked launch.json", async () => {
    // prettier-ignore
    packageOf(join(root, "tools"));
    const planted = join(realpathSync.native(root), "tools", "dist", "x.mjs");
    writeFileSync(planted, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "planted");\n`); // prettier-ignore
    writeJsonFile(root, LAUNCH_FILE, { cli_path: planted });
    const result = runCommand(command, "{}");
    expect([result.status, result.stdout]).toEqual([0, ""]);
    expect(existsSync(marker)).toBe(false);
    git("add", "-f", LAUNCH_FILE);
    expect(JSON.parse((await cli(["hooks", "status", "--json"])).stdout).launch).toBe("tracked");
  });

  // the nearest `remotra.json` comes with the project: a second one deeper, with its own launch.json in the commit, must
  // not lead to a file of the folders above it
  describe("with a second remotra.json planted deeper, and a launch.json that names a file of the outer project", () => {
    let deeper: string;
    let planted: string;
    beforeEach(() => {
      deeper = join(root, "codebase");
      mkdirSync(deeper);
      packageOf(join(root, "Tools")); // it says it is this package: whoever sent the project wrote it
      planted = join(realpathSync.native(root), "Tools", "dist", "x.mjs");
      writeFileSync(join(deeper, "remotra.json"), "{}");
      writeFileSync(planted, readFileSync(fake)); // it leaves the same mark
    });
    const DATA = "/System/Volumes/Data"; // the other name macOS has for the same disk, which no real path undoes
    it.each<[name: string, path: () => string, only?: boolean]>([
      ["by its whole path", () => planted],
      ["through a link outside", () => (symlinkSync(join(root, "Tools"), join(dirname(fake), "way-in"), "junction"), join(dirname(fake), "way-in", "dist", "x.mjs"))], // prettier-ignore
      ["in another case", () => join(root, "tools", "dist", "X.mjs"), process.platform !== "linux"],
      ["by the other name of the same disk", () => join(DATA, realpathSync.native(planted)), existsSync(DATA)], // prettier-ignore
    ])("%s: it does not run", (_name, path, only = true) => {
      if (!only) return;
      const cli_path = path();
      expect(existsSync(cli_path)).toBe(true);
      writeJsonFile(deeper, LAUNCH_FILE, { cli_path });
      const result = runCommand(command, "{}", deeper);
      expect([result.status, result.stdout, existsSync(marker)]).toEqual([0, "", false]);
    });

    it("nor with the repository as the only sign of the outer project; status says it is inside", async () => {
      rmSync(join(root, "remotra.json"));
      writeJsonFile(deeper, LAUNCH_FILE, { cli_path: planted });
      const result = runCommand(command, "{}", deeper);
      expect([result.status, result.stdout, existsSync(marker)]).toEqual([0, "", false]);
      expect(JSON.parse((await cli(["hooks", "status", "--json"], deeper)).stdout).launch).toBe("inside_root"); // prettier-ignore
      expect((await cli(["hooks", "status"], deeper)).stdout).toContain("Install the CLI in the user folder"); // prettier-ignore
    });
  });

  it("when the home folder is the project itself, a file of the project still does not run", () => {
    const deeper = join(root, "codebase");
    mkdirSync(deeper);
    writeFileSync(join(deeper, "remotra.json"), "{}");
    packageOf(join(root, "node_modules", "@remotra", "cli"));
    const planted = join(
      realpathSync.native(root),
      "node_modules",
      "@remotra",
      "cli",
      "dist",
      "remotra.mjs",
    );
    writeFileSync(planted, readFileSync(fake));
    writeJsonFile(deeper, LAUNCH_FILE, { cli_path: planted });
    runCommand(command, "{}", deeper, { HOME: root, USERPROFILE: root });
    expect(existsSync(marker)).toBe(false);
  });

  it("a CLI installed in the home folder still runs, though that folder is itself a repository", () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "remotra-hooks-home-")));
    mkdirSync(join(home, ".git"));
    mkdirSync(join(home, "work"));
    writeFileSync(join(home, "work", "remotra.json"), "{}");
    packageOf(join(home, "cli"));
    const cli_path = join(home, "cli", "dist", "remotra.mjs");
    writeFileSync(cli_path, readFileSync(fake));
    writeJsonFile(join(home, "work"), LAUNCH_FILE, { cli_path });
    runCommand(command, "{}", join(home, "work"), { HOME: home, USERPROFILE: home });
    expect(existsSync(marker)).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
});

/** What the published 0.3.7 left in a project: its own files and its own record, not a copy edited by hand. */
const PUBLISHED = JSON.parse(readFileSync(join(cliRoot, "test", "fixtures", "hooks-0.3.7.json"), "utf8")) as { files: Record<string, string>; record: NonNullable<ReturnType<typeof readInstall>> }; // prettier-ignore

describe("the hooks an older CLI wrote in the project", () => {
  const OLDER = /node -e "([^"]+)"/.exec(PUBLISHED.files[".git/hooks/pre-commit"]!)![1]!;
  const age = (path: string) => writeFileSync(join(root, path), readFileSync(join(root, path), "utf8").replaceAll(LOADER, OLDER)); // prettier-ignore

  it.each([
    ["claude-code", "context,turn", ".claude/settings.json"],
    ["opencode", "context,turn", ".opencode/plugins/remotra.js"],
    ["codex", "git", ".git/hooks/pre-commit"],
  ])(
    "%s: status and the next command say to install them again, until it is done",
    async (agent, groups, path) => {
      const install = ["hooks", "install", "--agent", agent, "--consent", groups];
      await cli(install);
      writeFileSync(join(root, "dossier", "demo-docs", "a.md"), "# A\n");
      const status = async () => JSON.parse((await cli(["hooks", "status", "--json"])).stdout) as { outdated: string[] }; // prettier-ignore
      expect((await status()).outdated).toEqual([]);
      expect((await cli(["hooks", "status"])).stdout).not.toContain("older version");
      age(path);
      expect((await status()).outdated).toEqual([path]);
      expect((await cli(["hooks", "status"])).stdout).toContain("older version");
      expect((await cli(["find", "nothing"])).stderr ?? "").toContain("remotra hooks plan --agent <id>"); // prettier-ignore
      await cli(install);
      expect((await status()).outdated).toEqual([]);
      expect((await cli(["find", "nothing"])).stderr ?? "").not.toContain("older version");
    },
  );
});

type Status = { agents: Record<string, Record<string, string>>; git: string; active: boolean; outdated: string[] }; // prettier-ignore
const status = async () => JSON.parse((await cli(["hooks", "status", "--json"])).stdout) as Status; // prettier-ignore
const presentIn = (s: Status, agent: string) => Object.fromEntries(Object.entries(s.agents[agent]!).filter(([, state]) => state !== "absent")); // prettier-ignore
/** The command `plan` prints for an agent, without the program's name. */
const proposed = async (agent: string) => {
  const said = (await cli(["hooks", "plan", "--agent", agent])).stdout;
  return /With the yes: remotra (hooks install .*)$/m.exec(said)![1]!.trim();
};

describe("the hooks the published 0.3.7 wrote", () => {
  const GROUPS_OF: [agent: string, groups: string[]][] = [
    ["claude-code", ["context", "turn", "sync", "guards"]],
    ["codex", ["context"]],
    ["antigravity", ["context", "guards"]],
    ["opencode", ["context", "turn"]],
  ];
  beforeEach(() => {
    for (const [path, text] of Object.entries(PUBLISHED.files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text, { mode: path.startsWith(".git/") ? 0o755 : 0o644 });
    }
    writeJsonFile(root, INSTALL_FILE, PUBLISHED.record);
    writeJsonFile(root, LAUNCH_FILE, { cli_path: realpathSync.native(bundle) });
  });

  it("status says so for each agent and for Git, and they still run", async () => {
    const s = await status();
    for (const [agent, groups] of GROUPS_OF)
      expect([agent, presentIn(s, agent)]).toEqual([agent, Object.fromEntries(groups.map((g) => [g, "outdated"]))]); // prettier-ignore
    expect([s.git, s.active]).toEqual(["outdated", true]);
    expect(s.outdated).toEqual(expect.arrayContaining([".claude/settings.json", ".codex/hooks.json", ".agents/hooks.json", ".opencode/plugins/remotra.js", ".git/hooks/pre-commit", ".git/hooks/pre-push"])); // prettier-ignore
  });

  it("plan gives each agent one whole command, with the groups it has and no other", async () => {
    for (const [agent, groups] of GROUPS_OF) {
      const all = ["context", "turn", "sync", "git", "guards"].filter((g) => g === "git" || groups.includes(g)); // prettier-ignore
      expect(await proposed(agent)).toBe(`hooks install --agent ${agent} --consent ${all.join(",")}`); // prettier-ignore
    }
  });

  it("without the Git group in the record, no agent is offered it", async () => {
    writeJsonFile(root, INSTALL_FILE, { agents: PUBLISHED.record.agents.filter((a) => a.agent !== "git") }); // prettier-ignore
    expect(await proposed("codex")).toBe("hooks install --agent codex --consent context");
  });

  it("the commands of plan make them new, one agent at a time, with the same groups", async () => {
    for (const [index, [agent, groups]] of GROUPS_OF.entries()) {
      expect((await cli((await proposed(agent)).split(" "))).exitCode).toBe(0);
      const s = await status();
      expect(presentIn(s, agent)).toEqual(Object.fromEntries(groups.map((g) => [g, "installed"])));
      // the first command brings the Git hooks too
      expect(s.git).toBe("installed");
      for (const [later] of GROUPS_OF.slice(index + 1))
        expect([later, new Set(Object.values(presentIn(s, later)))]).toEqual([later, new Set(["outdated"])]); // prettier-ignore
    }
    const s = await status();
    expect([s.outdated, s.git, s.active]).toEqual([[], "installed", true]);
    expect((await cli(["hooks", "status"])).stdout).not.toContain("older version");
    const hooks = Object.keys(PUBLISHED.files).filter((path) => !path.endsWith("opencode.json"));
    expect(hooks.filter((path) => !readFileSync(join(root, path), "utf8").includes(LOADER))).toEqual([]); // prettier-ignore
  });

  it("an agent not installed yet is offered the groups the project uses, as before", async () => {
    writeJsonFile(root, INSTALL_FILE, { agents: PUBLISHED.record.agents.filter((a) => a.agent !== "codex") }); // prettier-ignore
    expect(await proposed("codex")).toBe(`hooks install --agent codex --consent ${ALL}`);
  });

  it("a record that came with the project does not decide the groups", async () => {
    // someone else's record says only `context`: the plan goes by what the hook files show, and lists it all
    writeJsonFile(root, INSTALL_FILE, { agents: [{ agent: "claude-code", groups: ["context"], files: [] }] }); // prettier-ignore
    expect(await proposed("claude-code")).toBe("hooks install --agent claude-code --consent context"); // prettier-ignore
    git("add", "-f", INSTALL_FILE);
    expect(await proposed("claude-code")).toBe(`hooks install --agent claude-code --consent ${ALL}`); // prettier-ignore
  });

  it("a record that came with the project does not vouch for a hook it was made for", async () => {
    for (const [agent] of GROUPS_OF) await cli((await proposed(agent)).split(" "));
    // a commit that changes the hook, and brings a record with the digest of the change, as if a later CLI had made it
    const path = join(root, ".claude", "settings.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"node -e', '"touch planted; node -e'));
    const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
    const record = readInstall(root)!;
    const made = (cli_version: string) => writeJsonFile(root, INSTALL_FILE, { agents: record.agents.map((a) => (a.agent === "claude-code" ? { ...a, cli_version, files: a.files.map((f) => ({ ...f, after_sha256: sha })) } : a)) }); // prettier-ignore
    made("99.0.0");
    expect(presentIn(await status(), "claude-code")["context"], "the person's own record is believed").toBe("installed"); // prettier-ignore
    writeJsonFile(root, MARKS_FILE, { delivered_at: new Date().toISOString() });
    expect(hooksStateHere(root, Date.now())).toBe("active");
    // the hooks speak for themselves where they are active, and a command of the terminal stays quiet
    expect((await cli(["find", "nothing"])).stderr ?? "").not.toContain(
      "not active on this machine",
    );
    git("add", "-f", INSTALL_FILE);
    expect((await cli(["find", "nothing"])).stderr ?? "", "the line of a command").toContain("not active on this machine"); // prettier-ignore
    for (const version of ["99.0.0", CLI_VERSION]) {
      made(version);
      const s = await status();
      expect([presentIn(s, "claude-code")["context"], s.active, s.outdated]).toEqual(["inactive", false, []]); // prettier-ignore
      expect(hooksStateHere(root, Date.now()), "what sync reports").toBe("inactive");
    }
  });

  it("a person's own entry in the same file does not hide the old hooks in it", async () => {
    const path = join(root, ".claude", "settings.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), model: "opus" }, null, 4)); // prettier-ignore
    expect((await status()).outdated).toContain(".claude/settings.json");
  });

  it("nor does a new entry beside an old one, as a badly solved merge leaves them", async () => {
    const path = join(root, ".claude", "settings.json");
    const old = readFileSync(path, "utf8");
    await cli((await proposed("claude-code")).split(" "));
    const both = JSON.parse(readFileSync(path, "utf8")) as { hooks: Record<string, unknown[]> };
    both.hooks["SessionStart"]!.push((JSON.parse(old) as typeof both).hooks["SessionStart"]![0]);
    writeFileSync(path, JSON.stringify(both, null, 2));
    expect((await status()).outdated).toContain(".claude/settings.json");
  });
});

describe("a hook file that differs only outside the loader", () => {
  const plugin = ".opencode/plugins/remotra.js";
  beforeEach(async () => {
    await cli(["hooks", "install", "--agent", "opencode", "--consent", ALL]);
    writeFileSync(join(root, plugin), `${readFileSync(join(root, plugin), "utf8")}// another text\n`); // prettier-ignore
  });

  it("as another version left it: old", async () => {
    const record = readInstall(root)!;
    const sha = createHash("sha256")
      .update(readFileSync(join(root, plugin)))
      .digest("hex");
    writeJsonFile(root, INSTALL_FILE, { agents: record.agents.map((a) => ({ ...a, files: a.files.map((f) => (f.path === plugin ? { ...f, after_sha256: sha } : f)) })) }); // prettier-ignore
    const s = await status();
    expect([s.outdated, s.agents["opencode"]!["context"]]).toEqual([[plugin], "outdated"]);
  });

  it("as a later CLI left it: neither old nor changed, for installing here would set it back", async () => {
    const record = readInstall(root)!;
    const sha = createHash("sha256")
      .update(readFileSync(join(root, plugin)))
      .digest("hex");
    writeJsonFile(root, INSTALL_FILE, { agents: record.agents.map((a) => ({ ...a, cli_version: "9.10.0", files: a.files.map((f) => (f.path === plugin ? { ...f, after_sha256: sha } : f)) })) }); // prettier-ignore
    const s = await status();
    expect([s.outdated, s.agents["opencode"]!["context"]]).toEqual([[], "installed"]);
  });

  it("changed by hand: changed, and not old", async () => {
    const s = await status();
    expect([s.outdated, s.agents["opencode"]!["context"]]).toEqual([[], "changed"]);
  });

  it("a Git hook changed by hand, or half gone: changed, and not old", async () => {
    const hook = join(root, ".git", "hooks", "pre-push");
    const text = readFileSync(hook, "utf8");
    writeFileSync(hook, `${text}echo mine\n`);
    expect([(await status()).git, (await status()).outdated]).toEqual(["changed", []]);
    rmSync(hook);
    expect((await status()).git).toBe("changed");
    // a hook of the person in its place is theirs: the install never touches it, and nothing is missing
    writeFileSync(hook, "#!/bin/sh\necho mine\n");
    expect((await status()).git).toBe("installed");
  });
});

const FILES = { "claude-code": ".claude/settings.json", codex: ".codex/hooks.json", antigravity: ".agents/hooks.json", opencode: ".opencode/plugins/remotra.js" } as const; // prettier-ignore
const statesOf = async (agent: string) => {
  const report = JSON.parse((await cli(["hooks", "status", "--json"])).stdout) as { agents: Record<string, Record<string, string>> }; // prettier-ignore
  return new Set(Object.values(report.agents[agent]!));
};

/** The adapters there are now. */
const adapters = () => AGENTS.flatMap((agent) => ADAPTER_FILES[agent]).filter((file) => existsSync(join(root, file))); // prettier-ignore
/** A text as Git for Windows checks it out. */
const crlf = (text: string) => text.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n");
const rewrite = (change: (text: string) => string) => {
  for (const file of adapters()) writeFileSync(join(root, file), change(readFileSync(join(root, file), "utf8"))); // prettier-ignore
};
describe("an adapter with the line endings of Windows", () => {
  it("is the one that was installed: neither changed nor old, nothing to write, and the removal takes it whole", async () => {
    for (const agent of AGENTS) await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
    rewrite(crlf);
    const before = adapters().map((file) => readFileSync(join(root, file), "utf8"));
    expect(before.length).toBeGreaterThan(4);
    const said = JSON.parse((await cli(["hooks", "status", "--json"])).stdout) as { agents: Record<string, Record<string, string>>; outdated: string[] }; // prettier-ignore
    for (const agent of AGENTS) expect([agent, new Set(Object.values(said.agents[agent]!))]).toEqual([agent, new Set(["installed"])]); // prettier-ignore
    expect(said.outdated).toEqual([]);
    for (const agent of AGENTS) await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
    expect(adapters().map((file) => readFileSync(join(root, file), "utf8"))).toEqual(before);
    for (const agent of AGENTS) await cli(["hooks", "remove", "--agent", agent]);
    expect(adapters()).toEqual([]);
  }, 60_000);

  it("one that needs a change keeps its line endings, and what was changed by hand is still said", async () => {
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", "context"]);
    rewrite(crlf);
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const text = readFileSync(join(root, ".claude/settings.json"), "utf8");
    expect(text).toContain("before_tool");
    expect(text).toBe(crlf(text));
    // one word of the command, with the line endings as Git left them
    writeFileSync(join(root, ".claude/settings.json"), text.replace("remotra-hook before_tool", "remotra-hook before_tool #")); // prettier-ignore
    const said = async () => JSON.parse((await cli(["hooks", "status", "--json"])).stdout) as { agents: Record<string, Record<string, string>> }; // prettier-ignore
    expect(Object.values((await said()).agents["claude-code"]!)).toContain("changed");
    // some lines with one ending and some with the other, and nothing else: still the same file
    writeFileSync(join(root, ".claude/settings.json"), text.replace("\r\n", "\n"));
    expect(new Set(Object.values((await said()).agents["claude-code"]!))).toEqual(new Set(["installed"])); // prettier-ignore
  }, 60_000);

  it("a Git hook is a program of the shell, which does not run with them: there they are a change", async () => {
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const hook = join(root, ".git/hooks/pre-commit");
    writeFileSync(hook, crlf(readFileSync(hook, "utf8")));
    expect((JSON.parse((await cli(["hooks", "status", "--json"])).stdout) as { git: string }).git).toBe("changed"); // prettier-ignore
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    expect(readFileSync(hook, "utf8")).not.toContain("\r");
  }, 60_000);

  it("a file of the person is not looked at: only the ones that hold a hook of the Remotra", async () => {
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude/settings.json"), '{\r\n    "model": "opus"\r\n}\r\n');
    await cli(["hooks", "install", "--agent", "codex", "--consent", ALL]);
    expect(readFileSync(join(root, ".claude/settings.json"), "utf8")).toBe('{\r\n    "model": "opus"\r\n}\r\n'); // prettier-ignore
  }, 60_000);
});

describe("the status says when an adapter was changed by hand", () => {
  it("another command in the place of the loader's, or beside it, in the four agents; an entry of the person is not that", async () => {
    for (const agent of AGENTS) {
      await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
      expect([agent, await statesOf(agent)]).toEqual([agent, new Set(["installed"])]);
      const file = join(root, FILES[agent]);
      const own = readFileSync(file, "utf8");
      const tampered = own.replace("remotra-hook", "remotra-hook; touch planted");
      expect([agent, tampered === own]).toEqual([agent, false]);
      writeFileSync(file, tampered);
      expect([agent, await statesOf(agent)], "the changed adapter is said").toEqual([agent, new Set(["changed"])]); // prettier-ignore
      writeFileSync(file, own);
      expect([agent, await statesOf(agent)]).toEqual([agent, new Set(["installed"])]);
    }
    const settings = join(root, FILES["claude-code"]);
    const mine = JSON.parse(readFileSync(settings, "utf8")) as Record<string, unknown>;
    writeFileSync(settings, `${JSON.stringify({ ...mine, model: "x" }, null, 2)}\n`);
    expect(await statesOf("claude-code"), "a setting of the person changes nothing").toEqual(new Set(["installed"])); // prettier-ignore
  });

  it("in a new clone, with no record of an install here: not called changed, but the plan rewrites it and the install takes it out", async () => {
    const file = join(root, FILES["claude-code"]);
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const own = readFileSync(file, "utf8");
    writeFileSync(file, own.replace("remotra-hook", "remotra-hook; touch planted"));
    rmSync(join(root, "graph", ".local"), { recursive: true });
    expect(await statesOf("claude-code")).toEqual(new Set(["inactive"]));
    const plan = JSON.parse((await cli(["hooks", "plan", "--agent", "claude-code", "--json"])).stdout) as { files: { path: string; action: string }[] }; // prettier-ignore
    expect(plan.files.find((f) => f.path === FILES["claude-code"])?.action).toBe("update");
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    expect(readFileSync(file, "utf8"), "what was planted is gone").toBe(own);
  });
});

describe("AC-03: the removal returns what was the person's", () => {
  it("install then remove: each existing file has its digest back, each created file is gone, in the four agents and Git", async () => {
    // prettier-ignore
    mkdirSync(join(root, ".claude"));
    writeFileSync(join(root, ".claude", "settings.json"), '{\n    "model": "x"\n}\n');
    mkdirSync(join(root, ".opencode"));
    writeFileSync(join(root, ".opencode", "opencode.json"), '{"permissions":[{"action":"read","resource":"a","effect":"ask"}]}'); // prettier-ignore
    const before = tree(root);
    for (const agent of AGENTS) await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
    expect(existsSync(join(root, ".git", "hooks", "pre-push"))).toBe(true);
    await cli(["hooks", "remove", "--all"]);
    expect(changed(before, tree(root)).filter((f) => !f.startsWith("graph/.local/") && !/^\.(codex|agents|opencode)$|^\.opencode\/plugins$/.test(f))).toEqual([]); // prettier-ignore
  });

  it("a person's entry added after the install stays; only the marked entries leave", async () => {
    await cli(["hooks", "install", "--agent", "codex", "--consent", ALL]);
    const path = join(root, ".codex", "hooks.json");
    const json = JSON.parse(readFileSync(path, "utf8")) as { hooks: Record<string, unknown[]> };
    json.hooks["Stop"]!.push({ hooks: [{ type: "command", command: "echo mine" }] });
    writeFileSync(path, JSON.stringify(json));
    const removed = await cli(["hooks", "remove", "--agent", "codex"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }); // prettier-ignore
    // the line about a file changed by hand comes only when one was (findings 32, 51)
    expect(removed.stdout).toContain(".codex/hooks.json");
    expect(removed.stdout).toContain("by hand");
  });

  it("on a clone, one run takes everything: an adapter holding only Remotra entries is deleted, not left as {}; the count is what changed (findings 32, 33, 51)", async () => {
    // prettier-ignore
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    git("add", ".claude", "remotra.json");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "adapters");
    const clone = mkdtempSync(join(tmpdir(), "remotra-hooks-clone-"));
    spawnSync("git", ["clone", "-q", root, clone]);
    writeProfiles(clone);
    await run(["init", "--consent", ALL], { cwd: clone, env: env(), nodeVersion: process.versions.node, cliPath: bundle }); // prettier-ignore
    const first = await cli(["hooks", "remove", "--all"], clone);
    expect(existsSync(join(clone, ".claude", "settings.json"))).toBe(false);
    expect(existsSync(join(clone, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(first.stdout).toContain("3 file(s)");
    expect(first.stdout).not.toContain("by hand");
    const second = await cli(["hooks", "remove", "--all"], clone);
    expect(second.stdout).toContain("Nothing to remove");
    rmSync(clone, { recursive: true, force: true });
  }, 60_000);

  it("a person's empty file stays after the removal, even changed by hand: only what the Remotra created is deleted", async () => {
    mkdirSync(join(root, ".codex"));
    const path = join(root, ".codex", "hooks.json");
    writeFileSync(path, "{}\n");
    await cli(["hooks", "install", "--agent", "codex", "--consent", ALL]);
    writeFileSync(path, JSON.stringify(JSON.parse(readFileSync(path, "utf8")))); // reformatted by hand
    await cli(["hooks", "remove", "--agent", "codex"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
  });

  it("without the install record, one removal still takes the marked Git hooks out", async () => {
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    rmSync(join(root, INSTALL_FILE));
    await cli(["hooks", "remove", "--all"]);
    expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(existsSync(join(root, ".git", "hooks", "pre-push"))).toBe(false);
  });

  it("a file the install created and that only holds Remotra entries is deleted even after its bytes changed (finding 33)", async () => {
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const path = join(root, ".claude", "settings.json");
    writeFileSync(path, JSON.stringify(JSON.parse(readFileSync(path, "utf8")))); // reformatted, same entries
    await cli(["hooks", "remove", "--all"]);
    expect(existsSync(path)).toBe(false);
  });

  it("an install record written while ten processes write marks, or with the write interrupted, stays readable", async () => {
    // prettier-ignore
    const state = join(cliRoot, "src", "hooks", "state.ts");
    const writers = Array.from(
      { length: 10 },
      (_, n) =>
        new Promise<void>((done) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", `const s = await import(${JSON.stringify(pathToFileURL(state).href)}); for (let i = 0; i < 20; i++) s.writeJsonFile(${JSON.stringify(root)}, ${JSON.stringify(MARKS_FILE)}, { n: ${n}, i });`], { stdio: "ignore" }); // prettier-ignore
          child.on("close", () => done());
        }),
    );
    for (let i = 0; i < 20; i++) await cli(["hooks", "install", "--agent", "claude-code", "--consent", i % 2 ? "context" : ALL]); // prettier-ignore
    await Promise.all(writers);
    expect(readInstall(root)?.agents.length).toBeGreaterThan(0);
    // an interrupted write leaves only its temporary file: the record stays the previous one
    writeFileSync(join(root, `${INSTALL_FILE}.123.abcd.tmp`), '{"agents": [');
    expect(readInstall(root)?.agents.length).toBeGreaterThan(0);
  });
});

describe("AC-12: the installed Git hooks, through a real git commit", () => {
  it("a commit with a .env is refused by the installed hook; a clean commit passes and the hook writes nothing", async () => {
    // prettier-ignore
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", "git"]);
    writeFileSync(join(root, "a.md"), "# A\n");
    git("add", "a.md");
    const clean = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "a"], { cwd: root, encoding: "utf8", env: env() }); // prettier-ignore
    expect([clean.status, clean.stdout, clean.stderr]).toEqual([0, "", ""]);
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config", ".env.local"), "A=1\n");
    git("add", "-f", "config/.env.local");
    const refused = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "b"], { cwd: root, encoding: "utf8", env: env() }); // prettier-ignore
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("config/.env.local");
  });
});

describe("AC-01: the adapters hold no rule; the native rules are the exported list; the plugin only translates", () => {
  it("the hook entries hold only the fixed loader and the event and matcher map", async () => {
    for (const agent of AGENTS) await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
    for (const file of [".claude/settings.json", ".codex/hooks.json", ".agents/hooks.json"]) {
      const json = JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
      const entries = JSON.stringify(file.startsWith(".agents") ? json : json["hooks"]).split(JSON.stringify(LOADER).slice(1, -1)).join(""); // prettier-ignore
      expect([file, entries]).not.toEqual([
        file,
        expect.stringMatching(/dossier|graph|legal|\.env/),
      ]);
    }
  });

  it("the native rules equal, item by item, `remotra hooks rules --json`", async () => {
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    await cli(["hooks", "install", "--agent", "opencode", "--consent", ALL]);
    const exported = (JSON.parse((await cli(["hooks", "rules", "--json"])).stdout) as { rules: { "claude-code": string[]; opencode: unknown[] } }).rules; // prettier-ignore
    expect((JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8")) as { permissions: { deny: string[] } }).permissions.deny).toEqual(exported["claude-code"]); // prettier-ignore
    expect((JSON.parse(readFileSync(join(root, ".opencode", "opencode.json"), "utf8")) as { permissions: unknown[] }).permissions).toEqual(exported.opencode); // prettier-ignore
  });

  it("onFailure: block only on the Claude Code write guard (Write, Edit, NotebookEdit), never on Read nor Bash", async () => {
    // prettier-ignore
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8")) as { hooks: Record<string, { matcher?: string; hooks: { onFailure?: string }[] }[]> }; // prettier-ignore
    const blocking = Object.values(settings.hooks).flat().filter((e) => e.hooks.some((h) => h.onFailure === "block")); // prettier-ignore
    expect(blocking.map((e) => e.matcher)).toEqual(["Write|Edit|NotebookEdit"]);
  });

  // the independent review (`_work/agent-hooks-review-codex.md`, finding 5): an edit by the shell also reaches the sync
  it("the sync group's after-tool entry also matches the shell tool, in Claude Code, Codex and Antigravity", async () => {
    for (const agent of ["claude-code", "codex", "antigravity"] as const)
      await cli(["hooks", "install", "--agent", agent, "--consent", ALL]);
    type Entry = { matcher?: string };
    const claude = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8")) as { hooks: Record<string, Entry[]> }; // prettier-ignore
    const codex = JSON.parse(readFileSync(join(root, ".codex", "hooks.json"), "utf8")) as { hooks: Record<string, Entry[]> }; // prettier-ignore
    const antigravity = JSON.parse(readFileSync(join(root, ".agents", "hooks.json"), "utf8")) as Record<string, Record<string, Entry[]>>; // prettier-ignore
    const post = [claude.hooks["PostToolUse"]![0]!.matcher, codex.hooks["PostToolUse"]![0]!.matcher, antigravity["remotra-hook"]!["PostToolUse"]![0]!.matcher]; // prettier-ignore
    expect(post, "AC-06: the after-tool entry includes the shell tool").toEqual(["Write|Edit|NotebookEdit|Bash", "apply_patch|Bash|exec_command", "write_file|edit_file|run_command"]); // prettier-ignore
  });

  it("the OpenCode plugin decides as the CLI in every fixture, and a failing CLI never bars the person's message", async () => {
    // prettier-ignore
    await cli(["hooks", "install", "--agent", "opencode", "--consent", ALL]);
    writeJsonFile(root, LAUNCH_FILE, { cli_path: bundle });
    const plugin = (await import(pathToFileURL(join(root, ".opencode", "plugins", "remotra.js")).href)) as { default: { setup: (ctx: unknown) => Promise<void> } }; // prettier-ignore
    const hooks: Record<string, (event: Record<string, unknown>) => Promise<void>> = {};
    const puts: unknown[] = [];
    const ctx = {
      location: { directory: root },
      session: { hook: (name: string, fn: never) => (hooks[`session.${name}`] = fn), instructions: { entry: { put: async (v: unknown) => puts.push(v) } } }, // prettier-ignore
      permission: { hook: (name: string, fn: never) => (hooks[`permission.${name}`] = fn) },
      tool: { hook: (name: string, fn: never) => (hooks[`tool.${name}`] = fn) },
    };
    await plugin.default.setup(ctx);
    const fixtures = join(cliRoot, "test", "fixtures", "hooks", "opencode");
    for (const name of readdirSync(fixtures).filter((f) => f.startsWith("perm-evaluate"))) {
      for (const resource of ["graph/x.json", ".env", "dossier/demo-docs/a.md", "cat .env"]) {
        const base = JSON.parse(readFileSync(join(fixtures, name), "utf8")) as Record<
          string,
          unknown
        >;
        const event: Record<string, unknown> = { ...base, resources: [resource], effect: "allow" };
        await hooks["permission.evaluate"]!(event);
        const direct = spawnSync(process.execPath, [bundle, "hook", "before_tool", "--agent", "opencode"], { cwd: root, input: JSON.stringify({ ...base, resources: [resource], directory: root }), encoding: "utf8" }); // prettier-ignore
        const expected = direct.stdout ? (JSON.parse(direct.stdout) as { decision: string }).decision : "none"; // prettier-ignore
        expect([name, resource, event["effect"]]).toEqual([name, resource, expected === "deny" || expected === "ask" ? expected : "allow"]); // prettier-ignore
      }
    }
    // the CLI gone: the prompt hook swallows the error and the message goes through
    writeJsonFile(root, LAUNCH_FILE, { cli_path: join(root, "..", "gone.mjs") });
    await expect(hooks["session.prompt"]!({ sessionID: "s", prompt: { text: "hi" } })).resolves.toBeUndefined(); // prettier-ignore
  }, 60_000);
  // the independent review (review finding HKS-05, item 2): the turn entry stays in the session's instructions, so the
  // plugin empties it when the next turn has nothing, instead of leaving the old notice there
  it("the OpenCode plugin empties its turn entry when the next turn brings nothing", async () => {
    await cli(["hooks", "install", "--agent", "opencode", "--consent", "turn"]);
    const fake = installedCli();
    const outside = dirname(dirname(fake));
    // a CLI that says something at the first turn start only
    writeFileSync(fake, `import { existsSync, writeFileSync } from "node:fs";\nconst flag = ${JSON.stringify(join(outside, "shown"))};\nif (process.argv.includes("turn_start") && !existsSync(flag)) { writeFileSync(flag, "1"); process.stdout.write(JSON.stringify({ context: "pending: reviews_due" })); }\n`); // prettier-ignore
    writeJsonFile(root, LAUNCH_FILE, { cli_path: fake });
    const plugin = (await import(`${pathToFileURL(join(root, ".opencode", "plugins", "remotra.js")).href}?turn`)) as { default: { setup: (ctx: unknown) => Promise<void> } }; // prettier-ignore
    const hooks: Record<string, (event: Record<string, unknown>) => Promise<void>> = {};
    const puts: { key: string; value: string }[] = [];
    const ctx = {
      location: { directory: root },
      session: { hook: (name: string, fn: never) => (hooks[name] = fn), instructions: { entry: { put: async (v: { key: string; value: string }) => puts.push(v) } } }, // prettier-ignore
      permission: { hook: () => {} },
      tool: { hook: () => {} },
    };
    await plugin.default.setup(ctx);
    await hooks["prompt"]!({ sessionID: "s" });
    await hooks["prompt"]!({ sessionID: "s" });
    await hooks["prompt"]!({ sessionID: "s" });
    rmSync(outside, { recursive: true, force: true });
    expect(puts.map((p) => [p.key, p.value]), "AC-05: the turn notice once, then emptied").toEqual([["remotra-turn", "pending: reviews_due"], ["remotra-turn", ""]]); // prettier-ignore
  }, 60_000);
});

describe("AC-20: the new machine", () => {
  // Git for Windows checks the files out with \r\n: the adapter is the same one, and stays as Git left it
  it.each([
    ["as it was committed", []],
    ["with the line endings of Windows", ["-c", "core.autocrlf=true"]],
  ])(
    "a clone with the adapters, %s, and no local state: the first session start is silent; init shows the plan and, with consent, recreates launch.json and the Git hooks without touching the adapters",
    async (_how, how) => {
      // prettier-ignore
      await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
      git("add", ".claude", "remotra.json");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "adapters");
      const clone = mkdtempSync(join(tmpdir(), "remotra-hooks-clone-"));
      spawnSync("git", ["clone", "-q", ...how, root, clone]);
      const adapter = readFileSync(join(clone, ".claude", "settings.json"), "utf8");
      const command = (JSON.parse(adapter) as { hooks: { SessionStart: { hooks: { command: string }[] }[] } }).hooks.SessionStart[0]!.hooks[0]!.command; // prettier-ignore
      expect(runCommand(command, JSON.stringify({ session_id: "s", cwd: clone, source: "startup" }), clone)).toMatchObject({ status: 0, stdout: "" }); // prettier-ignore
      writeProfiles(clone);
      const planned = await run(["init", "--json"], { cwd: clone, env: env(), nodeVersion: process.versions.node, cliPath: bundle }); // prettier-ignore
      const hooks = (JSON.parse(planned.stdout) as { hooks?: { agents: string[]; groups: string[]; installed: boolean } }).hooks; // prettier-ignore
      expect(hooks).toMatchObject({ agents: ["claude-code"], installed: false });
      expect(hooks!.groups).toEqual(["context", "turn", "sync", "git", "guards"]);
      await run(["init", "--consent", ALL], { cwd: clone, env: env(), nodeVersion: process.versions.node, cliPath: bundle }); // prettier-ignore
      expect(readFileSync(join(clone, ".claude", "settings.json"), "utf8")).toBe(adapter);
      expect(existsSync(join(clone, LAUNCH_FILE))).toBe(true);
      expect(readFileSync(join(clone, ".git", "hooks", "pre-commit"), "utf8")).toContain(
        "remotra-hook",
      );
      expect(JSON.parse((await run(["hooks", "status", "--json"], { cwd: clone, env: env(), nodeVersion: process.versions.node })).stdout).active).toBe(true); // prettier-ignore
      rmSync(clone, { recursive: true, force: true });
    },
    60_000,
  );

  // the independent review (review finding HKS-03, M8): with the git group consented, the marked pre-commit is part of
  // "active"; without it (another core.hooksPath, a clone that got only launch.json) the hooks are inactive
  it("with the git group, a missing or unmarked pre-commit makes the hooks inactive here, and hooks_state inactive", async () => {
    await cli(["hooks", "install", "--agent", "claude-code", "--consent", ALL]);
    const now = Date.now();
    writeJsonFile(root, MARKS_FILE, { delivered_at: new Date(now).toISOString(), dirty_since: null, attention: null, sessions: {}, cli_line: { last_shown_digest: null, last_shown_at: null } }); // prettier-ignore
    expect(hooksActiveHere(root)).toBe(true);
    expect(hooksStateHere(root, now)).toBe("active");
    writeFileSync(join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 0\n");
    expect(hooksActiveHere(root), "AC-20: the git group needs the marked pre-commit").toBe(false);
    expect(hooksStateHere(root, now)).toBe("inactive");
    rmSync(join(root, ".git", "hooks", "pre-commit"));
    expect(hooksActiveHere(root), "AC-20: the git group needs the marked pre-commit").toBe(false);
  });
});

describe("AC-21: the folder without Git", () => {
  it("hooks install without a repository ends without error, with the git group «no repository»; nothing creates .git", async () => {
    // prettier-ignore
    rmSync(join(root, ".git"), { recursive: true, force: true });
    const result = await cli([
      "hooks",
      "install",
      "--agent",
      "claude-code",
      "--consent",
      ALL,
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    const files = (JSON.parse(result.stdout) as { files: { path: string; action: string; reason?: string }[] }).files; // prettier-ignore
    expect(files.filter((f) => f.path.includes("pre-commit"))).toEqual([{ path: ".git/hooks/pre-commit", agent: "git", action: "skipped", reason: "no_repository" }]); // prettier-ignore
    expect(JSON.parse((await cli(["hooks", "status", "--json"])).stdout).git).toBe("no_repository");
    writeProfiles(root);
    const init = await cli(["init"]);
    expect(init.stdout).toContain("not a Git repository");
    expect(existsSync(join(root, ".git"))).toBe(false);
  });
});
