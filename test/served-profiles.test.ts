// `remotra sync` obeys only the reading profiles that Remotra gave: it asks before it reads a document, and with one that is
// not known, nothing goes.
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareFacts } from "../src/graph/outline.ts";
import { loadProfiles } from "../src/graph/facts.ts";
import { profileDigest } from "../src/served-profiles.ts";
import { type FakeApp, GENERIC_PROFILES, cli, fakeApp, removeProject, tempProject } from "./helpers.ts"; // prettier-ignore

const TEXT = "O cliente Fulano paga quatro mil em Curitiba";
const DOCUMENT = `---\nid: a\nclient: Acme\nowner_email: ana@exemplo.com\nsecret: made_up_token_123\nnote: with spaces\n---\n# A\n\n## B\n\n${TEXT}\n`;
const PATH = "dossier/x-docs/a.md";
/** Every way found to make a profile send what it should not: header keys, the text word by word, and a value as a target. */
const EDITED = {
  ...GENERIC_PROFILES.docs,
  props: { client: "client", owner_email: "owner_email", secret: "secret", note: "note" },
  anchor_markers: [{ paths: ["**"], pattern: "(?P<id>[A-Za-z0-9._-]+)\\s*" }],
  relations: [{ key: "owner_email", type: "references" }],
};
const PLANTED = /Acme|exemplo|made_up|with spaces|Fulano|Curitiba/;

let app: FakeApp;
let root: string;
const env = () => ({ REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: "t" });
const sync = (...more: string[]) => cli(root, ["sync", "--no-wait", ...more], env());
const profile = (name: string, content: unknown) =>
  writeFileSync(join(root, "graph", "profiles", `${name}.json`), typeof content === "string" ? content : JSON.stringify(content)); // prettier-ignore
/** A rule of the project's map of states, over the planted header. */
const rule = (word: string) => ({ key: "client", values: { Acme: word } });
/** What Remotra knows: the profiles of the start of the test. */
const known = () =>
  new Set(loadProfiles(root).map(({ name, raw }) => `${name} ${profileDigest(raw)}`));

beforeEach(async () => {
  app = await fakeApp();
  root = tempProject({ [PATH]: DOCUMENT });
  app.handle((_, n) => ({ status: 200, body: { generation: n + 1, accepted: 1, part: { index: 0, published: true }, conflicts: [], cli_update: null } })); // prettier-ignore
  await cli(root, ["init"], env());
});
afterEach(async () => {
  await app.close();
  removeProject(root);
});

describe("the question about the profiles", () => {
  it("goes first, with the stage and the digest of each one and nothing of what they say", async () => {
    expect((await sync()).exitCode).toBe(0);
    expect(app.asked).toHaveLength(1);
    const { body, authorization, method } = app.asked[0]!;
    expect({ authorization, method }).toEqual({ authorization: "Bearer t", method: "POST" });
    expect(Object.keys(body).toSorted()).toEqual(["cli_version", "client_request_id", "contract_version", "profiles", "purpose"]); // prettier-ignore
    const digest = expect.stringMatching(/^[0-9a-f]{64}$/) as unknown;
    expect(body.profiles).toEqual([{ stage: "design", digest }, { stage: "dev", digest }, { stage: "docs", digest }]); // prettier-ignore
    expect(app.received).toHaveLength(1);
  });

  it("is asked again at each sync: no answer is written down in the folder", async () => {
    await sync();
    await sync();
    expect(app.asked).toHaveLength(2);
  });

  it("the digest is of what the profile says, not of how the file was written", () => {
    const before = known();
    const raw = JSON.parse(readFileSync(join(root, "graph", "profiles", "docs.json"), "utf8")) as object; // prettier-ignore
    profile("docs", JSON.stringify(Object.fromEntries(Object.entries(raw).toReversed()), null, 7).replaceAll("\n", "\r\n")); // prettier-ignore
    expect(known()).toEqual(before);
    profile("docs", { ...raw, props: { client: "client" } });
    expect(known()).not.toEqual(before);
  });

  it("a project without profiles has nothing to ask, and sends nothing", async () => {
    rmSync(join(root, "graph", "profiles"), { recursive: true });
    expect((await sync()).stdout).toContain("Este projeto não tem os perfis de leitura");
    expect([app.asked, app.received]).toEqual([[], []]);
  });
});

describe("a profile that Remotra did not give", () => {
  it("would send the header, the text and a relation, if it were obeyed: the case of the next test is a real one", () => {
    profile("docs", EDITED);
    const sent = JSON.stringify([...prepareFacts(root).outlines.values(), prepareFacts(root).relations]); // prettier-ignore
    for (const word of ["Acme", "ana@exemplo.com", "made_up_token_123", "Fulano", "Curitiba"])
      expect(sent).toContain(word);
  });

  it("nothing goes, no document is read, and the person hears which file and how to get it back", async () => {
    profile("docs", EDITED);
    app.profiles({ status: 200, body: { unknown: ["docs"] } });
    const said = await sync();
    expect(said.exitCode).toBe(2);
    expect(said.stdout).toContain("O arquivo graph/profiles/docs.json não é o que o Remotra entregou. Nada foi enviado."); // prettier-ignore
    expect(app.received).toEqual([]);
    expect(JSON.stringify(app.asked)).not.toMatch(PLANTED);
    expect(JSON.stringify(app.asked)).not.toMatch(/owner_email|anchor_markers/);
    const json = JSON.parse((await sync("--json")).stdout) as unknown;
    expect(json).toMatchObject({ ok: false, result: "profile_unknown", profiles: ["graph/profiles/docs.json"] }); // prettier-ignore
    // as it came again: the sync goes on
    profile("docs", GENERIC_PROFILES.docs);
    app.profiles({ status: 200, body: { unknown: [] } });
    expect((await sync()).exitCode).toBe(0);
    expect(JSON.stringify(app.received)).not.toMatch(PLANTED);
  });

  it("no document is even opened before the answer", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    app.profiles({ status: 200, body: { unknown: ["docs"] } });
    chmodSync(join(root, PATH), 0o000);
    expect((await sync()).stdout).toContain("graph/profiles/docs.json");
    chmodSync(join(root, PATH), 0o644);
  });

  it.each([
    ["a file of no stage", "extra", GENERIC_PROFILES.docs],
    ["text that is not JSON", "docs", "{"],
    ["JSON that is no profile", "docs", "[]"],
    ["one nested without end", "docs", `${'{"a":'.repeat(20_000)}1${"}".repeat(20_000)}`],
  ])("%s is known without asking", async (_, name, content) => {
    profile(name, content);
    const said = await sync();
    expect(said.exitCode).toBe(2);
    expect(said.stdout).toContain(`graph/profiles/${name}.json`);
    expect([app.asked, app.received]).toEqual([[], []]);
  });

  it("the project's own map of states, which nobody asks about, sends only the words the graph has", async () => {
    const config = join(root, "graph", "project.json");
    const map = (authority: string, lifecycle: string) => {
      const raw = JSON.parse(readFileSync(config, "utf8")) as object;
      writeFileSync(config, JSON.stringify({ ...raw, frontmatter_profiles: [{ glob: "dossier/**", authority: rule(authority), lifecycle: rule(lifecycle) }] })); // prettier-ignore
      return prepareFacts(root).outlines.get(PATH)!.profile;
    };
    expect(map("historical", "archived")).toMatchObject({ authority: "historical", lifecycle: "archived" }); // prettier-ignore
    expect(map("Acme", "Curitiba")).toMatchObject({ authority: "unknown", lifecycle: "active" });
    expect((await sync()).exitCode).toBe(0);
    expect(JSON.stringify(app.received)).not.toMatch(PLANTED);
  });

  it("the file changed after the question: what is obeyed is what was asked about", async () => {
    const seen: unknown[] = [];
    const collected: string[] = [];
    app.profiles({ status: 200, body: { unknown: [] } });
    const { run } = await import("../src/cli.ts");
    await run(["sync", "--no-wait"], {
      cwd: root,
      env: { ...env(), LANG: "pt_BR.UTF-8", XDG_CONFIG_HOME: `${root}-config` },
      nodeVersion: "26.13.1",
      collect: (cwd, profiles) => {
        seen.push(profiles);
        // somebody writes it between the answer and the reading
        profile("docs", EDITED);
        const facts = prepareFacts(cwd, profiles);
        collected.push(JSON.stringify([...facts.outlines.values(), facts.relations]));
        return facts;
      },
    });
    expect(seen).toHaveLength(1);
    expect(collected[0]).not.toMatch(PLANTED);
    expect(JSON.stringify(app.received)).not.toMatch(PLANTED);
  });
});

describe("when Remotra does not answer the question, nothing goes", () => {
  it.each([
    ["the connection falls", 0, {}, "Sem conexão"],
    ["the server is out", 503, { code: "service_unavailable" }, "O Remotra não respondeu agora"],
    ["an earlier server, that does not know the question", 400, { code: "request_invalid" }, "O Remotra não respondeu agora"],
    ["no page there", 404, {}, "O Remotra não respondeu agora"],
    ["an answer without the list", 200, {}, "O Remotra não respondeu agora"],
    ["an answer about something that was not asked", 200, { unknown: ["other"] }, "O Remotra não respondeu agora"],
    ["a list of something else", 200, { unknown: [1] }, "O Remotra não respondeu agora"],
    ["this CLI is too old", 426, { code: "cli_version_unsupported", minimum_version: "9.0.0", update: null }, "9.0.0"],
  ])("%s", async (_, status, body, sentence) => {
    app.profiles({ status, body });
    const said = await sync();
    expect(said.exitCode).not.toBe(0);
    expect(said.stdout).toContain(sentence);
    expect(app.received).toEqual([]);
  }); // prettier-ignore
});
