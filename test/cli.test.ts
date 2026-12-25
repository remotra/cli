// `remotra CLI`, `remotra init` and `remotra sync`, against a fake `app`. The terminal lines and the exit codes are the
// CLI's specified ones.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { currentStage } from "../src/stage.ts";
import { EXIT } from "../src/cli.ts";
import { CLI_VERSION } from "../src/version.ts";
import { INSTALL_FILE, LAUNCH_FILE, MARKS_FILE, readMarks, writeJsonFile } from "../src/hooks/state.ts"; // prettier-ignore
import {
  type FakeApp,
  PROJECT_ID,
  TOKEN,
  closedOrNot,
  sayUnproved,
  cli,
  fakeApp,
  removeProject,
  tempProject,
  installedCli,
} from "./helpers.ts";

/** The CLI's local state, outside Git; the project root gets no new folder. */
const STATE = join("graph", ".local", "remotra-cli");

const SECRET_CONTENT = "CONTEUDO-SECRETO-DO-ARQUIVO-9e1";
let app: FakeApp;
const roots: string[] = [];
const project = (files?: Record<string, string>, manifest?: boolean) => {
  const root = tempProject(files, manifest);
  roots.push(root);
  return root;
};

beforeAll(async () => {
  app = await fakeApp();
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
  app.received.length = 0;
});

const outlinesOf = (index: number) =>
  (app.received[index]?.body.outlines ?? []) as { path: string; digest: string }[];

const accepted = (generation: number, count: number) => ({
  generation,
  part: { upload_id: "u", index: 0, published: true },
  accepted: count,
  omitted: [],
  conflicts: [],
  cli_update: null,
});

describe("o Node mínimo", () => {
  it("com um Node abaixo do 22, qualquer comando imprime a linha do Front-end e sai sem fazer mais nada", async () => {
    const root = project();
    for (const args of [["init"], ["sync"], ["qualquer"]]) {
      const result = await cli(root, args, {}, "20.11.0");
      expect(result.exitCode).toBe(EXIT.notExecuted);
      expect(result.stdout).toBe(
        "Este Remotra CLI precisa do Node 22 ou mais novo, e esta máquina tem o 20.11.0. Peça ao agente para atualizar o Node.\n",
      );
    }
    expect(existsSync(join(root, "graph", "project.json"))).toBe(false);
  });

  it("o Node 22 passa", async () => {
    expect((await cli(project(), ["init"], {}, "22.0.0")).exitCode).toBe(EXIT.ok);
  });
});

describe("remotra init", () => {
  it("fora de uma pasta de projeto: a linha do Front-end e o código 2", async () => {
    const result = await cli(project({}, false), ["init"]);
    expect(result).toMatchObject({
      exitCode: EXIT.notExecuted,
      stdout: "Esta pasta não tem remotra.json. Peça ao agente para iniciar o projeto.\n",
    });
  });

  it("cria o estado local com o checkout_ref em graph/.local/remotra-cli, fora do Git; rodar de novo não muda nada", async () => {
    const root = project();
    const first = await cli(root, ["init"]);
    expect(first.exitCode).toBe(EXIT.ok);
    const state = readFileSync(join(root, STATE, "state.json"), "utf8");
    expect(JSON.parse(state)).toMatchObject({
      project_id: PROJECT_ID,
      checkout_ref: expect.stringMatching(/^[0-9a-f-]{36}$/),
      facts_ref: null,
    });
    expect(readFileSync(join(root, STATE, ".gitignore"), "utf8")).toBe("*\n");
    expect(existsSync(join(root, ".remotra"))).toBe(false);
    const second = await cli(root, ["init"]);
    expect(second.exitCode).toBe(EXIT.ok);
    expect(readFileSync(join(root, STATE, "state.json"), "utf8")).toBe(state);
  });

  it("--json dá a saída para máquina", async () => {
    const result = await cli(project(), ["init", "--json"]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      result: "initialized",
      exit_code: 0,
      checkout_ref: expect.any(String),
    });
  });
});

describe("remotra sync", () => {
  it("sem token: a linha do Front-end, o código 2 e nenhum envio", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    const result = await cli(root, ["sync"], { REMOTRA_API_URL: app.url });
    expect(result).toMatchObject({
      exitCode: EXIT.notExecuted,
      stdout: "Este CLI ainda não foi autorizado. Rode remotra login.\n",
    });
    expect(app.received).toHaveLength(0);
  });

  it("manda o FactsBatch com o caminho e o digest de cada arquivo, imprime o resultado e guarda a facts_ref", async () => {
    const root = project({ "dossier/idea.md": "# Ideia\n", "b.txt": SECRET_CONTENT });
    await cli(root, ["init"]);
    app.respond(200, accepted(1, 3));
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    const result = await cli(root, ["sync"], env);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).toBe("Fatos enviados: geração 1, 3 arquivos.\n");
    const [request] = app.received;
    expect(request?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.body).toMatchObject({
      contract_version: "cli/1",
      cli_version: CLI_VERSION,
      facts_version: 1,
      project_id: PROJECT_ID,
      base_generation: null,
      part: { index: 0, last: true },
      removed: [],
    });
    // with dossier/, the facts are those of the source of truth (the mode of the folder without graph/, as in the graph
    // engine): the full outline of the Markdown, without the text
    const outlines = request?.body.outlines as Record<string, unknown>[];
    expect(outlines.map((o) => o.path)).toEqual(["dossier/idea.md"]);
    expect(outlines[0]).toMatchObject({ document_id: null, units: [], codes: [], words_total: 2 });
    expect(outlines[0]?.digest).toMatch(/^cd1:[0-9a-f]{64}$/);
    expect(JSON.stringify(request?.body)).not.toContain(SECRET_CONTENT);
    expect(JSON.stringify(request?.body)).not.toContain("# Ideia");
    const state = JSON.parse(readFileSync(join(root, STATE, "state.json"), "utf8")) as {
      facts_ref: unknown;
      checkout_ref: string;
    };
    expect(state.facts_ref).toEqual({ checkout_ref: state.checkout_ref, generation: 1 });
    expect(result.stdout).not.toContain(TOKEN);
    expect(result.stdout).not.toContain(SECRET_CONTENT);
  });

  it("SPEC-DESIGN-STAGE (T-07, AC-12): one sync is enough for the current stage of the server to be used here", async () => {
    const root = project({ "dossier/idea.md": "# Ideia\n" });
    await cli(root, ["init"]);
    const manifest = JSON.parse(readFileSync(join(root, "remotra.json"), "utf8")) as object;
    writeFileSync(join(root, "remotra.json"), JSON.stringify({ ...manifest, stage: "docs" }));
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    const stage = () => (JSON.parse(readFileSync(join(root, STATE, "state.json"), "utf8")) as { stage?: string }).stage; // prettier-ignore
    app.respond(200, { ...accepted(1, 1), stage: "design" });
    await cli(root, ["sync"], env);
    expect([stage(), currentStage(root)]).toEqual(["design", "design"]);
    // an earlier server says nothing: what this copy already knew stays
    app.respond(200, accepted(2, 1));
    writeFileSync(join(root, "dossier/idea.md"), "# Outra ideia\n");
    expect((await cli(root, ["sync"], env)).exitCode).toBe(EXIT.ok);
    expect([stage(), currentStage(root)]).toEqual(["design", "design"]);
  });

  it("SPEC-AGENT-HOOKS (T-07): the batch says hooks_state, active only with the hooks here and delivered within a day", async () => {
    const root = project({ "dossier/idea.md": "# Ideia\n" });
    await cli(root, ["init"]);
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    app.respond(200, accepted(1, 1));
    await cli(root, ["sync"], env);
    expect(app.received[0]?.body.hooks_state).toBe("inactive");
    // the hooks installed on this machine (the launcher, the install record) and a lifecycle hook delivered just now
    const launcher = installedCli();
    writeJsonFile(root, LAUNCH_FILE, { cli_path: launcher });
    writeJsonFile(root, INSTALL_FILE, { agents: [{ agent: "claude-code", groups: ["context"], files: [] }] }); // prettier-ignore
    writeJsonFile(root, MARKS_FILE, { ...readMarks(root), delivered_at: new Date().toISOString() });
    writeFileSync(join(root, "dossier", "idea.md"), "# Ideia 2\n");
    app.respond(200, accepted(2, 1));
    await cli(root, ["sync"], env);
    expect(app.received[1]?.body.hooks_state).toBe("active");
    // the mark older than a day: inactive again
    writeJsonFile(root, MARKS_FILE, { ...readMarks(root), delivered_at: new Date(Date.now() - 25 * 3600_000).toISOString() }); // prettier-ignore
    writeFileSync(join(root, "dossier", "idea.md"), "# Ideia 3\n");
    app.respond(200, accepted(3, 1));
    await cli(root, ["sync"], env);
    expect(app.received[2]?.body.hooks_state).toBe("inactive");
    rmSync(dirname(dirname(launcher)), { recursive: true, force: true });
  });

  it("o digest é cd1 com o sha-256 do arquivo; o próximo envio manda só o que mudou e o que saiu", async () => {
    const root = project({ "dossier/a.md": "um", "dossier/b.md": "dois", "dossier/c.md": "três" });
    await cli(root, ["init"]);
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    app.respond(200, accepted(1, 4));
    await cli(root, ["sync"], env);
    expect(outlinesOf(0).map((o) => o.path)).toEqual([
      "dossier/a.md",
      "dossier/b.md",
      "dossier/c.md",
    ]);
    expect(outlinesOf(0)[0]?.digest).toMatch(/^cd1:[0-9a-f]{64}$/);
    writeFileSync(join(root, "dossier/a.md"), "um, mudado");
    rmSync(join(root, "dossier/c.md"));
    app.respond(200, accepted(2, 1));
    const second = await cli(root, ["sync", "--json"], env);
    expect(app.received[1]?.body).toMatchObject({ base_generation: 1, removed: ["dossier/c.md"] });
    expect(outlinesOf(1).map((o) => o.path)).toEqual(["dossier/a.md"]);
    expect(outlinesOf(1)[0]?.digest).not.toBe(outlinesOf(0)[0]?.digest);
    expect(JSON.parse(second.stdout)).toMatchObject({
      ok: true,
      result: "synced",
      exit_code: 0,
      facts_ref: { generation: 2 },
      accepted: 1,
    });
  });

  // the agent opened the local state by hand to get the reference the hooks' sync had received
  it("sync --last gives the reference of the last upload, with no request, only while the folder is the same", async () => {
    const root = project({ "dossier/a.md": "one" });
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    const last = async (token = true) => JSON.parse((await cli(root, ["sync", "--last", "--json"], token ? env : {})).stdout); // prettier-ignore
    expect(await last()).toMatchObject({ ok: false, result: "not_initialized" });
    await cli(root, ["init"]);
    expect(await last()).toMatchObject({ ok: false, result: "changed", exit_code: 1 });
    app.respond(200, accepted(4, 1));
    await cli(root, ["sync"], env);
    expect(app.received).toHaveLength(1);
    // without a login too: nothing leaves the machine
    const ref = JSON.parse((await cli(root, ["sync", "--json", "--last"], {})).stdout);
    expect(ref).toMatchObject({ ok: true, result: "last", facts_ref: { generation: 4 } });
    expect(await last()).toEqual(ref);
    writeFileSync(join(root, "dossier/a.md"), "two");
    const changed = await last();
    expect(changed).toMatchObject({ ok: false, result: "changed" });
    expect(changed.facts_ref, "no reference of a folder that changed").toBeUndefined();
    writeFileSync(join(root, "dossier/a.md"), "one");
    expect(await last()).toEqual(ref);
    // a new relation, review or warning changes no document digest that was sent: the lists are compared too
    const file = join(root, "graph/.local/remotra-cli/state.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...state, lists: "0".repeat(64) }));
    expect(await last(), "the lists are compared").toMatchObject({ ok: false, result: "changed" });
    const { lists: _, ...earlier } = state;
    writeFileSync(file, JSON.stringify(earlier));
    expect(await last(), "a state from an earlier CLI").toMatchObject({ ok: false, result: "changed" }); // prettier-ignore
    expect(app.received).toHaveLength(1);
  });

  it("não manda o estado local, o Git, os node_modules nem o graph/.local", async () => {
    const root = project({
      "dossier/a.md": "a",
      "dossier/.git/HEAD": "ref",
      "dossier/node_modules/x/index.js": "x",
      "graph/.local/index.sqlite": "x",
    });
    await cli(root, ["init"]);
    app.respond(200, accepted(1, 3));
    await cli(root, ["sync"], { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN });
    // graph/ holds the graph records, which the graph engine does not index as a file either
    expect(outlinesOf(0).map((o) => o.path)).toEqual(["dossier/a.md"]);
  });

  it("o CLI abaixo da versão mínima: a linha do Front-end com a mínima e o código 1", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    app.respond(426, { code: "cli_version_unsupported", minimum_version: "1.4.0" });
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result).toMatchObject({
      exitCode: EXIT.contract,
      stdout:
        "Este CLI está desatualizado: a versão mínima é 1.4.0. Peça ao agente para atualizar o Remotra CLI e rodar remotra sync de novo.\n",
    });
  });

  // A refusal carries the version to install and the integrity digest; the CLI shows the new version line and, with
  // --json, the update, so the agent can update with the same verification.
  it("a recusa abaixo da mínima com o update: a linha da versão nova e o update no --json", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    const update = { version: "0.3.1", integrity: `sha512-${"U".repeat(86)}==` };
    app.respond(426, { code: "cli_version_unsupported", minimum_version: "0.3.1", update });
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    const line = await cli(root, ["sync"], env);
    expect(line).toEqual({
      exitCode: EXIT.contract,
      stdout:
        "Este CLI está desatualizado: a versão mínima é 0.3.1. Peça ao agente para atualizar o Remotra CLI e rodar remotra sync de novo.\n" +
        "Há uma versão nova do Remotra CLI, a 0.3.1. Peça ao agente para atualizá-lo.\n",
    });
    const json = JSON.parse((await cli(root, ["sync", "--json"], env)).stdout) as Record<string, unknown>; // prettier-ignore
    expect(json).toMatchObject({ result: "refused", minimum_version: "0.3.1", update });
    // an update outside the expected form is not passed on
    app.respond(426, { code: "cli_version_unsupported", minimum_version: "0.3.1", update: { version: "latest", integrity: "x" } }); // prettier-ignore
    const loose = JSON.parse((await cli(root, ["sync", "--json"], env)).stdout) as Record<string, unknown>; // prettier-ignore
    expect(loose.update).toBeNull();
  });

  // A project not `active`: the terminal line pointing to the console, and exit code 2.
  it("o projeto pausado, arquivado ou marcado para exclusão: a linha do estado, nos três idiomas, e o código 2", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    const base = { message: "m", console_url: "https://app.remotra.dev/" };
    const cases = [
      [
        { code: "project_paused", project_state: "paused", next_step: "activate_in_console" },
        "pt_BR.UTF-8",
        "Este projeto está pausado e não recebe o método. Os fatos não foram enviados. Para continuar, ative o projeto no console: https://app.remotra.dev/.",
      ],
      [
        { code: "project_paused", project_state: "archived", next_step: "restore_in_console" },
        "en_US.UTF-8",
        "This project is archived. The facts were not sent. To continue, restore the project in the console: https://app.remotra.dev/.",
      ],
      [
        {
          code: "project_deletion_pending",
          purge_after: "2027-01-12T00:00:00.000Z",
          next_step: "restore_in_console",
        },
        "es_MX.UTF-8",
        "Este proyecto está programado para eliminarse el 12/01/2027. Los hechos no se enviaron. Para conservarlo, restaura el proyecto en la consola antes de esa fecha: https://app.remotra.dev/.",
      ],
      [
        {
          code: "project_deletion_pending",
          purge_after: "2027-01-12T00:00:00.000Z",
          next_step: "restore_in_console",
        },
        "en_US.UTF-8",
        "This project is scheduled for deletion on Jan 12, 2027. The facts were not sent. To keep it, restore the project in the console before that date: https://app.remotra.dev/.",
      ],
    ] as const;
    for (const [reply, lang, line] of cases) {
      app.respond(409, { ...base, ...reply });
      expect(await cli(root, ["sync"], { ...env, LANG: lang })).toMatchObject({
        exitCode: EXIT.notExecuted,
        stdout: `${line}\n`,
      });
    }
    app.respond(409, {
      ...base,
      code: "project_paused",
      project_state: "paused",
      next_step: "activate_in_console",
    });
    const json = await cli(root, ["sync", "--json"], { ...env, LANG: "pt_BR.UTF-8" });
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      exit_code: EXIT.notExecuted,
      server_code: "project_paused",
      project_state: "paused",
      console_url: "https://app.remotra.dev/",
    });
  });

  it("uma recusa de estado com um link que não é http(s): a linha genérica, sem o endereço", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    app.respond(409, { code: "project_paused", project_state: "paused", message: "m", next_step: "activate_in_console", console_url: "javascript:alert(1)" }); // prettier-ignore
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result.exitCode).toBe(EXIT.contract);
    expect(result.stdout).not.toContain("javascript");
  });

  it("o token recusado pelo app: a linha de não autorizado e o código 2", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    app.respond(401, { code: "unauthorized" });
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result).toMatchObject({
      exitCode: EXIT.notExecuted,
      stdout: "Este CLI ainda não foi autorizado. Rode remotra login.\n",
    });
  });

  it("outra recusa do app: o código dela, o código 1, e a facts_ref anterior fica", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    app.respond(404, { code: "project_not_found" });
    const result = await cli(root, ["sync", "--json"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result.exitCode).toBe(EXIT.contract);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      server_code: "project_not_found",
    });
    expect(JSON.parse(readFileSync(join(root, STATE, "state.json"), "utf8"))).toMatchObject({
      facts_ref: null,
    });
  });

  it("sem rede: a linha do Front-end e o código 2", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: "http://127.0.0.1:1",
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result).toMatchObject({
      exitCode: EXIT.notExecuted,
      stdout: "Sem conexão. Os fatos ficaram guardados e vão no próximo remotra sync.\n",
    });
  });

  it("sem remotra init antes: não manda nada e diz o que fazer", async () => {
    const result = await cli(project({ "a.md": "a" }), ["sync"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result.exitCode).toBe(EXIT.notExecuted);
    expect(app.received).toHaveLength(0);
  });

  // What cannot be read in the folder goes as the `read_failed` warning, with the relative path, and the rest of the
  // facts goes on; the content of what was not read never goes, nor does the machine's absolute path, and the receipt is
  // code 1 (contract not satisfied), never full success.
  // Windows has no permission to take from a file or a folder with `chmod`
  describe.skipIf(process.platform === "win32")("um arquivo ou uma pasta que não se lê", () => {
    const locked: string[] = [];
    afterEach(() => {
      for (const path of locked.splice(0)) chmodSync(path, 0o755);
    });

    for (const [what, lock] of [
      ["uma pasta", "dossier/trancada"],
      ["um arquivo", "dossier/trancada/f.md"],
    ] as const) {
      it(`${what} sem permissão de leitura: o aviso read_failed, o código 1 e o resto enviado`, async () => {
        const root = project({ "dossier/a.md": "a", "dossier/trancada/f.md": SECRET_CONTENT });
        await cli(root, ["init"]);
        chmodSync(join(root, lock), 0o000);
        locked.push(join(root, lock));
        app.respond(200, { generation: 1, part: { upload_id: "u", index: 0, published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null }); // prettier-ignore
        const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
        const result = await cli(root, ["sync", "--json"], env);
        expect(result.exitCode).toBe(EXIT.contract);
        const body = JSON.parse(result.stdout) as Record<string, unknown>;
        expect(body).toMatchObject({ ok: false, result: "read_failed", exit_code: 1 });
        expect(body["read_failed"]).toEqual([lock]);
        expect(result.stdout).not.toContain(root);
        expect(result.stdout).not.toContain(SECRET_CONTENT);
        const sent = JSON.stringify(app.received.map((r) => r.body));
        expect(sent).not.toContain(SECRET_CONTENT);
        expect(sent).not.toContain(root);
        const batch = app.received[0]!.body;
        expect(batch["warnings"]).toContainEqual({ code: "read_failed", path: lock });
        expect((batch["outlines"] as { path: string }[]).map((o) => o.path)).toEqual([
          "dossier/a.md",
        ]);
        const line = await cli(root, ["sync"], env);
        expect(line.exitCode).toBe(EXIT.contract);
        expect(line.stdout).toContain(lock);
        expect(line.stdout).not.toContain(root);
      });
    }

    it("o que não se leu não conta como removido no envio seguinte", async () => {
      const root = project({ "dossier/a.md": "a", "dossier/trancada/f.md": SECRET_CONTENT });
      await cli(root, ["init"]);
      app.handle((_body, n) => ({ status: 200, body: { generation: n + 1, part: { upload_id: "u", index: 0, published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null } })); // prettier-ignore
      const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
      expect((await cli(root, ["sync"], env)).exitCode).toBe(EXIT.ok);
      chmodSync(join(root, "dossier/trancada"), 0o000);
      locked.push(join(root, "dossier/trancada"));
      const { closed, told } = closedOrNot(join(root, "dossier/trancada"));
      expect(closed, `${told}`).toBe(true);
      expect((await cli(root, ["sync"], env)).exitCode, `${told}`).toBe(EXIT.contract);
      expect(app.received[1]!.body["removed"] ?? []).toEqual([]);
    });
  });

  // the same on Windows, where `chmod` closes nothing: the system's own command does. It has to be started from the system's
  // own shell: the one of Git gives an administrator a privilege that opens every folder, and the variable says which it is
  it.runIf(process.platform === "win32" && process.env["REMOTRA_TEST_CLOSED_FOLDER"] === "1")("on Windows, a folder that is closed is said as not read, and nothing of it counts as removed", async (test) => {
    const root = project({ "dossier/a.md": "a", "dossier/trancada/f.md": SECRET_CONTENT });
    const closed = join(root, "dossier", "trancada");
    const icacls = (...args: string[]) => execFileSync("icacls", [closed, ...args], { stdio: "pipe" });
    await cli(root, ["init"]);
    app.handle((_body, n) => ({ status: 200, body: { generation: n + 1, part: { upload_id: "u", index: 0, published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null } })); // prettier-ignore
    const env = { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN };
    expect((await cli(root, ["sync"], env)).exitCode).toBe(EXIT.ok);
    // everyone, by its number: the name changes with the language of the system
    icacls("/deny", "*S-1-1-0:(OI)(CI)(R)");
    try {
      // one red has to be enough to know whose fault it is: every message says whether the folder was closed, and what came out
      const { closed: isClosed, open, told } = closedOrNot(closed);
      // a machine that keeps it open proves nothing of the CLI, for or against: said where the run is read, never in silence
      if (open) {
        sayUnproved(`a folder closed by Windows is said as not read. ${told}`);
        test.skip(told);
      }
      expect(isClosed, `${told}`).toBe(true);
      const { stdout } = await cli(root, ["sync", "--json"], env);
      const batch = app.received[1]?.body;
      const why = `${told}; the CLI said ${stdout.trim()}; it sent ${JSON.stringify({ removed: batch?.["removed"], warnings: batch?.["warnings"] })}`; // prettier-ignore
      expect.soft(stdout, why).toContain('"result":"read_failed"');
      expect.soft(stdout, why).toContain('"read_failed":["dossier/trancada"]');
      expect.soft(batch, why).toBeDefined();
      expect.soft(batch?.["removed"] ?? [], why).toEqual([]);
    } finally {
      icacls("/remove:d", "*S-1-1-0");
    }
  }); // prettier-ignore

  it("um arquivo acima de 2 GiB não impede o sync: o digest sai sem ler o arquivo inteiro na memória", async () => {
    const root = project({ "a.md": "a" });
    await cli(root, ["init"]);
    mkdirSync(join(root, "grande"));
    const fd = openSync(join(root, "grande", "esparso.bin"), "w");
    ftruncateSync(fd, 2 ** 31 + 1);
    closeSync(fd);
    app.respond(200, { generation: 1, accepted: 3, conflicts: [], cli_update: null });
    const result = await cli(root, ["sync", "--json"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result.exitCode).toBe(EXIT.ok);
    const outlines = app.received[0]?.body.outlines as { path: string }[];
    // above the reader's limit (512 MB, as in the graph engine), the file stays out of the inventory, unread
    expect(outlines.map((outline) => outline.path)).not.toContain("grande/esparso.bin");
  }, 60_000);

  it("acima de 500 arquivos, manda em lotes do mesmo upload_id e só o último publica", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 501 }, (_, i) => [`dossier/f/${i}.md`, `${i}`]),
    );
    const root = project(files);
    await cli(root, ["init"]);
    app.handle((body) => {
      const { index, last } = body.part as { index: number; last: boolean };
      return {
        status: 200,
        body: {
          generation: last ? 1 : 0,
          part: { upload_id: "u", index, published: last },
          accepted: 1,
          omitted: [],
          conflicts: [],
          cli_update: null,
        },
      };
    });
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result.exitCode).toBe(EXIT.ok);
    const parts = app.received.map(
      (r) => r.body.part as { upload_id: string; index: number; last: boolean },
    );
    expect(parts.map((p) => [p.index, p.last])).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(new Set(parts.map((p) => p.upload_id)).size).toBe(1);
    for (const r of app.received)
      expect(
        (r.body.outlines as unknown[]).length + (r.body.removed as unknown[]).length,
      ).toBeLessThanOrEqual(500);
  });
});

// The verified install ends in `remotra --version`.
describe("remotra --version", () => {
  it("imprime a versão deste CLI e sai com 0, sem tocar na pasta", async () => {
    const root = project({}, false);
    const result = await cli(root, ["--version"]);
    expect(result).toEqual({ exitCode: EXIT.ok, stdout: `Remotra CLI ${CLI_VERSION}\n` });
  });
});
