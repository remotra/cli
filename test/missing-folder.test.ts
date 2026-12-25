// A folder where the project keeps its files is not there, and the server knows files of it. Nothing is sent, and the
// person is told which folder and where, until it is back or the person says that it was taken out on purpose.
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { type FakeApp, TOKEN, cli, fakeApp, removeProject, tempProject } from "./helpers.ts";

let app: FakeApp;
const roots: string[] = [];
beforeAll(async () => (app = await fakeApp()));
afterAll(() => app.close());
afterEach(() => {
  app.received.length = 0;
  app.handle(null);
  for (const root of roots.splice(0)) removeProject(root);
});
const env = (LANG = "en_US.UTF-8") => ({ REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN, LANG }); // prettier-ignore
const sync = (root: string, ...more: string[]) => cli(root, ["sync", "--no-wait", ...more], env());
const removed = () => app.received.flatMap((r) => r.body.removed as string[]);
const stateOf = (root: string) => readFileSync(join(root, "graph/.local/remotra-cli/state.json"), "utf8"); // prettier-ignore

/** A project with documents and code, already sent. */
async function published(dossier = "dossier"): Promise<string> {
  const root = tempProject({ [`${dossier}/a.md`]: "# A\n", [`${dossier}/sub/b.md`]: "# B\n", "codebase/c.ts": "export {};\n" }); // prettier-ignore
  roots.push(root);
  await cli(root, ["init"]);
  const config = join(root, "graph", "project.json");
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, "utf8")) as object), roots: { dossier, codebase: "codebase" } })); // prettier-ignore
  app.handle((body) => ({ status: 200, body: { generation: ((body.base_generation as number | null) ?? 0) + 1, part: { ...(body.part as object), published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null } })); // prettier-ignore
  expect((await sync(root)).exitCode).toBe(EXIT.ok);
  app.received.length = 0;
  return root;
}

describe("a folder of the project that is not there", () => {
  it("nothing goes, nothing changes here, and the line says the folder, the place and what to do", async () => {
    const root = await published();
    renameSync(join(root, "dossier"), join(root, "dossier-x"));
    const before = stateOf(root);
    const refused = await sync(root);
    expect(refused.exitCode).toBe(EXIT.notExecuted);
    expect(refused.stdout).toBe(`This CLI did not find the folder dossier in ${root}, and Remotra already knew 2 file(s) of it. Nothing was sent. If it was renamed or moved, put it back and run remotra sync again. If it was removed on purpose, run remotra sync --folder-removed dossier: its files leave Remotra.\n`); // prettier-ignore
    expect(app.received).toEqual([]);
    expect(stateOf(root)).toBe(before);
    expect(JSON.parse((await sync(root, "--json")).stdout)).toMatchObject({ ok: false, result: "folder_missing", folder: "dossier", known_files: 2 }); // prettier-ignore
    // back in its place, all goes on, and nothing was lost
    renameSync(join(root, "dossier-x"), join(root, "dossier"));
    expect((await sync(root)).exitCode).toBe(EXIT.ok);
    expect(removed()).toEqual([]);
  });

  it("the line is in the three languages", async () => {
    const root = await published();
    rmSync(join(root, "dossier"), { recursive: true });
    const line = async (lang: string) => (await cli(root, ["sync"], env(lang))).stdout;
    expect(await line("pt_BR.UTF-8")).toContain("Este CLI não achou a pasta dossier em ");
    expect(await line("es_MX.UTF-8")).toContain("Este CLI no encontró la carpeta dossier en ");
  });

  it("the person says that it was removed: its files leave, and nothing else does", async () => {
    const root = await published();
    rmSync(join(root, "dossier"), { recursive: true });
    expect((await sync(root, "--folder-removed", "./dossier/")).exitCode).toBe(EXIT.ok);
    expect(removed().toSorted()).toEqual(["dossier/a.md", "dossier/sub/b.md"]);
    app.received.length = 0;
    // and it is not asked again
    expect((await sync(root)).exitCode).toBe(EXIT.ok);
    expect(removed()).toEqual([]);
  });

  it("each folder is said by its name: one does not stand for the other", async () => {
    const root = await published("documents");
    rmSync(join(root, "documents"), { recursive: true });
    rmSync(join(root, "codebase"), { recursive: true });
    expect((await sync(root, "--folder-removed", "documents")).stdout).toContain("the folder codebase in "); // prettier-ignore
    expect(app.received).toEqual([]);
    expect((await sync(root, "--folder-removed", "documents", "--folder-removed", "codebase")).exitCode).toBe(EXIT.ok); // prettier-ignore
    expect(removed()).toHaveLength(3);
  });

  it("a folder said to be removed that is there stops the command", async () => {
    const root = await published();
    const refused = await sync(root, "--folder-removed", "dossier");
    expect([refused.exitCode, refused.stdout]).toEqual([EXIT.notExecuted, `The folder dossier is in ${root}. Nothing was sent. Run remotra sync without --folder-removed.\n`]); // prettier-ignore
    expect(app.received).toEqual([]);
  });

  it.each([[[]], [["--json"]]])("the option without a name says how it is used: %j", async (after) => {
    const root = await published();
    expect((await sync(root, "--folder-removed", ...after)).exitCode).toBe(EXIT.notExecuted);
    expect(app.received).toEqual([]);
  }); // prettier-ignore

  it.skipIf(process.platform === "win32")("a link that leads nowhere is a folder that is not there", async () => {
    const root = await published();
    rmSync(join(root, "dossier"), { recursive: true });
    symlinkSync(join(root, "..", "disk that is off"), join(root, "dossier"));
    expect((await sync(root)).exitCode).toBe(EXIT.notExecuted);
    expect(app.received).toEqual([]);
  }); // prettier-ignore

  it("one that never had a file, or that is there and empty, stops nobody", async () => {
    const root = tempProject({ "dossier/a.md": "# A\n" });
    roots.push(root);
    await cli(root, ["init"]);
    app.respond(200, { generation: 1, part: { upload_id: "u", index: 0, published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null }); // prettier-ignore
    rmSync(join(root, "dossier"), { recursive: true });
    expect((await sync(root)).exitCode, "never sent").toBe(EXIT.ok);
    mkdirSync(join(root, "dossier"));
    expect((await sync(root)).exitCode).toBe(EXIT.ok);
  });

  it("the sync that the hooks start sends nothing either", async () => {
    const root = await published();
    renameSync(join(root, "dossier"), join(root, "dossier-x"));
    mkdirSync(join(root, "graph/.local/remotra-cli"), { recursive: true });
    writeFileSync(join(root, "graph/.local/remotra-cli/hooks-marks.json"), JSON.stringify({ dirty_since: new Date(0).toISOString() })); // prettier-ignore
    await cli(root, ["hook", "sync-batch"], { ...env(), REMOTRA_HOOK_ROOT: root });
    expect(app.received).toEqual([]);
    const marks = JSON.parse(readFileSync(join(root, "graph/.local/remotra-cli/hooks-marks.json"), "utf8")) as { auto_sync: { result: string } }; // prettier-ignore
    expect(marks.auto_sync.result).toBe("folder_missing");
  });
});
