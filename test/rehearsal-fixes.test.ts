// The CLI defects the hooks rehearsal in four agents found (the rehearsal's numbered findings), each
// with the test that failed before its fix: a command that hung without `remotra init` (finding 38), the API origin the
// CLI logged in to (finding 16), the account switch (finding 6), the hooks left undecided (finding 9) and the root
// `.gitignore` of `remotra init` (findings 20 and 25).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/cli.ts";
import { preCommit } from "../src/hooks/git.ts";
import { type FakeApp, cli, signIn, fakeApp, removeProject, tempProject } from "./helpers.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
});
const project = (files: Record<string, string> = {}) => {
  const root = tempProject(files);
  roots.push(root);
  return root;
};

/** Fails the test instead of hanging it: a command that waits on a lock for 15 minutes is the defect. */
const within = <T>(promise: Promise<T>, ms = 5000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)),
  ]);

describe("finding 38: without `remotra init`, every command answers at once", () => {
  it("`remotra sync` says to run `remotra init` first, without waiting and without writing the local state", async () => {
    const root = project({ "dossier/a.md": "# A\n" });
    // the test clock sleeps at once, so the wait shows as sleeps, not as elapsed time
    const sleeps: number[] = [];
    const sleep = async (ms: number) => void sleeps.push(ms);
    const result = await within(cli(root, ["sync"], { LANG: "en_US.UTF-8" }, undefined, { system: { sleep } })); // prettier-ignore
    expect(sleeps).toEqual([]);
    expect(result.exitCode).toBe(EXIT.notExecuted);
    expect(result.stdout).toContain("remotra init");
    expect(existsSync(join(root, "graph", ".local"))).toBe(false);
  });

  it("`--help` never depends on the state: each command prints its usage and exits 0", async () => {
    const root = project();
    for (const [args, usage] of [
      [["sync", "--help"], "remotra sync"],
      [["--help"], "remotra init"],
      [["hooks", "--help"], "remotra hooks plan"],
      [["find", "-h"], "remotra find"],
      [["review", "--help"], "remotra review"],
      [["graph", "--help"], "remotra graph"],
    ] as const) {
      const result = await within(cli(root, [...args], { LANG: "en_US.UTF-8" }));
      expect([args.join(" "), result.exitCode, result.stdout.includes(usage)]).toEqual([args.join(" "), EXIT.ok, true]); // prettier-ignore
    }
    expect(existsSync(join(root, "graph", ".local"))).toBe(false);
  });
});

describe("findings 16 and 6: the API origin of the login, and the account switch", () => {
  let app: FakeApp;
  beforeAll(async () => {
    app = await fakeApp();
  });
  afterAll(() => app.close());
  afterEach(() => {
    app.received.length = 0;
    app.handle(null);
  });

  const grant = {
    access_token: "a".repeat(40),
    token_type: "Bearer",
    expires_in: 900,
    refresh_token: "r".repeat(40),
    account: { email: "pessoa@exemplo.com", organization_slug: "org" },
  };
  const loginFlow = (body: Record<string, unknown>, _n: number, request: { url: string }) => {
    if (request.url === "/v1/cli/device")
      return { status: 200, body: { device_code: "D".repeat(43), user_code: "ABCD-EFGH", verification_uri: "http://localhost:5173/cli", verification_uri_complete: "http://localhost:5173/cli/ABCD-EFGH", expires_in: 600, interval: 5 } }; // prettier-ignore
    if (request.url === "/v1/cli/token") return { status: 200, body: grant };
    if (request.url === "/v1/facts") return { status: 404, body: { code: "project_not_found" } };
    return { status: 404, body: { code: String(body["x"] ?? "unknown") } };
  };

  it("a later command without REMOTRA_API_URL goes to the origin of the login; the variable still wins", async () => {
    const root = project({ "dossier/a.md": "# A\n" });
    app.handle(loginFlow);
    const file = { REMOTRA_CREDENTIAL_STORE: "file" };
    expect((await signIn(root, ["login"], { ...file, REMOTRA_API_URL: app.url })).exitCode).toBe(EXIT.ok); // prettier-ignore
    expect((await cli(root, ["init"])).exitCode).toBe(EXIT.ok);
    app.received.length = 0;
    // no variable: the facts go to the server of the login, not to production
    await within(cli(root, ["sync"], file));
    expect(app.received.map((r) => r.url)).toContain("/v1/facts");
    // the variable still overrides the stored origin
    app.received.length = 0;
    await within(cli(root, ["sync"], { ...file, REMOTRA_API_URL: "http://127.0.0.1:9" }));
    expect(app.received).toEqual([]);
  });

  it("a project outside the login's account: the line names the logged-in email and asks for `remotra login`", async () => {
    const root = project({ "dossier/a.md": "# A\n" });
    app.handle(loginFlow);
    const env = { REMOTRA_CREDENTIAL_STORE: "file", REMOTRA_API_URL: app.url, LANG: "en_US.UTF-8" };
    await signIn(root, ["login"], env);
    await cli(root, ["init"], env);
    const result = await within(cli(root, ["sync"], env));
    expect(result.exitCode).toBe(EXIT.notExecuted);
    expect(result.stdout).toContain("pessoa@exemplo.com");
    expect(result.stdout).toContain("remotra login");
    expect(result.stdout).not.toContain("project_not_found");
  });
});

describe("finding 9: hooks neither installed nor declined come back", () => {
  it("`remotra init` and the pending line of the foreground commands say to show the plan and ask; `--consent none` records the no", async () => {
    const root = project({ "dossier/a.md": "# A\n" });
    const env = { LANG: "en_US.UTF-8", PATH: process.env["PATH"] ?? "" };
    const init = await cli(root, ["init"], env);
    expect(init.stdout).toContain("remotra hooks plan --agent <id>");
    // the pending line of a foreground command (here `find`, in a folder where nothing was shown yet) carries it too
    const other = project({ "dossier/a.md": "# A\n" });
    const found = await within(cli(other, ["find", "a"], env));
    expect(found.stderr ?? "").toContain("remotra hooks plan --agent <id>");
    const declined = await cli(root, ["hooks", "install", "--agent", "claude-code", "--consent", "none"], env); // prettier-ignore
    expect(declined.exitCode).toBe(EXIT.ok);
    expect(existsSync(join(root, ".claude"))).toBe(false);
    const again = await cli(root, ["init"], env);
    expect(again.stdout).not.toContain("remotra hooks plan");
  });
});

describe("findings 20 and 25: the root .gitignore of `remotra init`", () => {
  it("ignores the env files (but not the example) and the system litter; a second run changes no byte", async () => {
    const root = project({ "dossier/a.md": "# A\n" });
    await cli(root, ["init"]);
    const text = readFileSync(join(root, ".gitignore"), "utf8");
    for (const line of [".env", ".env.*", "!.env.example", ".DS_Store", "Thumbs.db"])
      expect(text.split("\n")).toContain(line);
    await cli(root, ["init"]);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(text);
  });

  it("keeps the person's lines and adds only the missing ones", async () => {
    const root = project({ "dossier/a.md": "# A\n" });
    writeFileSync(join(root, ".gitignore"), "node_modules/\n.env\n");
    await cli(root, ["init"]);
    const lines = readFileSync(join(root, ".gitignore"), "utf8").split("\n");
    expect(lines.slice(0, 2)).toEqual(["node_modules/", ".env"]);
    expect(lines.filter((l) => l === ".env")).toHaveLength(1);
    expect(lines).toContain("!.env.example");
  });
});

describe("findings 23, 26, 30 and 46: what the person reads comes in the project's language", () => {
  it("a guard's reason follows the project's authoring_locale, even with an English system", async () => {
    const root = project();
    writeFileSync(
      join(root, "remotra.json"),
      JSON.stringify({ project_id: "p", authoring_locale: "pt-BR" }),
    );
    const input = { session_id: "s", cwd: root, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(root, "graph", "x.json"), content: "" } }; // prettier-ignore
    const out = await run(["hook", "before_tool", "--agent", "claude-code"], { cwd: root, env: { LANG: "en_US.UTF-8" }, nodeVersion: process.versions.node, stdin: async () => JSON.stringify(input) }); // prettier-ignore
    expect(out.stdout).toContain("Trava do Remotra");
    expect(out.stdout).not.toContain("Remotra guard");
  });

  it("the pre-commit refusal is in one language and says how to take the file out of the commit", async () => {
    const root = project();
    spawnSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(join(root, "token.txt"), `ghp_${"a".repeat(36)}\n`);
    spawnSync("git", ["add", "token.txt"], { cwd: root });
    const out = await preCommit(root, "pt-BR");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("recusou o commit");
    expect(out.stderr).toContain("git restore --staged");
    expect(out.stderr).not.toMatch(/refused|looks like/);
  });

  it("`remotra hooks status` says its states in the system language", async () => {
    const root = project();
    const out = await cli(root, ["hooks", "status"], { LANG: "pt_BR.UTF-8" });
    expect(out.stdout).toContain("ausente");
    expect(out.stdout).not.toMatch(/\bmissing\b|\binactive\b/);
  });
});
