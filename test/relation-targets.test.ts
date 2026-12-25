// What a header writes in the target of a relation is of the person: only an address leaves the computer, and a target that
// has something else no longer makes the server refuse the whole upload.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sentTarget } from "../src/graph/targets.ts";
import { type FakeApp, cli, fakeApp, removeProject, tempProject } from "./helpers.ts";

const id = { artifact: { id: "SPEC-Y" } };
const at = (kind: string, value: unknown, more = {}) => ({ ...id, selector: { kind, value, ...more } }); // prettier-ignore

const ADDRESSES: [string, Record<string, unknown>][] = [
  ["an id", id],
  ["an id of nothing", { artifact: { id: "Nobody-Here" } }],
  ["a path with spaces", { artifact: { path: "dossier/My contract.md" } }],
  ["an address of the web", { artifact: { external_uri: "https://x.example/?token=abc" } }],
  ["the document itself", { artifact: { self: true } }],
  ["an anchor", at("anchor", "a")],
  ["a criterion", at("criterion", "AC-01")],
  ["a task", at("task", "T-01")],
  ["an evidence", at("evidence", "EV-01")],
];

describe("an address goes as it was written", () => {
  it.each(ADDRESSES)("%s", (_, target) => {
    expect(sentTarget(target)).toEqual({ target, left: false });
  });
});

describe("anything else stays, and is told", () => {
  it.each([
    ["words beside the address", { ...id, note: "Beltrana livre" }],
    ["words inside the address", { artifact: { ...id.artifact, title: "Beltrana livre" } }],
  ])("%s: the address goes without them", (_, target) => {
    expect(sentTarget(target)).toEqual({ target: id, left: true });
  });

  it("words in a selector: it goes without them", () => {
    expect(sentTarget(at("anchor", "a", { title: "Beltrana" }))).toEqual({ target: at("anchor", "a"), left: true }); // prettier-ignore
  });

  it.each([
    ["an id with spaces", { artifact: { id: "Beltrana da Silva deve 900" } }],
    ["a title as selector", at("heading", "Salario da Beltrana")],
    ["a title of one word as selector", at("heading", "Salario")],
    ["an anchor with spaces", at("anchor", "Salario da Beltrana")],
    ["a selector that is only words", { ...id, selector: "Beltrana" }],
    ["two addresses", { artifact: { id: "SPEC-Y", path: "Beltrana.md" } }],
    ["an address of another kind", { artifact: { value: "Beltrana" } }],
    ["a path out of the project", { artifact: { path: "../Beltrana.md" } }],
    ["an address of the web with spaces", { artifact: { external_uri: "https://x.example/ Beltrana" } }],
    ["a number as id", { artifact: { id: 20_261_225 } }],
    ["a number as path", { artifact: { path: 7 } }],
    ["a number as anchor", at("anchor", 12)],
    ["words where the document itself goes", { artifact: { self: "Beltrana" } }],
    ["no address", { note: "Beltrana" }],
  ])("%s: no target", (_, target) => {
    expect(sentTarget(target)).toEqual({ target: null, left: true });
  }); // prettier-ignore
});

describe("remotra sync over a header like that", () => {
  let app: FakeApp;
  let root: string;
  const env = () => ({ REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: "t" });
  const PATH = "dossier/x.md";
  const HEADER = `---
graph:
  schema_version: 1
  id: SPEC-X
  kind: spec
  relations:
    - {key: good, type: references, target: {artifact: {id: SPEC-X}}}
    - {key: words, type: references, target: {artifact: {id: SPEC-X}, note: "Beltrana livre"}, props: {why: "Beltrana motivo"}}
    - {key: id, type: references, target: {artifact: {id: "Beltrana deve 900"}}}
    - {key: title, type: references, target: {artifact: {id: SPEC-X}, selector: {kind: heading, value: Salario}}}
---
# SPEC-X
`;
  beforeEach(async () => {
    app = await fakeApp();
    app.respond(200, { generation: 1, accepted: 1, conflicts: [], cli_update: null });
    root = tempProject({ [PATH]: HEADER });
    await cli(root, ["init"], env());
  });
  afterEach(async () => {
    await app.close();
    removeProject(root);
  });

  // YAML reads what has no quotes as a number, a list or a block, and a person writes it in good faith
  it.each([
    ["a number as id", "{artifact: {id: 20261225}}"],
    ["a number as path", "{artifact: {path: 7}}"],
    ["a block as id", "{artifact: {id: {a: Beltrana}}}"],
    ["a number as anchor", "{artifact: {id: SPEC-X}, selector: {kind: anchor, value: 12}}"],
    ["zero as anchor", "{artifact: {id: SPEC-X}, selector: {kind: anchor, value: 0}}"],
    ["a block as anchor", "{artifact: {id: SPEC-X}, selector: {kind: anchor, value: {a: Beltrana}}}"],
  ])("%s: no command ends in an error of the program, and the relation goes as pointing nowhere", async (_, target) => {
    removeProject(root);
    root = tempProject({ [PATH]: `---\ngraph:\n  schema_version: 1\n  id: SPEC-X\n  kind: spec\n  relations:\n    - {key: a, type: references, target: ${target}}\n---\n# SPEC-X\n` });
    expect((await cli(root, ["init"], env())).exitCode).toBe(0);
    const said = JSON.parse((await cli(root, ["sync", "--no-wait", "--json"], env())).stdout) as object;
    expect(said).toMatchObject({ ok: true, not_sent: [{ path: PATH, reason: "relation_target_refused" }] });
    expect(app.received[0]!.body["relations"]).toMatchObject([{ target: null, target_ref: null }]);
    expect(app.received[0]!.body["warnings"]).toContainEqual({ code: "relation_target_unresolved", path: PATH });
    expect((await cli(root, ["graph", "addresses", "--json"], env())).exitCode).toBe(0);
  }); // prettier-ignore

  it("every relation goes, the bad ones as pointing nowhere, with none of the words; the person hears which file", async () => {
    const said = await cli(root, ["sync", "--no-wait", "--json"], env());
    const sent = app.received[0]!.body["relations"] as { target: string | null; target_ref: unknown }[]; // prettier-ignore
    const good = { target: "SPEC-X", target_ref: { artifact: { id: "SPEC-X" } } };
    const nowhere = { target: null, target_ref: null };
    const seen = sent.map(({ target, target_ref }) => JSON.stringify({ target, target_ref }));
    expect(seen.toSorted()).toEqual([good, good, nowhere, nowhere].map((one) => JSON.stringify(one)).toSorted()); // prettier-ignore
    expect(JSON.stringify(app.received)).not.toMatch(/Beltrana|Salario/);
    const told = { path: PATH, reason: "relation_target_refused" };
    expect(JSON.parse(said.stdout)).toMatchObject({ ok: true, not_sent: [told, told, told] });
    expect(said.stdout).not.toMatch(/Beltrana|Salario/);
    const line = (await cli(root, ["sync", "--no-wait"], env())).stdout;
    expect(line).toContain(PATH);
    expect(line).not.toMatch(/Beltrana|Salario/);
  });
});
