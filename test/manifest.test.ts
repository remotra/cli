// The CLI reads the new `remotra.json` that `init` returns (with `manifest_version`, the stage, `method_version`, the
// languages and `local_state`) without refusing the file: only `project_id` matters. And the list of commands the CLI
// exports is the same one the dispatch uses.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS, EXIT } from "../src/cli.ts";
import { STATE_DIRECTORY } from "../src/state.ts";
import {
  type FakeApp,
  PROJECT_ID,
  TOKEN,
  cli,
  fakeApp,
  removeProject,
  tempProject,
  writeProfiles,
} from "./helpers.ts";

/** A new-format `remotra.json`, as `init` returns it. */
const NEW_MANIFEST = {
  manifest_version: 1,
  project_id: PROJECT_ID,
  stage: "docs",
  method_version: "2026.12.2",
  authoring_locale: "pt-BR",
  product_locales: ["pt-BR", "en"],
  local_state: "graph/.local/remotra-cli",
};

let app: FakeApp;
const roots: string[] = [];
beforeAll(async () => {
  app = await fakeApp();
});
afterAll(async () => {
  await app.close();
  for (const root of roots) removeProject(root);
});

function project(): string {
  const root = tempProject({ "dossier/idea.md": "# Ideia\n" }, false);
  roots.push(root);
  writeFileSync(join(root, "remotra.json"), `${JSON.stringify(NEW_MANIFEST, null, 2)}\n`);
  writeProfiles(root);
  return root;
}

describe("o remotra.json novo", () => {
  it("o local_state do remotra.json é a pasta do estado local do CLI", () => {
    expect(NEW_MANIFEST.local_state).toBe(STATE_DIRECTORY);
  });

  it("remotra init aceita o remotra.json novo e guarda o project_id dele", async () => {
    const root = project();
    const result = await cli(root, ["init", "--json"]);
    expect(result.exitCode, "o CLI lê o remotra.json novo sem recusar o arquivo").toBe(EXIT.ok);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, result: "initialized" });
    const state = JSON.parse(readFileSync(join(root, STATE_DIRECTORY, "state.json"), "utf8")) as {
      project_id: string;
    };
    expect(state.project_id).toBe(PROJECT_ID);
  });

  it("remotra sync manda os fatos do project_id do remotra.json novo", async () => {
    const root = project();
    await cli(root, ["init"]);
    app.respond(200, {
      generation: 1,
      part: { upload_id: "u", index: 0, published: true },
      accepted: 1,
      omitted: [],
      conflicts: [],
      cli_update: null,
    });
    const result = await cli(root, ["sync", "--no-wait"], {
      REMOTRA_API_URL: app.url,
      REMOTRA_CLI_TOKEN: TOKEN,
    });
    expect(result.exitCode, "o sync aceita o remotra.json novo").toBe(EXIT.ok);
    expect(app.received[0]?.body).toMatchObject({ project_id: PROJECT_ID });
  });
});

describe("a lista dos comandos", () => {
  it("exporta os sete comandos que o despacho conhece (o hooks desde a SPEC-AGENT-HOOKS, T-08)", () => {
    expect([...COMMANDS]).toEqual(["init", "login", "sync", "review", "find", "graph", "hooks"]);
  });

  // the dispatch is a `Record<Command, …>`: a command in the list without an entry in the dispatch does not compile (the CLI's `tsc`)
  it("um nome fora da lista dá o uso", async () => {
    const unknown = await cli(project(), ["preview", "--json"]);
    expect(unknown.exitCode).toBe(EXIT.notExecuted);
    expect(JSON.parse(unknown.stdout)).toMatchObject({ result: "usage" });
  });
});
