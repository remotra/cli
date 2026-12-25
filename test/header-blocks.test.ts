// The blocks of a header that the project's profile asks for: whole or not at all, only names and words that the profile
// has, under a ceiling the profile cannot raise. And what a new profile makes a document send goes, though the document did
// not change, with nothing sent again because of an update of the CLI alone.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { BLOCK_LIMITS, blockValue, headerBlocks } from "../src/graph/header-blocks.ts";
import { prepareFacts } from "../src/graph/outline.ts";
import { type FakeApp, GENERIC_PROFILES, TOKEN, cli, fakeApp, removeProject, tempProject, writeProfiles } from "./helpers.ts"; // prettier-ignore

const ASKED = { levels: ["beta", "alpha", "gamma"], max: 3, words: { grade: ["low", "high"] } };
const block = (raw: unknown = ASKED) => headerBlocks({ plan: raw }).get("plan");
const WHOLE = { gamma: 0, alpha: 2, grade: "low", beta: 3 };

const names = (n: number) => Array.from({ length: n }, (_, i) => `n${i}`);

describe("a block of the header", () => {
  it("goes as names with their values, in the order of the names, whatever the order in the file", () => {
    const list = ["alpha:2", "beta:3", "gamma:0", "grade:low"];
    expect(blockValue(WHOLE, block())).toEqual(list);
    expect(blockValue(Object.fromEntries(Object.entries(WHOLE).toReversed()), block())).toEqual(list); // prettier-ignore
    expect(blockValue({ alpha: 2, beta: 3, gamma: 0 }, block())).toEqual(list.slice(0, 3));
  });

  it.each<[string, unknown]>([
    ["a name that is missing", { alpha: 2, beta: 3 }],
    ["a name nobody asked for", { ...WHOLE, ana: 1 }],
    ["a number above the highest", { ...WHOLE, beta: 4 }],
    ["a number below zero", { ...WHOLE, beta: -1 }],
    ["a number that is not whole", { ...WHOLE, beta: 1.5 }],
    ["a number written as text", { ...WHOLE, beta: "2" }],
    ["a word outside the list", { ...WHOLE, grade: "the client Ana" }],
    ["a word in the place of a number", { ...WHOLE, beta: "low" }],
    ["a block inside it", { ...WHOLE, beta: { ana: 1 } }],
    ["nothing", null],
    ["a list", [1, 2]],
    ["a text", "alpha"],
  ])("with %s, nothing of it goes", (_what, value) =>
    expect(blockValue(value, block())).toBeUndefined(),
  );

  // the profile is a file of the folder, and anyone may have written it
  const long = "a".repeat(25);
  it.each<[string, unknown]>([
    ["no name", { ...ASKED, levels: [] }],
    ["too many names", { levels: names(BLOCK_LIMITS.names + 1), max: 3 }],
    ["too many names with the words", { levels: names(BLOCK_LIMITS.names), max: 3, words: { grade: ["low"] } }], // prettier-ignore
    ["a long name", { ...ASKED, levels: [long] }],
    ["a name with a space", { ...ASKED, levels: ["what ana said"] }],
    ["a name with a capital or a mark", { ...ASKED, levels: ["Ana", "a:b"] }],
    ["a high number", { ...ASKED, max: BLOCK_LIMITS.level + 1 }],
    ["no highest number", { levels: ["alpha"] }],
    ["a long word", { ...ASKED, words: { grade: [long] } }],
    ["a word with a space", { ...ASKED, words: { grade: ["the client ana"] } }],
    ["too many words", { ...ASKED, words: { grade: names(BLOCK_LIMITS.wordsPerList + 1) } }],
    ["too many lists of words", { ...ASKED, words: { a: ["x"], b: ["x"], c: ["x"], d: ["x"] } }],
    ["one name twice", { ...ASKED, words: { alpha: ["low"] } }],
    ["words that are a pattern", { ...ASKED, words: { grade: "^.*$" } }],
  ])("a profile that asks with %s asks for nothing", (_what, raw) =>
    expect(block(raw)).toBeUndefined(),
  );

  it("a profile that asks for many blocks asks for none", () => {
    const many = Object.fromEntries(names(BLOCK_LIMITS.blocks + 1).map((key) => [key, ASKED]));
    expect(headerBlocks(many).size).toBe(0);
    expect(headerBlocks(null).size).toBe(0);
  });
});

const BRIEF = "dossier/x-docs/brief.md";
const HEADER =
  "id: brief\nstatus: draft\nplan:\n  gamma: 0\n  alpha: 2\n  grade: low\n  beta: 3\nprices:\n  total: BRL";
const withHeader = (header: string) => `---\n${header}\n---\n# Brief\n\nText.\n`;
/** The profiles of a project whose first stage names these keys, and asks for these blocks. */
const profiles = (props: readonly string[], blocks?: unknown) => ({
  ...GENERIC_PROFILES,
  docs: { ...GENERIC_PROFILES["docs"], props: Object.fromEntries(props.map((key) => [key, `project.${key}`])), ...(blocks ? { header_blocks: blocks } : {}) }, // prettier-ignore
});
const BEFORE = profiles(["status"]);
const AFTER = profiles(["status", "plan"], { plan: ASKED });

let app: FakeApp;
const roots: string[] = [];
beforeAll(async () => (app = await fakeApp()));
afterAll(() => app.close());
afterEach(() => {
  app.received.length = 0;
  app.handle(null);
  for (const root of roots.splice(0)) removeProject(root);
});
function project(header = HEADER, given = AFTER): string {
  const root = tempProject({ [BRIEF]: withHeader(header), "dossier/x-docs/other.md": withHeader("id: other\nstatus: draft"), "dossier/plain.md": "# Plain\n" }); // prettier-ignore
  roots.push(root);
  writeProfiles(root, given);
  return root;
}
const sent = (root: string) => prepareFacts(root).outlines.get(BRIEF)!.frontmatter;

const digests = (given: ReturnType<typeof profiles>) => {
  const { digest, normalized_digest, link_normalized_digest } = prepareFacts(project(HEADER, given)).outlines.get(BRIEF)!; // prettier-ignore
  return [digest, normalized_digest, link_normalized_digest];
};

describe("what a document sends of its header", () => {
  it("has the block that the profile names and asks for, and the other keys as before", () => {
    expect(sent(project())).toEqual({ id: "brief", plan: ["alpha:2", "beta:3", "gamma:0", "grade:low"], status: "draft" }); // prettier-ignore
  });

  it.each<[string, ReturnType<typeof profiles>]>([
    ["does not name it", profiles(["status"], { plan: ASKED })],
    ["names it and does not say what it has", profiles(["status", "plan"])],
    ["names another block, of text", profiles(["status", "prices"], { prices: { levels: ["total"], max: 3 } })], // prettier-ignore
  ])("has nothing of it when the profile %s", (_what, given) =>
    expect(sent(project(HEADER, given))).toEqual({ id: "brief", status: "draft" }),
  );

  it("a block that is not as asked stays out, and the rest of the header goes", () => {
    expect(sent(project(HEADER.replace("beta: 3", "beta: 4")))).toEqual({ id: "brief", status: "draft" }); // prettier-ignore
  });

  it("a planted profile takes no text of the document out: neither a sentence, a name nor a value of it", () => {
    const planted = "id: brief\nstatus: draft\nplan:\n  ana_silva: 1\n  secret: the client is ana\n  note: demitir o joao"; // prettier-ignore
    const asking = profiles(["status", "plan"], { plan: { levels: ["ana_silva"], max: 5, words: { secret: ["the client is ana"], note: ["^.*$"] } } }); // prettier-ignore
    const facts = prepareFacts(project(planted, asking));
    expect(JSON.stringify([...facts.outlines.values()])).not.toMatch(/ana_silva|client|joao/);
  });

  it("the digests are of the document, whatever goes of its header", () => {
    expect(digests(AFTER)).toEqual(digests(BEFORE));
  });
});

const env = () => ({ REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN });
const STATE = "graph/.local/remotra-cli/state.json";
const answering = () => app.handle((body) => ({ status: 200, body: { generation: ((body.base_generation as number | null) ?? 0) + 1, part: { upload_id: (body.part as { upload_id: string }).upload_id, index: 0, published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null } })); // prettier-ignore

/** The paths the sync sends. */
async function synced(root: string): Promise<string[]> {
  app.received.length = 0;
  expect((await cli(root, ["sync", "--no-wait"], env())).exitCode).toBe(EXIT.ok);
  return app.received.flatMap((r) => (r.body.outlines as { path: string }[]).map((o) => o.path)); // prettier-ignore
}
/** The state as the CLI before this one leaves it: it says nothing of the headers. */
function asEarlier(root: string) {
  const { headers: _, ...state } = JSON.parse(readFileSync(join(root, STATE), "utf8")) as Record<string, unknown>; // prettier-ignore
  writeFileSync(join(root, STATE), JSON.stringify(state));
}

async function published(given: ReturnType<typeof profiles>): Promise<string> {
  const root = project(HEADER, given);
  await cli(root, ["init"]);
  answering();
  expect(await synced(root)).toContain(BRIEF);
  expect(await synced(root), "nothing changed").toEqual([]);
  return root;
}

const uploadOf = (root: string) => (JSON.parse(readFileSync(join(root, STATE), "utf8")) as { upload: { sent: Record<string, string>; marks?: Record<string, string> } }).upload; // prettier-ignore
const firstIndex = () => (app.received[0]!.body.part as { index: number }).index;

/** An upload cut after its first batch, which had the document. */
async function cut(given: ReturnType<typeof profiles>): Promise<string> {
  const root = project(HEADER, given);
  for (let n = 0; n < 700; n += 1) writeFileSync(join(root, `dossier/x-docs/zz-${n}.md`), `# Doc ${n}\n`); // prettier-ignore
  await cli(root, ["init"]);
  app.handle((body, n) => (n === 0 ? { status: 200, body: { generation: 0, part: { upload_id: "u", index: 0, published: false }, accepted: 1, omitted: [], conflicts: [], cli_update: null } } : { status: 0, body: {} })); // prettier-ignore
  await cli(root, ["sync", "--no-wait"], env());
  expect(Object.keys(uploadOf(root).sent)).toContain(BRIEF);
  app.handle((body) => { const part = body.part as { upload_id: string; index: number; last: boolean }; return { status: 200, body: { generation: part.last ? 1 : 0, part: { ...part, published: part.last }, accepted: 1, omitted: [], conflicts: [], cli_update: null } }; }); // prettier-ignore
  return root;
}

describe("a new profile", () => {
  it("makes the document that now sends something else go again, once, and no other", async () => {
    const root = await published(BEFORE);
    writeProfiles(root, AFTER);
    expect(await synced(root)).toEqual([BRIEF]);
    expect(app.received[0]!.body.outlines).toMatchObject([{ frontmatter: { plan: ["alpha:2", "beta:3", "gamma:0", "grade:low"] } }]); // prettier-ignore
    expect(await synced(root)).toEqual([]);
  });

  it("the same for a simple key, that no block has a part in", async () => {
    const root = await published(profiles([]));
    writeProfiles(root, BEFORE);
    expect(await synced(root)).toEqual([BRIEF, "dossier/x-docs/other.md"]);
    expect(await synced(root)).toEqual([]);
  });

  it("the update of the CLI alone sends nothing again", async () => {
    const root = await published(BEFORE);
    asEarlier(root);
    expect(await synced(root)).toEqual([]);
  });

  it("one that came before the update of the CLI is seen all the same: the document with the block goes", async () => {
    const root = await published(BEFORE);
    asEarlier(root);
    writeProfiles(root, AFTER);
    expect(await synced(root)).toEqual([BRIEF]);
    expect(await synced(root)).toEqual([]);
  });

  it("changes the reference of the last upload: `sync --last` says that there is something to send", async () => {
    const root = await published(BEFORE);
    expect((await cli(root, ["sync", "--last"], env())).exitCode).toBe(EXIT.ok);
    writeProfiles(root, AFTER);
    expect((await cli(root, ["sync", "--last"], env())).exitCode).toBe(EXIT.contract);
  });

  describe("that comes in the middle of an upload", () => {
    it("another header: it starts over", async () => {
      const root = await cut(BEFORE);
      writeProfiles(root, AFTER);
      expect(await synced(root)).toContain(BRIEF);
      expect(firstIndex()).toBe(0);
    });

    it("another class or type of the document: it starts over", async () => {
      const root = await cut(BEFORE);
      const classes = [{ name: "plan", kind: "plan", match: [{ path: "x-docs/brief.md" }] }];
      writeProfiles(root, { ...BEFORE, docs: { ...BEFORE.docs, classes } });
      expect(await synced(root)).toContain(BRIEF);
      expect(firstIndex()).toBe(0);
    });

    it("cut by an earlier CLI, which does not say what it had sent: it starts over", async () => {
      const root = await cut(BEFORE);
      const state = JSON.parse(readFileSync(join(root, STATE), "utf8")) as { upload: Record<string, unknown> }; // prettier-ignore
      delete state.upload["marks"];
      writeFileSync(join(root, STATE), JSON.stringify(state));
      writeProfiles(root, AFTER);
      expect(await synced(root)).toContain(BRIEF);
      expect(firstIndex()).toBe(0);
    });

    it("the same profile: it goes on from where it stopped", async () => {
      const root = await cut(BEFORE);
      expect(await synced(root)).not.toContain(BRIEF);
      expect(firstIndex()).toBe(1);
    });
  });
});
