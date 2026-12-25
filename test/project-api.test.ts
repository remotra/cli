// The project's API. Controls: a project whose
// `remotra.json` names `api_origin` logs in and syncs there without REMOTRA_API_URL; the variable or the last login
// pointing elsewhere is refused before any request, with the exact command; an origin that is not Remotra's API nor this
// computer is refused; a project without `api_origin` (production) behaves as before; local commands never read it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/cli.ts";
import { readMarks, writeMarks } from "../src/hooks/state.ts";
import { chooseApi, projectOriginOf } from "../src/project-api.ts";
import {
  PROJECT_ID,
  type FakeApp,
  cli,
  signIn,
  fakeApp,
  noTools,
  removeProject,
  tempProject,
} from "./helpers.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
});

/** A project whose `remotra.json` carries `api_origin` (any JSON value, to plant a bad one). */
function project(apiOrigin?: unknown): string {
  const root = tempProject({ "dossier/a.md": "# A\n" });
  roots.push(root);
  const manifest = apiOrigin === undefined ? { project_id: PROJECT_ID } : { project_id: PROJECT_ID, api_origin: apiOrigin }; // prettier-ignore
  writeFileSync(join(root, "remotra.json"), JSON.stringify(manifest));
  return root;
}
const configOf = (root: string) => join(root, "..", `${root.split(/[\\/]/).pop()}-config`);
const loginJson = (root: string) => join(configOf(root), "remotra", "login.json");
/** The origin of a previous `remotra login` on this machine, as the CLI stores it. */
function storeLogin(root: string, origin: string): void {
  mkdirSync(dirname(loginJson(root)), { recursive: true });
  writeFileSync(loginJson(root), `${JSON.stringify({ api_origin: origin })}\n`);
}

describe("the accepted project API origins", () => {
  it("Remotra's API hosts over https, and this computer", () => {
    for (const ok of [
      "https://api.remotra.dev",
      "https://api-staging.remotra.dev",
      "https://api-preview-2.remotra.dev",
      "http://127.0.0.1:8788",
      "http://localhost:8787",
      "http://[::1]:9000",
      "https://localhost",
    ])
      expect([ok, projectOriginOf(ok)]).toEqual([ok, ok]);
  });

  it("anything else is refused: another host, http on a Remotra host, a path, a port, a look-alike", () => {
    for (const bad of [
      "https://api.example.com",
      "http://api-staging.remotra.dev",
      "https://api-staging.remotra.dev/",
      "https://api-staging.remotra.dev/v1",
      "https://api-staging.remotra.dev:8443",
      "https://api-staging.remotra.dev.example.com",
      "https://x.api-staging.remotra.dev",
      "https://app-staging.remotra.dev",
      "https://api-.remotra.dev",
      "https://API-STAGING.remotra.dev",
      "http://10.0.0.1:8788",
      "file:///etc/passwd",
      "",
      42,
      null,
    ])
      expect([bad, projectOriginOf(bad)]).toEqual([bad, null]);
  });
});

describe("chooseApi", () => {
  it("without api_origin: as before (the variable, or the last login when the command remembers it)", () => {
    const root = project();
    const env = { XDG_CONFIG_HOME: configOf(root) };
    storeLogin(root, "https://api-staging.remotra.dev");
    expect(chooseApi(root, env, true)).toEqual({ kind: "ok", env: { ...env, REMOTRA_API_URL: "https://api-staging.remotra.dev" } }); // prettier-ignore
    expect(chooseApi(root, env, false)).toEqual({ kind: "ok", env });
    expect(chooseApi(null, env, false)).toEqual({ kind: "ok", env });
  });

  it("with api_origin: the run's API is the project's; the variable may only repeat it; the last login must match", () => {
    const root = project("https://api-staging.remotra.dev");
    const env = { XDG_CONFIG_HOME: configOf(root) };
    expect(chooseApi(root, env, false)).toEqual({ kind: "ok", env: { ...env, REMOTRA_API_URL: "https://api-staging.remotra.dev" } }); // prettier-ignore
    expect(chooseApi(root, { ...env, REMOTRA_API_URL: "https://api-staging.remotra.dev/" }, true).kind).toBe("ok"); // prettier-ignore
    expect(chooseApi(root, { ...env, REMOTRA_API_URL: "https://api.remotra.dev" }, false)).toEqual({ kind: "variable_mismatch", variable: "https://api.remotra.dev", project: "https://api-staging.remotra.dev" }); // prettier-ignore
    storeLogin(root, "https://api.remotra.dev");
    expect(chooseApi(root, env, true)).toEqual({ kind: "login_mismatch", stored: "https://api.remotra.dev", project: "https://api-staging.remotra.dev" }); // prettier-ignore
    // `login` itself does not remember: it is the way out of the mismatch
    expect(chooseApi(root, env, false).kind).toBe("ok");
  });
});

describe("the commands in a project with api_origin", () => {
  // `app` is the project's API; `other` stands for the API of another environment (never the real production, so no
  // mutation of these controls can reach the network)
  let app: FakeApp;
  let other: FakeApp;
  beforeAll(async () => {
    app = await fakeApp();
    other = await fakeApp();
  });
  afterAll(async () => {
    await app.close();
    await other.close();
  });
  afterEach(() => {
    for (const server of [app, other]) {
      server.received.length = 0;
      server.handle(null);
    }
  });

  const grant = {
    access_token: "a".repeat(40),
    token_type: "Bearer",
    expires_in: 900,
    refresh_token: "r".repeat(40),
    account: { email: "pessoa@exemplo.com", organization_slug: "org" },
  };
  const loginFlow = (_body: Record<string, unknown>, _n: number, request: { url: string }) => {
    if (request.url === "/v1/cli/device")
      return { status: 200, body: { device_code: "D".repeat(43), user_code: "ABCD-EFGH", verification_uri: "http://localhost:5173/cli", verification_uri_complete: "http://localhost:5173/cli/ABCD-EFGH", expires_in: 600, interval: 5 } }; // prettier-ignore
    if (request.url === "/v1/cli/token") return { status: 200, body: grant };
    if (request.url === "/v1/facts") return { status: 404, body: { code: "project_not_found" } };
    return { status: 404, body: {} };
  };
  const file = { REMOTRA_CREDENTIAL_STORE: "file" };
  /** A real login to the other API, from a folder that is not a project, with the same user configuration. */
  async function loginToOther(root: string): Promise<void> {
    other.handle(loginFlow);
    const outside = tempProject({}, false);
    roots.push(outside);
    const env = { ...file, REMOTRA_API_URL: other.url, XDG_CONFIG_HOME: configOf(root) };
    expect((await signIn(outside, ["login"], env)).exitCode).toBe(EXIT.ok);
    other.received.length = 0;
  }

  it("login and sync without REMOTRA_API_URL go to the project's API, and the login keeps that origin", async () => {
    const root = project(app.url);
    app.handle(loginFlow);
    const login = await signIn(root, ["login"], file);
    expect(login.exitCode).toBe(EXIT.ok);
    expect(app.received.map((r) => r.url)).toContain("/v1/cli/device");
    expect(JSON.parse(readFileSync(loginJson(root), "utf8"))).toEqual({ api_origin: app.url });
    expect((await cli(root, ["init"])).exitCode).toBe(EXIT.ok);
    app.received.length = 0;
    await cli(root, ["sync", "--no-wait"], file);
    expect(app.received.map((r) => r.url)).toContain("/v1/facts");
  });

  it("the last login in another API: sync and the detached sync refuse before any request, with the command", async () => {
    const root = project(app.url);
    app.handle(loginFlow);
    expect((await cli(root, ["init"])).exitCode).toBe(EXIT.ok);
    // logged in, with a token, at the other API: a staging project whose CLI logged in to production
    await loginToOther(root);
    other.handle(loginFlow);
    const pt = await cli(root, ["sync"], file);
    expect(pt.exitCode).toBe(EXIT.notExecuted);
    expect(pt.stdout).toBe(`O último login deste CLI foi em ${other.url}, e este projeto usa a API ${app.url}. Nada foi enviado. Rode remotra login nesta pasta, sem REMOTRA_API_URL, para entrar na API do projeto.\n`); // prettier-ignore
    const json = JSON.parse((await cli(root, ["sync", "--json"], file)).stdout) as Record<string, unknown>; // prettier-ignore
    expect(json).toMatchObject({ ok: false, result: "api_origin_mismatch", exit_code: EXIT.notExecuted, login_origin: other.url, api_origin: app.url }); // prettier-ignore
    const en = await cli(root, ["sync"], { ...file, LANG: "en_US.UTF-8" });
    expect(en.stdout).toContain("Run remotra login in this folder, without REMOTRA_API_URL");
    const es = await cli(root, ["sync"], { ...file, LANG: "es_419.UTF-8" });
    expect(es.stdout).toContain("Ejecuta remotra login en esta carpeta, sin REMOTRA_API_URL");
    // with an edit waiting to be sent: with none, the detached sync has nothing to do anyway
    writeMarks(root, { ...readMarks(root), dirty_since: new Date(0).toISOString() }, Date.now());
    const batch = await run(["hook", "sync-batch"], { cwd: root, env: { LANG: "pt_BR.UTF-8", XDG_CONFIG_HOME: configOf(root), ...file, REMOTRA_HOOK_ROOT: root }, nodeVersion: "26.13.1", system: noTools }); // prettier-ignore
    expect(batch).toEqual({ exitCode: 0, stdout: "" });
    expect([app.received, other.received]).toEqual([[], []]);
    // the way out: `remotra login` in the folder goes to the project's API, and then sync goes there too
    expect((await signIn(root, ["login"], file)).exitCode).toBe(EXIT.ok);
    app.received.length = 0;
    await cli(root, ["sync", "--no-wait"], file);
    expect(app.received.map((r) => r.url)).toContain("/v1/facts");
    expect(other.received).toEqual([]);
  });

  it("REMOTRA_API_URL naming another API: login and sync refuse before any request; the same origin passes", async () => {
    const root = project(app.url);
    app.handle(loginFlow);
    other.handle(loginFlow);
    const elsewhere = { ...file, REMOTRA_API_URL: other.url };
    for (const args of [["login"], ["sync"]]) {
      const result = await cli(root, args, elsewhere);
      expect([args[0], result.exitCode, result.stdout]).toEqual([args[0], EXIT.notExecuted, `REMOTRA_API_URL aponta para ${other.url}, e este projeto usa a API ${app.url}. Nada foi enviado. Rode o comando sem a variável (unset REMOTRA_API_URL).\n`]); // prettier-ignore
    }
    expect([app.received, other.received]).toEqual([[], []]);
    expect(existsSync(loginJson(root))).toBe(false);
    expect((await signIn(root, ["login"], { ...file, REMOTRA_API_URL: app.url })).exitCode).toBe(EXIT.ok); // prettier-ignore
  });

  it("an api_origin that is not an accepted origin: login and sync refuse before any request; local commands still run", async () => {
    // the other API's address with a path: a loopback host, so a mutation that accepts it stays on this computer
    const root = project(`${other.url}/v1`);
    other.handle(loginFlow);
    const result = await signIn(root, ["login"], { ...file, LANG: "en_US.UTF-8" });
    expect(result.exitCode).toBe(EXIT.notExecuted);
    expect(result.stdout).toBe(`This project's remotra.json gives the API ${other.url}/v1, which is not a Remotra API. Nothing was sent. Ask the agent to run Remotra's init again and write the remotra.json it returns.\n`); // prettier-ignore
    expect((await cli(root, ["sync"], { ...file, REMOTRA_API_URL: other.url })).exitCode).toBe(EXIT.notExecuted); // prettier-ignore
    expect(other.received).toEqual([]);
    expect(existsSync(loginJson(root))).toBe(false);
    // the note is local: it never reads the API
    expect((await cli(root, ["note", "me lembra", "--when", "design", "--title", "Check"])).exitCode).toBe(EXIT.ok); // prettier-ignore
  });

  it("a control character in a bad api_origin never reaches the terminal", async () => {
    const root = project("https://api.example.com\u001b[2J");
    const result = await signIn(root, ["login"], file);
    expect(result.exitCode).toBe(EXIT.notExecuted);
    expect(result.stdout).not.toContain("\u001b");
  });

  it("a project without api_origin (production's file): the variable and the last login work as before", async () => {
    const root = project();
    app.handle(loginFlow);
    expect((await signIn(root, ["login"], { ...file, REMOTRA_API_URL: app.url })).exitCode).toBe(EXIT.ok); // prettier-ignore
    expect((await cli(root, ["init"])).exitCode).toBe(EXIT.ok);
    app.received.length = 0;
    await cli(root, ["sync", "--no-wait"], file);
    expect(app.received.map((r) => r.url)).toContain("/v1/facts");
  });
});
