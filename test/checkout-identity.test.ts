// The working copy when it is copied, moved or renamed. In a temp folder with a space and an accent in the path: moving
// and renaming keep the checkout_ref and record the new root, with no line; opening through a symlink is the same root
// and writes nothing; copying gives a new checkout_ref in the copy, with the copy's line, and leaves the original's
// intact; each copy sends the facts with its own checkout_ref, from scratch; a source that cannot be read stops the
// command without writing.
import fs, {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { mayLookAt, resolveIdentity } from "../src/state.ts";
import { type FakeApp, PROJECT_ID, TOKEN, cli, fakeApp, writeProfiles } from "./helpers.ts";

const STATE = join("graph", ".local", "remotra-cli", "state.json");
const COPY_LINE =
  "Esta pasta é uma cópia de outra cópia de trabalho do projeto: ela ganhou uma identidade própria, e os fatos dela recomeçam do zero. A original não mudou.";

interface State {
  checkout_ref: string;
  root?: string;
  facts_ref: { checkout_ref: string; generation: number } | null;
  files: Record<string, string>;
}

let app: FakeApp;
const bases: string[] = [];

/** A working folder with a space and an accent in the path, with the remotra.json and a document. */
function base(): string {
  const dir = mkdtempSync(join(tmpdir(), "remotra cópia "));
  bases.push(dir);
  return dir;
}

function project(parent: string, name = "meu projeto ação"): string {
  const root = join(parent, name);
  mkdirSync(join(root, "dossier"), { recursive: true });
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID }));
  writeFileSync(join(root, "dossier", "ideia.md"), "# Ideia\n");
  writeProfiles(root);
  return root;
}

const stateOf = (root: string): State =>
  JSON.parse(readFileSync(join(root, STATE), "utf8")) as State;

const accepted = (generation: number) => ({
  generation,
  part: { upload_id: "u", index: 0, published: true },
  accepted: 1,
  omitted: [],
  conflicts: [],
  cli_update: null,
});

beforeAll(async () => {
  app = await fakeApp();
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  for (const dir of bases.splice(0)) {
    try {
      chmodSync(dir, 0o755);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
  app.received.length = 0;
  app.handle(null);
});

const env = () => ({ REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN });

/** Every path the disk is asked about while `work` runs, by any function of `node:fs`. */
async function askedDuring(work: () => Promise<unknown>): Promise<string[]> {
  const asked: string[] = [];
  const real: [Record<string, unknown>, string, unknown][] = [];
  for (const [on, names] of [
    [fs, Object.keys(fs)],
    [fs.promises, Object.keys(fs.promises)],
    [fs.realpathSync, ["native"]],
  ] as unknown as [Record<string, unknown>, string[]][])
    for (const name of names) {
      const own = on[name];
      if (typeof own !== "function" || /^[A-Z_]/.test(name)) continue;
      real.push([on, name, own]);
      const watched = (...args: unknown[]) => {
        asked.push(...args.filter((arg) => typeof arg === "string"));
        return Reflect.apply(own, on, args) as unknown;
      };
      on[name] = Object.assign(watched, own);
    }
  syncBuiltinESMExports();
  try {
    await work();
  } finally {
    for (const [on, name, own] of real) on[name] = own;
    syncBuiltinESMExports();
  }
  return asked;
}

describe("a cópia de trabalho copiada, movida ou renomeada", () => {
  it("o remotra init grava a raiz real da pasta junto do checkout_ref", async () => {
    const root = project(base());
    expect((await cli(root, ["init"])).exitCode).toBe(EXIT.ok);
    expect(stateOf(root).root).toBe(realpathSync.native(root));
  });

  it("mover: o mesmo checkout_ref, a raiz nova gravada, sem linha no terminal", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const before = stateOf(root);
    const moved = join(parent, "outro lugar", "meu projeto ação");
    mkdirSync(join(parent, "outro lugar"));
    renameSync(root, moved);
    app.respond(200, accepted(1));
    const result = await cli(moved, ["sync"], env());
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).not.toContain(COPY_LINE);
    const after = stateOf(moved);
    expect(after.checkout_ref).toBe(before.checkout_ref);
    expect(after.root).toBe(realpathSync.native(moved));
    expect(app.received[0]?.body.checkout_ref).toBe(before.checkout_ref);
  });

  it("renomear: o mesmo checkout_ref e a raiz nova", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const before = stateOf(root);
    const renamed = join(parent, "nome-novo");
    renameSync(root, renamed);
    expect((await cli(renamed, ["init"])).exitCode).toBe(EXIT.ok);
    expect(stateOf(renamed).checkout_ref).toBe(before.checkout_ref);
    expect(stateOf(renamed).root).toBe(realpathSync.native(renamed));
  });

  it("abrir pela raiz por um link simbólico: a mesma raiz, sem gravar nada", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const link = join(parent, "atalho");
    symlinkSync(root, link);
    const before = readFileSync(join(root, STATE), "utf8");
    const mtime = statSync(join(root, STATE)).mtimeMs;
    const result = await cli(link, ["init"]);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).not.toContain(COPY_LINE);
    expect(readFileSync(join(root, STATE), "utf8")).toBe(before);
    expect(statSync(join(root, STATE)).mtimeMs).toBe(mtime);
  });

  // one folder with two names is no copy, however the second name came: a link, the short name of Windows (`RUNNER~1`),
  // other capitals, or an accent written in two characters on a Mac
  it.each<[string, (root: string, parent: string) => string]>([
    ["through a link", (root, parent) => (symlinkSync(root, join(parent, "outro nome"), "junction"), join(parent, "outro nome"))], // prettier-ignore
    ["with other capitals", (root) => join(root, "..", basename(root).toUpperCase())],
    ["with its accent in two characters", (root) => join(root, "..", basename(root).normalize("NFD"))], // prettier-ignore
  ])(
    "the recorded root is this same folder %s: the identity stays, and nothing is left behind",
    async (_how, other) => {
      const parent = base();
      const root = realpathSync.native(project(parent, "Área do app"));
      await cli(root, ["init"]);
      const before = stateOf(root);
      const files = readdirSync(join(root, STATE, "..")).toSorted();
      writeFileSync(join(root, STATE), JSON.stringify({ ...before, root: other(root, parent) }));
      const again = await cli(root, ["init"]);
      expect(again.stdout).not.toContain(COPY_LINE);
      expect(stateOf(root)).toMatchObject({ checkout_ref: before.checkout_ref, root });
      expect(readdirSync(join(root, STATE, "..")).toSorted()).toEqual(files);
    },
  );

  it("renamed only in its capitals, or only in how its accent is written: it is no copy", async () => {
    for (const [from, to] of [
      ["meu app", "Meu App"],
      ["Área", "Área".normalize("NFD")],
    ] as const) {
      const parent = realpathSync.native(base());
      const root = project(parent, from);
      await cli(root, ["init"]);
      const { checkout_ref } = stateOf(root);
      renameSync(root, join(parent, to));
      const again = await cli(join(parent, to), ["init"]);
      expect(again.stdout).not.toContain(COPY_LINE);
      expect(stateOf(join(parent, to)).checkout_ref).toBe(checkout_ref);
    }
  });

  it("moved to another disk, that is, copied whole and the original erased: the identity goes with it", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const { checkout_ref } = stateOf(root);
    const there = join(parent, "outro disco");
    cpSync(root, there, { recursive: true });
    rmSync(root, { recursive: true });
    expect((await cli(there, ["init"])).stdout).not.toContain(COPY_LINE);
    expect(stateOf(there)).toMatchObject({ checkout_ref, root: realpathSync.native(there) });
  });

  it.each<[string, () => boolean]>([
    ["does not show the mark", () => false],
    ["fails", () => { throw new Error("a disk that does not answer"); }], // prettier-ignore
  ])(
    "a disk that %s says nothing: another identity, never one for two folders",
    async (_how, sees) => {
      const parent = base();
      const root = realpathSync.native(project(parent));
      await cli(root, ["init"]);
      const before = stateOf(root);
      symlinkSync(root, join(parent, "outro nome"), "junction");
      const state = { ...before, project_id: PROJECT_ID, root: join(parent, "outro nome") };
      const files = readdirSync(join(root, STATE, "..")).toSorted();
      const found = await resolveIdentity(root, state, sees);
      expect(found.kind).toBe("copied");
      expect(stateOf(root).checkout_ref).not.toBe(before.checkout_ref);
      expect(readdirSync(join(root, STATE, "..")).toSorted()).toEqual(files);
    },
  );

  it("the disk is asked only when the recorded name is another one that still opens this identity", async () => {
    const parent = base();
    const root = realpathSync.native(project(parent));
    await cli(root, ["init"]);
    const state = { ...stateOf(root), project_id: PROJECT_ID };
    const asked: string[] = [];
    const sees = (path: string) => asked.push(path) > 0;
    // the same name, a name that is gone, and a name that is of another project
    expect((await resolveIdentity(root, state, sees)).kind).toBe("same");
    expect((await resolveIdentity(root, { ...state, root: join(parent, "gone") }, sees)).kind).toBe("moved"); // prettier-ignore
    const other = realpathSync.native(project(parent, "outro"));
    await cli(other, ["init"]);
    expect((await resolveIdentity(root, { ...state, root: other }, sees)).kind).toBe("moved");
    expect(asked).toEqual([]);
    // and when it is asked, it is by a file of the folder that Git leaves out
    symlinkSync(root, join(parent, "outro nome"), "junction");
    expect((await resolveIdentity(root, { ...state, root: join(parent, "outro nome") }, sees)).kind).toBe("same"); // prettier-ignore
    expect(asked).toHaveLength(1);
    expect(dirname(asked[0]!)).toBe(join(parent, "outro nome", "graph", ".local", "remotra-cli"));
    expect(readFileSync(join(root, "graph/.local/remotra-cli/.gitignore"), "utf8")).toBe("*\n");
  });

  it("the mark a command left behind, when it was cut, goes with the next write of the state; one in use stays", async () => {
    const root = realpathSync.native(project(base()));
    await cli(root, ["init"]);
    const folder = join(root, STATE, "..");
    writeFileSync(join(folder, "same-folder-old"), "");
    writeFileSync(join(folder, "same-folder-now"), "");
    const before = new Date(Date.now() - 120_000);
    utimesSync(join(folder, "same-folder-old"), before, before);
    app.respond(200, accepted(1));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(readdirSync(folder).filter((name) => name.startsWith("same-folder-"))).toEqual(["same-folder-now"]); // prettier-ignore
  });

  it("copiar: a cópia ganha um checkout_ref novo, com a linha; a original fica intacta; cada uma manda o seu", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    app.respond(200, accepted(4));
    await cli(root, ["sync"], env());
    const original = readFileSync(join(root, STATE), "utf8");
    const before = stateOf(root);
    expect(before.facts_ref?.generation).toBe(4);

    const copy = join(parent, "meu projeto ação (cópia)");
    cpSync(root, copy, { recursive: true });
    app.received.length = 0;
    app.respond(200, accepted(1));
    const result = await cli(copy, ["sync"], env());
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout.startsWith(`${COPY_LINE}\n`)).toBe(true);
    const copied = stateOf(copy);
    expect(copied.checkout_ref).not.toBe(before.checkout_ref);
    expect(copied.root).toBe(realpathSync.native(copy));
    // the copy restarts from scratch: null base_generation and all the files, with its own checkout_ref
    expect(app.received[0]?.body).toMatchObject({
      checkout_ref: copied.checkout_ref,
      base_generation: null,
    });
    // the original was not touched
    expect(readFileSync(join(root, STATE), "utf8")).toBe(original);

    // a sync in the original goes on with its own checkout_ref, without the copy's line
    app.received.length = 0;
    app.respond(200, accepted(5));
    const back = await cli(root, ["sync"], env());
    expect(back.stdout).not.toContain(COPY_LINE);
    expect(app.received[0]?.body.checkout_ref).toBe(before.checkout_ref);
    expect(app.received[0]?.body.base_generation).toBe(4);
  });

  it("copiar e rodar o init na cópia: a linha e o checkout_ref novo, também no --json", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const copy = join(parent, "copia");
    cpSync(root, copy, { recursive: true });
    const result = await cli(copy, ["init", "--json"]);
    const body = JSON.parse(result.stdout) as { checkout_copied: boolean; checkout_ref: string };
    expect(body.checkout_copied).toBe(true);
    expect(body.checkout_ref).not.toBe(stateOf(root).checkout_ref);
  });

  it("a original já com outro checkout_ref: é mudança de lugar, e o checkout_ref fica", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const copy = join(parent, "copia");
    cpSync(root, copy, { recursive: true });
    const before = stateOf(copy);
    // the original now has another identity (for example, a copy that went back to its place)
    writeFileSync(join(root, STATE), JSON.stringify({ ...stateOf(root), checkout_ref: "outro" }));
    await cli(copy, ["init"]);
    expect(stateOf(copy).checkout_ref).toBe(before.checkout_ref);
    expect(stateOf(copy).root).toBe(realpathSync.native(copy));
  });

  // An origin path that crosses a file (ENOTDIR) is a missing origin, so a move, never «cannot be read».
  it("a origem cujo caminho passa por um arquivo (ENOTDIR): é mudança de lugar, e o checkout_ref fica", async () => {
    const parent = base();
    const root = project(parent);
    await cli(root, ["init"]);
    const moved = join(parent, "movida");
    renameSync(root, moved);
    // the old root's place is now a file: reading the old state under it fails with ENOTDIR
    writeFileSync(root, "um arquivo no lugar da pasta\n");
    const before = stateOf(moved);
    const result = await cli(moved, ["init"]);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(stateOf(moved).checkout_ref).toBe(before.checkout_ref);
    expect(stateOf(moved).root).toBe(realpathSync.native(moved));
  });

  // Windows has no permission to take from a folder with `chmod`
  it.skipIf(process.platform === "win32")(
    "uma origem que não se lê: o comando para com a linha, sem gravar",
    async () => {
      const parent = base();
      const root = project(parent);
      await cli(root, ["init"]);
      const copy = join(parent, "copia");
      cpSync(root, copy, { recursive: true });
      const stateBefore = readFileSync(join(copy, STATE), "utf8");
      chmodSync(join(root, "graph", ".local", "remotra-cli"), 0o000);
      try {
        const result = await cli(copy, ["sync"], env());
        expect(result.exitCode).toBe(EXIT.notExecuted);
        expect(result.stdout).toContain(
          "Não foi possível ler a pasta de onde esta cópia de trabalho veio.",
        );
        expect(readFileSync(join(copy, STATE), "utf8")).toBe(stateBefore);
        expect(app.received).toHaveLength(0);
      } finally {
        chmodSync(join(root, "graph", ".local", "remotra-cli"), 0o755);
      }
    },
  );

  it("o estado de antes desta versão, sem raiz: a primeira leitura grava a raiz e mantém o checkout_ref", async () => {
    const root = project(base());
    await cli(root, ["init"]);
    const { root: _root, ...legacy } = stateOf(root);
    writeFileSync(join(root, STATE), JSON.stringify(legacy));
    app.respond(200, accepted(1));
    const result = await cli(root, ["sync"], env());
    expect(result.stdout).not.toContain(COPY_LINE);
    expect(stateOf(root).checkout_ref).toBe(legacy.checkout_ref);
    expect(stateOf(root).root).toBe(realpathSync.native(root));
  });

  describe("a recorded root on another machine, or that is no folder", () => {
    // on Windows, asking about any of these sends the person's sign-in to the machine that is named
    const SHARES = [
      "\\\\files.example\\share\\projeto",
      "//files.example/share/projeto",
      "\\/files.example/share/projeto",
      "\\\\?\\UNC\\files.example\\share\\projeto",
      "\\??\\UNC\\files.example\\share\\projeto",
      "\\\\.\\UNC\\files.example\\share\\projeto",
      "\\\\files.example",
      "file://files.example/share/projeto",
      "file:////files.example/share/projeto",
    ];
    it.each(SHARES)("%s is not looked at from a folder of this computer", (recorded) => {
      expect(mayLookAt("C:\\Users\\ana\\projeto", recorded, win32)).toBe(false);
    });

    it.each<[string, string, unknown, boolean]>([
      ["the same drive", "C:\\Users\\ana\\projeto", "C:\\Users\\ANA~1\\antigo", true],
      ["the same drive, written another way", "C:\\projeto", "c:/antigo", true],
      ["a project on a share, from the same share", "\\\\Casa\\Obras\\projeto", "\\\\casa\\obras\\antigo", true], // prettier-ignore
      ["a project on a share, from another share", "\\\\casa\\obras\\projeto", "\\\\casa\\outra\\antigo", false], // prettier-ignore
      ["a project on a share, from another machine", "\\\\casa\\obras\\projeto", "\\\\files.example\\obras\\projeto", false], // prettier-ignore
      ["another drive", "C:\\projeto", "D:\\antigo", true],
      ["another drive, written another way", "C:\\projeto", "d:/antigo", true],
      ["a drive, from a project on a share", "\\\\casa\\obras\\projeto", "C:\\antigo", true],
      ["a share, from a project on a drive", "C:\\projeto", "\\\\casa\\obras\\antigo", false],
      ["a drive and nothing after it", "C:\\projeto", "D:\\", false],
      ["a drive without its root", "C:\\projeto", "D:antigo", false],
      ["a drive in the form of a device", "C:\\projeto", "\\\\?\\D:\\antigo", false],
      ["the same, in the other form", "C:\\projeto", "\\\\.\\D:\\antigo", false],
      ["the same, on this same drive", "\\\\?\\C:\\projeto", "\\\\?\\C:\\antigo", false],
      ["a device", "C:\\projeto", "NUL", false],
      ["a device on a drive", "C:\\projeto", "C:\\CON", false],
      ["a device in a folder, with an ending", "C:\\projeto", "D:\\antigo\\com1.txt\\x", false],
      ["a device on the same share", "\\\\casa\\obras\\projeto", "\\\\casa\\obras\\LPT1", false],
      ["a name that only begins as a device", "C:\\projeto", "D:\\console\\auxiliar", true],
      ["a path of another system", "C:\\projeto", "/Users/ana/projeto", false],
      ["no root at all", "C:\\projeto", "projeto", false],
      ["nothing", "C:\\projeto", "", false],
      ["no text", "C:\\projeto", 7, false],
    ])("%s", (_which, here, recorded, looked) => {
      expect(mayLookAt(here, recorded, win32)).toBe(looked);
    });

    it("the disk is never asked about it: the folder gets an identity of its own", async () => {
      const root = realpathSync.native(project(base()));
      await cli(root, ["init"]);
      const before = stateOf(root);
      // where `//` starts a path of this computer, it is one
      for (const recorded of SHARES.filter(
        (path) => process.platform === "win32" || !path.startsWith("//"),
      )) {
        // prettier-ignore
        writeFileSync(join(root, STATE), JSON.stringify({ ...before, root: recorded }));
        let stdout = "";
        const asked = await askedDuring(async () => {
          ({ stdout } = await cli(root, ["init"]));
        });
        expect(
          asked.filter((path) => path.includes("files.example")),
          `about ${recorded}`,
        ).toEqual([]);
        expect(asked, "the disk was watched").toContain(join(root, STATE));
        expect(stdout).toContain(COPY_LINE);
        expect(stateOf(root).root).toBe(root);
        expect(stateOf(root).checkout_ref).not.toBe(before.checkout_ref);
      }
      // and one on this same disk is asked about, so the watch sees what it has to
      const gone = join(root, "..", "files.example");
      writeFileSync(join(root, STATE), JSON.stringify({ ...before, root: gone }));
      const asked = await askedDuring(() => cli(root, ["init"]));
      expect(asked).toContain(join(gone, STATE));
      expect(stateOf(root).checkout_ref).toBe(before.checkout_ref);
    });

    it("nor by any other record of the local state: the hooks', the CLI's path and the server's", async () => {
      const root = realpathSync.native(project(base()));
      await cli(root, ["init"]);
      const state = join(root, STATE, "..");
      const [share] = SHARES as [string];
      const entry = { created: true, before_sha256: null, before_content: null, after_sha256: "0" };
      const agents = ["claude-code", "codex", "git"].map((agent) => ({ agent, groups: ["git"], files: [{ ...entry, path: `${share}\\pre-commit` }] })); // prettier-ignore
      writeFileSync(join(state, "hooks-install.json"), JSON.stringify({ agents }));
      writeFileSync(join(state, "launch.json"), JSON.stringify({ cli_path: `${share}\\dist\\x.mjs` })); // prettier-ignore
      for (const lock of ["sync.lock", "sync-batch.lock"]) writeFileSync(join(state, lock), share);
      const record = { kind: "shell", project_id: PROJECT_ID, root: share, port: 9, pid: 0, launch_secret: "a".repeat(43) }; // prettier-ignore
      writeFileSync(join(state, "shell.json"), JSON.stringify(record));
      const asked = await askedDuring(async () => {
        await cli(root, ["shell", "stop"], env());
        await cli(root, ["hooks", "status"], env());
        await cli(root, ["sync"], env());
        await cli(root, ["hooks", "remove"], env());
      });
      expect(asked.filter((path) => path.includes("files.example"))).toEqual([]);
      for (const name of ["hooks-install.json", "launch.json", "shell.json"])
        expect(asked, "the record was read").toContain(join(state, name));
    });
  });
});
