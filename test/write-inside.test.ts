// Whatever a project folder holds, no command writes, creates or deletes anything outside it: a symbolic link in the
// file itself, in any folder of its path, or one with nothing at the other end. Each case runs the real command and
// compares, byte by byte, a folder beside the project.
/* oxlint-disable vitest/expect-expect -- the assertions are in expectOutsideUntouched and expectRefusal */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunResult, run } from "../src/cli.ts";
import { noteCommand } from "../src/note.ts";
import { fakeApp, type FakeApp, noTools, PROJECT_ID, TOKEN, writeProfiles } from "./helpers.ts";

const STATE = join("graph", ".local", "remotra-cli");
let world: string;
let root: string;
let outside: string;
let app: FakeApp;

beforeEach(async () => {
  world = mkdtempSync(join(tmpdir(), "remotra-inside-"));
  root = join(world, "project");
  outside = join(world, "beside");
  mkdirSync(join(root, "dossier", "demo-docs"), { recursive: true });
  mkdirSync(join(outside, "empty"), { recursive: true });
  writeFileSync(join(outside, "own.txt"), "the person's own file\n");
  writeFileSync(join(outside, "settings.json"), "{}\n");
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID, stage: "docs" })); // prettier-ignore
  writeFileSync(join(root, "dossier", "demo-docs", "a.md"), "# A\n");
  writeProfiles(root);
  app = await fakeApp();
  app.handle((body) => ({ status: 200, body: { generation: 1, part: { ...(body["part"] as object), published: true }, accepted: 0, omitted: [], conflicts: [], cli_update: null } })); // prettier-ignore
});
afterEach(async () => {
  await app.close();
  rmSync(world, { recursive: true, force: true });
});

const cli = (...args: string[]): Promise<RunResult> =>
  run(args, {
    cwd: root,
    env: { PATH: process.env["PATH"] ?? "", LANG: "en_US.UTF-8", REMOTRA_CLI_TOKEN: TOKEN, REMOTRA_API_URL: app.url, XDG_CONFIG_HOME: join(world, "config") },
    nodeVersion: process.versions.node,
    system: noTools,
  }); // prettier-ignore

/** Every name under the folder with its bytes, or what a link says. */
function tree(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const path = join(folder, name);
    out[name] = lstatSync(path).isFile() ? readFileSync(path, "utf8") : "folder";
  }
  return out;
}

const link = (to: string, ...at: string[]) => {
  const path = join(root, ...at);
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { recursive: true, force: true });
  symlinkSync(to, path);
};
const own = () => join(outside, "own.txt");
const settings = () => join(outside, "settings.json");
const nothing = () => join(outside, "not-there");
const emptyFolder = () => join(outside, "empty");

/** Runs git in a folder, with an identity of its own; a failure stops the test. */
const git = (cwd: string, ...args: string[]) => {
  const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8" }); // prettier-ignore
  expect([args[0], done.status, done.stderr]).toEqual([args[0], 0, expect.any(String)]);
};

const junction = (...at: string[]) => {
  rmSync(join(root, ...at), { recursive: true, force: true });
  mkdirSync(dirname(join(root, ...at)), { recursive: true });
  symlinkSync(emptyFolder(), join(root, ...at), "junction");
};

const designSystem = (...at: string[]) => {
  mkdirSync(join(root, ...at), { recursive: true });
  writeFileSync(join(root, ...at, "ds.config.json"), "{}\n");
};

/** Runs the commands and checks that nothing beside the project changed; gives the last result back. */
async function expectOutsideUntouched(...commands: string[][]): Promise<RunResult> {
  const before = tree(outside);
  let last: RunResult = { exitCode: 0, stdout: "" };
  for (const command of commands) last = await cli(...command);
  expect(tree(outside), "nothing outside the project changes").toEqual(before);
  return last;
}

/** The refusal of a link that stays in the project, where the CLI writes a file of its own: it does not say «outside». */
const expectLinkRefusal = (result: RunResult, path: string) => {
  expect(result.exitCode, "the command refuses").toBe(2);
  const said = JSON.parse(result.stdout) as { message: string };
  expect(said, "the refusal says it is a link").toMatchObject({ ok: false, result: "link_refused", path }); // prettier-ignore
  expect(said.message).not.toContain("outside");
};

const expectRefusal = (result: RunResult, path: string) => {
  expect(result.exitCode, "the command refuses").toBe(2);
  expect(JSON.parse(result.stdout), "the refusal names the link").toMatchObject({
    ok: false,
    result: "outside_project",
    path,
  });
};

describe("remotra init writes only inside the project", () => {
  const files: [string, string[]][] = [
    ["the root .gitignore", [".gitignore"]],
    ["graph/project.json", ["graph", "project.json"]],
    ["graph/.gitignore", ["graph", ".gitignore"]],
    ["graph/.gitattributes", ["graph", ".gitattributes"]],
    ["the state's .gitignore", [STATE, ".gitignore"]],
    ["the state", [STATE, "state.json"]],
  ];
  it.each(files)("%s, a link to nothing", async (_name, at) => {
    link(nothing(), ...at);
    expectRefusal(
      await expectOutsideUntouched(["init", "--json"]),
      at.join("/").replaceAll("\\", "/"),
    );
  });

  it.each([files[0]!, files[4]!])("%s, a link to a file", async (_name, at) => {
    link(own(), ...at);
    expectRefusal(
      await expectOutsideUntouched(["init", "--json"]),
      at.join("/").replaceAll("\\", "/"),
    );
  });

  it.each([
    ["graph/records", ["graph", "records"]],
    ["one folder of the records", ["graph", "records", "reviews"]],
    ["graph/.local", ["graph", ".local"]],
    ["the state folder", [STATE]],
  ])("%s, a linked folder", async (_name, at) => {
    link(emptyFolder(), ...at);
    const result = await expectOutsideUntouched(["init", "--json"]);
    expectRefusal(result, at.join("/").replaceAll("\\", "/"));
    // refused before the first byte: the project has nothing half done
    expect(existsSync(join(root, "graph", "project.json"))).toBe(false);
  });
});

describe("remotra sync writes only inside the project", () => {
  it.each([
    ["to a file", own],
    ["to nothing", nothing],
  ])("the design system's _ds_graph.json, a link %s", async (_name, target) => {
    await cli("init");
    designSystem("dossier", "design-system-x");
    link(target(), "dossier", "design-system-x", "_ds_graph.json");
    expectRefusal(
      await expectOutsideUntouched(["sync", "--json", "--no-wait"]),
      "dossier/design-system-x/_ds_graph.json",
    );
    expect(app.received, "nothing is sent").toEqual([]);
  });

  it("the state folder, a link: refused before anything is sent", async () => {
    await cli("init");
    writeFileSync(join(emptyFolder(), "state.json"), readFileSync(join(root, STATE, "state.json")));
    link(emptyFolder(), STATE);
    expectRefusal(
      await expectOutsideUntouched(["sync", "--json", "--no-wait"]),
      STATE.replaceAll("\\", "/"),
    );
    expect(app.received, "nothing is sent").toEqual([]);
  });

  it.each(["state.json", "hooks-marks.json", ".gitignore"])(
    "the state's %s, a link: the file outside stays",
    async (name) => {
      await cli("init");
      const state = readFileSync(join(root, STATE, "state.json"), "utf8");
      writeFileSync(own(), state);
      link(own(), STATE, name);
      await expectOutsideUntouched(["sync", "--json", "--no-wait"]);
    },
  );

  it("a lock left as a link is taken without touching the file outside", async () => {
    await cli("init");
    link(own(), STATE, "sync.lock");
    await expectOutsideUntouched(["sync", "--json", "--no-wait"]);
  });
});

describe("remotra hooks writes and deletes only inside the project", () => {
  const install = ["hooks", "install", "--agent", "claude-code", "--consent", "context,git", "--json"]; // prettier-ignore

  it("an agent's file that leads outside, or its folder, is skipped with the reason", async () => {
    for (const plant of [() => link(settings(), ".claude", "settings.json"), () => link(emptyFolder(), ".claude"), () => link(nothing(), ".claude", "settings.json")]) {
      plant();
      const plan = JSON.parse((await expectOutsideUntouched(["hooks", "plan", "--agent", "claude-code", "--groups", "context", "--json"])).stdout) as { files: object[] };
      expect(plan.files, "the plan says why a file is skipped").toEqual([{ path: ".claude/settings.json", agent: "claude-code", action: "skipped", reason: "outside_project" }]);
      await expectOutsideUntouched(install);
      rmSync(join(root, ".claude"), { recursive: true, force: true });
    } // prettier-ignore
  });

  it("the Git hooks folder and each hook, as links outside, are skipped", async () => {
    spawnSync("git", ["init", "-q"], { cwd: root });
    for (const plant of [() => link(emptyFolder(), ".git", "hooks"), () => { mkdirSync(join(root, ".git", "hooks"), { recursive: true }); link(nothing(), ".git", "hooks", "pre-commit"); }]) {
      plant();
      await expectOutsideUntouched(install);
      rmSync(join(root, ".git", "hooks"), { recursive: true, force: true });
    } // prettier-ignore
  });

  it("a .git that names a repository elsewhere: its hooks stay as they are", async () => {
    const other = join(outside, "repository");
    spawnSync("git", ["init", "-q", other]);
    writeFileSync(join(root, ".git"), `gitdir: ${join(other, ".git")}\n`);
    await expectOutsideUntouched(install);
    writeFileSync(join(other, ".git", "hooks", "pre-commit"), "# remotra-hook\n");
    await expectOutsideUntouched(["hooks", "remove", "--all", "--json"]);
  });

  it("another repository's submodule, reached by a link in the project: its hooks stay as they are", async () => {
    const other = join(outside, "main");
    const library = join(world, "library");
    for (const repository of [other, library]) {
      mkdirSync(repository);
      git(repository, "init", "-q");
      git(repository, "commit", "-q", "--allow-empty", "-m", "first");
    }
    git(other, "submodule", "add", "-q", library, "lib");
    // the submodule names its folder relative to itself (../../../lib): read from the link, that would be this project
    const project = join(world, "lib");
    renameSync(root, project);
    root = project;
    link(join(other, ".git", "modules", "lib"), "a", "link");
    writeFileSync(join(root, ".git"), "gitdir: a/link\n");
    await expectOutsideUntouched(install);
  });

  it("another repository's submodule, with its relative folder answered by a second link", async () => {
    const other = join(outside, "main");
    const library = join(world, "library");
    for (const repository of [other, library]) {
      mkdirSync(repository);
      git(repository, "init", "-q");
      git(repository, "commit", "-q", "--allow-empty", "-m", "first");
    }
    git(other, "submodule", "add", "-q", library, "lib");
    link(join(other, ".git", "modules", "lib"), "a", "b", "c", "link");
    link(root, "a", "lib");
    writeFileSync(join(root, ".git"), "gitdir: a/b/c/link\n");
    await expectOutsideUntouched(install);
  });

  it("a worktree's entry forged inside the project does not open another repository", async () => {
    const other = join(outside, "main");
    mkdirSync(other);
    git(other, "init", "-q");
    // the entry points back here, and names as its common folder a repository that never listed it
    const forged = join(root, "forged", "worktrees", "tree");
    mkdirSync(forged, { recursive: true });
    writeFileSync(join(forged, "gitdir"), `${join(root, ".git")}\n`);
    writeFileSync(join(forged, "commondir"), `${join(other, ".git")}\n`);
    writeFileSync(join(root, ".git"), `gitdir: ${forged}\n`);
    await expectOutsideUntouched(install);
  });

  it("a copied worktree, whose repository names another folder: its hooks stay as they are", async () => {
    const main = join(outside, "main");
    mkdirSync(main);
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    const linked = join(world, "tree");
    git(main, "worktree", "add", "-q", linked);
    writeFileSync(join(root, ".git"), readFileSync(join(linked, ".git"), "utf8"));
    await expectOutsideUntouched(install);
  });

  it("a worktree and a submodule of Git keep getting the hooks of their own repository", async () => {
    const main = join(world, "main");
    const library = join(world, "library");
    for (const repository of [main, library]) {
      mkdirSync(repository);
      git(repository, "init", "-q");
      git(repository, "commit", "-q", "--allow-empty", "-m", "first");
    }
    const kinds: [string, string, string][] = [["worktree", join(world, "tree"), join(main, ".git", "hooks")], ["submodule", join(main, "lib"), join(main, ".git", "modules", "lib", "hooks")]]; // prettier-ignore
    git(main, "worktree", "add", "-q", kinds[0]![1]);
    git(main, "submodule", "add", "-q", library, "lib");
    for (const [kind, folder, hooks] of kinds) {
      rmSync(join(hooks, "pre-commit"), { force: true });
      root = folder;
      writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID }));
      await cli(...install);
      expect([kind, existsSync(join(hooks, "pre-commit"))], "a real repository").toEqual([
        kind,
        true,
      ]);
      await cli("hooks", "remove", "--all", "--json");
      expect([kind, existsSync(join(hooks, "pre-commit"))]).toEqual([kind, false]);
    }
  });

  it("an agent's event with the state folder linked says nothing and writes nothing outside", async () => {
    link(emptyFolder(), STATE);
    const before = tree(outside);
    for (const event of ["session_start", "after_tool", "turn_end"]) {
      const result = await run(["hook", event, "--agent", "claude-code"], {
        cwd: root,
        env: { PATH: process.env["PATH"] ?? "", XDG_CONFIG_HOME: join(world, "config") },
        nodeVersion: process.versions.node,
        stdin: async () => JSON.stringify({ session_id: "s", cwd: root, tool_name: "Write", tool_input: { file_path: join(root, "dossier", "demo-docs", "a.md") } }),
        hook: { scheduleSync: () => {} },
      }); // prettier-ignore
      expect([event, result.exitCode]).toEqual([event, 0]);
    }
    expect(tree(outside), "nothing outside the project changes").toEqual(before);
  });

  it("remove deletes nothing through a linked folder, whatever the install record says", async () => {
    await cli(...install);
    const settingsText = readFileSync(join(root, ".claude", "settings.json"), "utf8");
    writeFileSync(join(emptyFolder(), "settings.json"), settingsText);
    writeFileSync(own(), "# remotra-hook\n");
    link(emptyFolder(), ".claude");
    const record = join(root, STATE, "hooks-install.json");
    writeFileSync(record, JSON.stringify({ agents: [{ agent: "git", groups: ["git"], files: [{ path: own(), created: true, before_sha256: null, after_sha256: "0", before_content: null }, { path: "../beside/own.txt", created: true, before_sha256: null, after_sha256: "0", before_content: null }] }] })); // prettier-ignore
    await expectOutsideUntouched(["hooks", "remove", "--all", "--json"]);
  });

  it("the install record and the marks do not follow a link", async () => {
    link(own(), STATE, "hooks-install.json");
    await expectOutsideUntouched(install);
    link(emptyFolder(), STATE);
    expectRefusal(await expectOutsideUntouched(install), STATE.replaceAll("\\", "/"));
    // refused before the first file: no adapter is left without its record
    rmSync(join(root, ".claude"), { recursive: true, force: true });
    await cli(...install);
    expect(existsSync(join(root, ".claude"))).toBe(false);
  });

  it("remove with the state folder linked: refused before the first file changes", async () => {
    await cli(...install);
    const settingsFile = join(root, ".claude", "settings.json");
    const settingsText = readFileSync(join(root, ".claude", "settings.json"), "utf8");
    link(emptyFolder(), STATE);
    expectRefusal(await expectOutsideUntouched(["hooks", "remove", "--all", "--json"]), STATE.replaceAll("\\", "/")); // prettier-ignore
    expect(existsSync(settingsFile) && readFileSync(settingsFile, "utf8"), "nothing is taken out").toBe(settingsText); // prettier-ignore
  });

  it.each(["hooks-marks.json", "hooks-install.json", "launch.json", "legal-open.json"])(
    "a state file that is a link (%s) stops sync before anything is sent",
    async (name) => {
      await cli("init");
      link(own(), STATE, name);
      const result = await expectOutsideUntouched(["sync", "--json", "--no-wait"]);
      expect(app.received, "nothing is sent").toEqual([]);
      expect(result.exitCode).toBe(2);
    },
  );

  it("remotra legal close deletes nothing through a linked folder", async () => {
    writeFileSync(join(emptyFolder(), "legal-open.json"), "{}\n");
    link(emptyFolder(), STATE);
    expectRefusal(
      await expectOutsideUntouched(["legal", "close", "--json"]),
      STATE.replaceAll("\\", "/"),
    );
  });
});

describe("the records and the notes", () => {
  it("remotra graph addresses --out, through a linked folder of the project", async () => {
    await cli("init");
    link(emptyFolder(), "reports");
    const result = await expectOutsideUntouched(["graph", "addresses", "--out", "reports/a.json", "--json"]); // prettier-ignore
    expect(result.exitCode).not.toBe(0);
  });

  it("remotra note, with the notes folder or the dossier linked outside", async () => {
    const note = ["note", "remember", "--when", "docs", "--title", "Remember", "--json"];
    link(emptyFolder(), "dossier", "notes");
    expect((await expectOutsideUntouched(note)).exitCode).toBe(2);
    link(emptyFolder(), "dossier");
    expect((await expectOutsideUntouched(note)).exitCode).toBe(2);
  });
});

describe("closing a note", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const written = () => {
    const done = noteCommand(["note", "remember", "--when", "docs", "--title", "Remember"], { cwd: root, now }); // prettier-ignore
    return done.data as { id: string; path: string };
  };

  it("deletes nothing of a folder that a link in the place of the claim leads to", () => {
    const { id, path } = written();
    link(outside, `${path}.claim`);
    const before = tree(outside);
    const outcome = noteCommand(["note", "done", id], { cwd: root, now, waitMs: 20 });
    expect(tree(outside), "nothing outside the project changes").toEqual(before);
    expect(outcome.exitCode).toBe(0);
  });

  it("writes nothing through a note that is a link, by its id and by its path", () => {
    const { id, path } = written();
    writeFileSync(own(), readFileSync(join(root, path), "utf8"));
    link(own(), path);
    const before = tree(outside);
    for (const name of [id, path])
      expect(noteCommand(["note", "done", name], { cwd: root, now, waitMs: 20 }).exitCode).not.toBe(0); // prettier-ignore
    expect(tree(outside), "nothing outside the project changes").toEqual(before);
  });
});

describe.runIf(process.platform === "win32")("a Windows junction", () => {
  it("counts as a link: the state folder and an agent's folder", async () => {
    junction("graph", ".local");
    expectRefusal(await expectOutsideUntouched(["init", "--json"]), "graph/.local");
    rmSync(join(root, "graph", ".local"), { recursive: true, force: true });
    junction(".claude");
    await expectOutsideUntouched(["hooks", "install", "--agent", "claude-code", "--consent", "context", "--json"]); // prettier-ignore
  });
});

describe("a link that stays inside the project keeps working", () => {
  it("the project opened through a link, and one in a folder of a larger repository", async () => {
    git(world, "init", "-q");
    const real = root;
    symlinkSync(real, join(world, "alias"));
    root = join(world, "alias");
    for (const command of [["init"], ["sync", "--no-wait"], ["hooks", "install", "--agent", "claude-code", "--consent", "context,git"], ["note", "remember", "--when", "docs", "--title", "Remember"]])
      expect([command[0], (await cli(...command)).exitCode]).toEqual([command[0], 0]);
    expect(existsSync(join(real, ".claude", "settings.json"))).toBe(true);
    expect(existsSync(join(world, ".git", "hooks", "pre-commit"))).toBe(true);
  }); // prettier-ignore

  it("a linked state folder, and an agent's file linked to another file of the project", async () => {
    mkdirSync(join(root, "local-state"), { recursive: true });
    link(join(root, "local-state"), "graph", ".local");
    expect((await cli("init", "--json")).exitCode).toBe(0);
    expect(existsSync(join(root, "local-state", "remotra-cli", "state.json"))).toBe(true);
    mkdirSync(join(root, "shared"), { recursive: true });
    writeFileSync(join(root, "shared", "settings.json"), '{\n  "own": true\n}\n');
    link("../shared/settings.json", ".claude", "settings.json");
    await cli("hooks", "install", "--agent", "claude-code", "--consent", "context", "--json");
    expect(lstatSync(join(root, ".claude", "settings.json")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(root, "shared", "settings.json"), "utf8")).toContain("remotra-hook");
    await cli("hooks", "remove", "--agent", "claude-code", "--json");
    expect(readFileSync(join(root, "shared", "settings.json"), "utf8")).toBe('{\n  "own": true\n}\n'); // prettier-ignore
  });

  it.skipIf(process.platform === "win32")(
    "a file of the person keeps the permissions it had",
    async () => {
      await cli("init");
      mkdirSync(join(root, ".claude"));
      writeFileSync(join(root, ".claude", "settings.json"), "{}\n");
      chmodSync(join(root, ".claude", "settings.json"), 0o600);
      await cli("hooks", "install", "--agent", "claude-code", "--consent", "context", "--json");
      expect(readFileSync(join(root, ".claude", "settings.json"), "utf8")).toContain(
        "remotra-hook",
      );
      const mode = statSync(join(root, ".claude", "settings.json")).mode & 0o777;
      expect(mode, "the permissions stay").toBe(0o600);
      // a file the CLI generates keeps them too, and one the person made read-only is not replaced behind their back
      const project = join(root, "graph", "project.json");
      chmodSync(project, 0o600);
      writeFileSync(project, readFileSync(project, "utf8").replace('"methodology_path": null', '"methodology_path": "x"')); // prettier-ignore
      await cli("init");
      expect(statSync(project).mode & 0o777, "the permissions stay").toBe(0o600);
      expect(readFileSync(project, "utf8")).toContain('"methodology_path": null');
      rmSync(join(root, ".claude"), { recursive: true });
      mkdirSync(join(root, ".claude"));
      writeFileSync(join(root, ".claude", "settings.json"), "{}\n", { mode: 0o444 });
      await expect(cli("hooks", "install", "--agent", "claude-code", "--consent", "context")).rejects.toThrow("EACCES"); // prettier-ignore
      expect(readFileSync(join(root, ".claude", "settings.json"), "utf8")).toBe("{}\n");
    },
  );

  it("Git's own folder is not reached under another case either", async () => {
    // on a disk that tells the case apart, this is another folder, with a name that means Git's on the others
    mkdirSync(join(root, ".GIT", "hooks"), { recursive: true });
    writeFileSync(join(root, ".GIT", "hooks", "settings.json"), "{}\n");
    link(join(root, ".GIT", "hooks"), ".claude");
    await cli("hooks", "install", "--agent", "claude-code", "--consent", "context", "--json");
    const kept = readFileSync(join(root, ".GIT", "hooks", "settings.json"), "utf8");
    expect(kept, "Git's own folder stays").toBe("{}\n");
  });

  it("a generated file never goes through a link, not even inside, nor into Git's own folder", async () => {
    await cli("init");
    designSystem("dossier", "design-system-x");
    writeFileSync(join(root, "script.sh"), "echo mine\n");
    link(join(root, "script.sh"), "dossier", "design-system-x", "_ds_graph.json");
    expectLinkRefusal(
      await cli("sync", "--json", "--no-wait"),
      "dossier/design-system-x/_ds_graph.json",
    );
    expect(readFileSync(join(root, "script.sh"), "utf8")).toBe("echo mine\n");
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(join(root, ".git", "hooks", "settings.json"), "{}\n");
    link(join(root, ".git", "hooks"), ".claude");
    await cli("hooks", "install", "--agent", "claude-code", "--consent", "context", "--json");
    expect(
      readFileSync(join(root, ".git", "hooks", "settings.json"), "utf8"),
      "Git's own folder stays",
    ).toBe("{}\n");
  });
});
