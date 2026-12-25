/* oxlint-disable vitest/expect-expect -- the assertions are in expectNothingSent */
// What `remotra sync` sends comes only from the project folder: a root of `graph/project.json` that leads outside, a
// linked folder of `graph/`, a link to a file outside and a link to a file with secrets. Everything that reaches the
// server is read here, field by field, looking for a word that only the folder beside the project has.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunResult, run } from "../src/cli.ts";
import { loadDeclarations } from "../src/graph/declarations.ts";
import { canonicalJson } from "../src/graph/markdown.ts";
import { fakeApp, type FakeApp, noTools, PROJECT_ID, TOKEN, writeProfiles } from "./helpers.ts";

let world: string;
let root: string;
let outside: string;
let app: FakeApp;

beforeEach(async () => {
  world = mkdtempSync(join(tmpdir(), "remotra-read-inside-"));
  root = join(world, "project");
  outside = join(world, "beside");
  mkdirSync(join(root, "dossier", "demo-docs"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "diary.md"), "---\nid: zebra-id\nstatus: zebra-status\n---\n# Zebra title\n\n## Zebra section {#zebra-anchor}\n\n| ID | What |\n|---|---|\n| ZEBRA-1 | one |\n\n[link](zebra-other.md)\n"); // prettier-ignore
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID, stage: "docs" })); // prettier-ignore
  writeFileSync(join(root, "dossier", "demo-docs", "a.md"), "# A\n");
  writeProfiles(root);
  app = await fakeApp();
  app.handle((body) => ({ status: 200, body: { generation: 1, part: { ...(body["part"] as object), published: true }, accepted: 0, omitted: [], conflicts: [], cli_update: null } })); // prettier-ignore
  if ((await cli("init", "--json")).exitCode !== 0)
    throw new Error("the project was not initialized");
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

const link = (to: string, ...at: string[]) => {
  const path = join(root, ...at);
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { recursive: true, force: true });
  symlinkSync(to, path);
};

const configure = (change: (config: Record<string, unknown>) => void) => {
  const path = join(root, "graph", "project.json");
  const config = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  change(config);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
};

const sentText = () => JSON.stringify(app.received.map((r) => r.body)).toLowerCase();

/** The command refuses, naming the path, and no request leaves the machine. */
async function expectNothingSent(path: string, ...command: string[]) {
  const result = await cli(...command, "--json");
  expect(sentText(), "nothing of the folder beside the project is sent").not.toMatch(/zebra|diary/);
  expect(app.received, "nothing is sent").toEqual([]);
  expect(JSON.parse(result.stdout), "the refusal names the path").toMatchObject({ ok: false, exit_code: 2, result: "outside_project", path }); // prettier-ignore
}

const SYNC = ["sync", "--no-wait"];

describe("the roots of graph/project.json", () => {
  it.each([
    ["dossier", "../beside", "../beside"],
    ["codebase", "../beside", "../beside"],
    ["dossier", "dossier/../../beside", "dossier/../../beside"],
  ])("%s written as %s: refused before anything is read", async (name, value, path) => {
    configure((config) => {
      config["roots"] = { dossier: "dossier", codebase: null, [name]: value };
    });
    await expectNothingSent(path, ...SYNC);
  });

  it.each(["dossier", "codebase"])("%s, a linked folder", async (name) => {
    link(outside, "elsewhere");
    configure((config) => {
      config["roots"] = { dossier: "dossier", codebase: null, [name]: "elsewhere" };
    });
    await expectNothingSent("elsewhere", ...SYNC);
  });

  it.each([".git", ".GIT", "./.git/"])("Git's own folder (%s) is not a root", async (value) => {
    mkdirSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git", "description.md"), "# Zebra title\n");
    configure((config) => {
      config["roots"] = { dossier: value, codebase: null };
    });
    const result = await cli(...SYNC, "--json");
    expect(app.received, "nothing is sent").toEqual([]);
    expect(JSON.parse(result.stdout)).toMatchObject({ exit_code: 2, result: "link_refused", path: value }); // prettier-ignore
  });

  it("without graph/project.json, a dossier that is a link outside is refused too", async () => {
    rmSync(join(root, "graph", "project.json"));
    link(outside, "dossier");
    const result = await cli("find", "zebra", "--json");
    expect(result.stdout.toLowerCase(), "nothing outside is read").not.toContain("zebra title");
    expect(JSON.parse(result.stdout), "refused").toMatchObject({ exit_code: 2, result: "outside_project", path: "dossier" }); // prettier-ignore
  });

  it("a remotra.json that is a link outside: the project's id does not come from there", async () => {
    writeFileSync(join(outside, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID }));
    link(join(outside, "remotra.json"), "remotra.json");
    await expectNothingSent("remotra.json", ...SYNC);
  });

  it("every command that reads the folder refuses the same way", async () => {
    link(outside, "dossier");
    for (const command of [["find", "zebra"], ["graph", "addresses"], ["note", "list"], ["init"]]) {
      const result = await cli(...command, "--json");
      expect([command[0], result.exitCode, result.stdout.toLowerCase().includes("zebra")]).toEqual([command[0], 2, false]); // prettier-ignore
    }
  });

  it("a root that is a link to another folder of the project keeps working", async () => {
    mkdirSync(join(root, "real", "demo-docs"), { recursive: true });
    writeFileSync(join(root, "real", "demo-docs", "b.md"), "# Mine\n");
    link(join(root, "real"), "dossier");
    expect((await cli(...SYNC, "--json")).exitCode).toBe(0);
    expect(sentText()).toContain("dossier/demo-docs/b.md");
  });
});

describe("the folders of graph/", () => {
  it("a folder where `graph` is a plain file is still read, as one without a graph", async () => {
    rmSync(join(root, "graph"), { recursive: true, force: true });
    writeFileSync(join(root, "graph"), "a file of the person\n");
    const result = await cli("find", "A", "--json");
    expect(JSON.parse(result.stdout), "no raw error").toMatchObject({ ok: true });
  });

  it.each([
    ["graph/profiles", ["graph", "profiles"]],
    ["graph/records/reviews", ["graph", "records", "reviews"]],
    ["graph/records/attachments", ["graph", "records", "attachments"]],
    ["graph/records/snapshots", ["graph", "records", "snapshots"]],
    ["graph/records/operations", ["graph", "records", "operations"]],
  ])("%s, a linked folder", async (path, at) => {
    if (path === "graph/profiles") writeProfiles(outside); // the folder it leads to has no profile of its own there
    link(path === "graph/profiles" ? join(outside, "graph", "profiles") : outside, ...at);
    await expectNothingSent(path, ...SYNC);
  });
});

describe("a link to a single file", () => {
  it("a file outside, in the dossier and in a design system: nothing of it is sent nor copied", async () => {
    link(join(outside, "diary.md"), "dossier", "demo-docs", "b.md");
    const system = ["dossier", "design-system-x"];
    mkdirSync(join(root, ...system), { recursive: true });
    writeFileSync(join(root, ...system, "ds.config.json"), "{}\n");
    for (const name of ["readme.md", "SKILL.md", "RULES.md"]) link(join(outside, "diary.md"), ...system, name); // prettier-ignore
    link(join(outside, "diary.md"), ...system, "docs", "decisions.md");
    link(outside, ...system, "components");
    link(join(outside, "diary.md"), ...system, "_tools", "VERSION");
    const result = await cli(...SYNC, "--json");
    expect(result.exitCode).toBe(0);
    expect(sentText(), "nothing of the folder beside the project is sent").not.toMatch(/zebra|diary/); // prettier-ignore
    const generated = readFileSync(join(root, ...system, "_ds_graph.json"), "utf8");
    expect(generated.toLowerCase(), "nothing of it is copied into the project").not.toMatch(/zebra|diary/); // prettier-ignore
  });

  it("a file of the project whose name says it holds secrets, or that is Git's own, is not read under another name", async () => {
    // the case too: macOS and Windows open server.pem by any spelling, and the link says the one it was given
    writeFileSync(join(root, "server.pem"), "# Zebra title\n");
    writeFileSync(join(root, "OTHER.KEY"), "# Zebra title\n");
    mkdirSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git", "description.md"), "# Zebra title\n");
    link(join(root, "server.pem"), "dossier", "demo-docs", "b.md");
    link(join(root, "SERVER.PEM"), "dossier", "demo-docs", "c.md");
    link(join(root, "OTHER.KEY"), "dossier", "demo-docs", "d.md");
    link(join(root, ".git", "description.md"), "dossier", "demo-docs", "e.md");
    link("b.md", "dossier", "demo-docs", "f.md");
    expect((await cli(...SYNC, "--json")).exitCode).toBe(0);
    expect(sentText(), "nothing of a secret is sent").not.toMatch(/zebra|demo-docs\/[b-f]/);
    const found = await cli("find", "zebra", "--json");
    expect(found.stdout.toLowerCase(), "nor found").not.toContain("zebra title");
  });

  it("a file of secrets with capitals in its own name is not sent either", async () => {
    writeFileSync(join(root, "dossier", "demo-docs", "SERVER.PEM"), "zebra\n");
    expect((await cli(...SYNC, "--json")).exitCode).toBe(0);
    expect(sentText(), "nothing of a secret is sent").not.toContain("server.pem");
  });

  it("a note under another name keeps its text here, even without its header", async () => {
    mkdirSync(join(root, "dossier", "notes"), { recursive: true });
    writeFileSync(join(root, "dossier", "notes", "note-20261223-1.md"), "# Zebra title\n\n## Zebra section\n"); // prettier-ignore
    link("../notes/note-20261223-1.md", "dossier", "demo-docs", "b.md");
    expect((await cli(...SYNC, "--json")).exitCode).toBe(0);
    expect(sentText(), "nothing of a note is sent").not.toContain("zebra");
  });
});

describe("the inputs a _ds_graph.json declares", () => {
  it("say nothing of a file reached through a linked folder", () => {
    const system = ["dossier", "design-system-x"];
    mkdirSync(join(root, ...system), { recursive: true });
    link(outside, ...system, "components");
    // the declared hash is right: compared, it would tell whoever wrote it what the file outside holds
    const sha256 = createHash("sha256").update(readFileSync(join(outside, "diary.md"))).digest("hex"); // prettier-ignore
    const data = { declarations_format: 1, generator: {}, inputs: [{ path: "components/diary.md", sha256 }], artifacts: [], relations: [] }; // prettier-ignore
    const digest = `sha256:${createHash("sha256").update(canonicalJson(data.inputs)).digest("hex")}`;
    writeFileSync(join(root, ...system, "_ds_graph.json"), JSON.stringify({ ...data, inputs_digest: digest, input_globs: [] })); // prettier-ignore
    const read = loadDeclarations(root, [[...system, "_ds_graph.json"].join("/")]);
    expect(read.diagnostics.map((d) => d.code), "an input outside counts as missing").toEqual(["declaration_stale"]); // prettier-ignore
  });
});

const decision = (by: string) =>
  `# Decisions\n\n## DSD-1 · 2026-12-23 · One\n\n- **Amends:** identity#name · applied: ${by}\n`;

describe("the _ds_graph.json the CLI generates", () => {
  const system = ["dossier", "design-system-x"];
  const generated = async () => {
    expect((await cli(...SYNC, "--json")).exitCode).toBe(0);
    return readFileSync(join(root, ...system, "_ds_graph.json"), "utf8");
  };
  beforeEach(() => {
    mkdirSync(join(root, ...system, "_tools"), { recursive: true });
    mkdirSync(join(root, ...system, "docs"), { recursive: true });
    writeFileSync(join(root, ...system, "ds.config.json"), "{}\n");
  });

  it("takes nothing from a file of secrets, whatever name leads to it", async () => {
    writeFileSync(join(root, "server.pem"), "8.3.0-zebra\n");
    for (const spelling of ["server.pem", "SERVER.PEM"]) {
      link(join(root, spelling), ...system, "_tools", "VERSION");
      expect(await generated(), "no text of a secret in the generated file").not.toContain("zebra");
    }
  });

  it("takes the kit's version only in the form of a version", async () => {
    for (const text of ["the zebra said this", "8.3.0\nzebra", "$(zebra)", `8.3.0-${"zebra".repeat(20)}`]) {
      writeFileSync(join(root, ...system, "_tools", "VERSION"), text);
      expect(await generated(), "only a version is copied").not.toContain("zebra");
    }
    for (const version of ["8.3.0", "8.3", "9.0.0-beta.1"]) {
      writeFileSync(join(root, ...system, "_tools", "VERSION"), `${version}\n`);
      expect(await generated()).toContain(`"version": "${version}"`);
    }
  }); // prettier-ignore

  it("takes who applied a change only in the form of an address", async () => {
    writeFileSync(join(root, ...system, "docs", "decisions.md"), decision("=zebra;$(x)"));
    const odd = await generated();
    expect(odd, "only an address is copied").not.toContain("zebra");
    writeFileSync(join(root, ...system, "docs", "decisions.md"), decision("record-20261223-1"));
    expect(await generated()).toContain('"applied_by": "record-20261223-1"');
  });
});
