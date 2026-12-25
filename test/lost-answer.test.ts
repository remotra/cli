// An upload whose answer does not arrive. The server here keeps what it is sent by the rules of the real one: a batch
// after the first needs the latest generation as its base, only the last one publishes, and it answers the others with
// the generation it is at. One batch alone may come over an earlier base: a file that changed since and is not the same is a
// conflict, and nothing is published. What counts is what it is left with, next to what the folder has.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type FakeApp, cli, fakeApp, removeProject, tempProject, TOKEN } from "./helpers.ts";

let app: FakeApp;
const roots: string[] = [];
beforeAll(async () => (app = await fakeApp()));
afterAll(() => app.close());
afterEach(() => {
  app.received.length = 0;
  app.handle(null);
  for (const root of roots.splice(0)) removeProject(root);
});

interface Part {
  readonly upload_id: string;
  readonly index: number;
  readonly last: boolean;
}
const never = (_part: Part): boolean => false;
const refuse = (code: string) => ({ status: 409, body: { code } });
interface Upload {
  readonly id: string;
  readonly base: number;
  last: number;
  /** The digest of each file, or `null` for a removed one. */
  readonly files: Map<string, string | null>;
}
/** The files of a copy, the generation each one changed at, and the generation of the copy. */
class Kept {
  generation = 0;
  readonly files = new Map<string, string>();
  readonly #since = new Map<string, number>();
  /** The files that changed after the base of the upload and are not what it brings. */
  conflicts(upload: Upload) {
    return [...upload.files]
      .filter(
        ([path, digest]) =>
          this.files.has(path) &&
          this.#since.get(path)! > upload.base &&
          this.files.get(path) !== digest,
      ) // prettier-ignore
      .map(([path]) => ({ path, current_digest: this.files.get(path) }));
  }
  publish(upload: Upload): void {
    this.generation += 1;
    for (const [path, digest] of upload.files) {
      this.#since.set(path, this.generation);
      if (digest === null) this.files.delete(path);
      else this.files.set(path, digest);
    }
  }
}
/** A server that keeps the files of one copy; `cut` says which answers never arrive. */
function server() {
  const kept = new Kept();
  let upload: Upload | null = null;
  let cut: (part: Part) => boolean = never;
  app.handle((body) => {
    const part = body.part as Part;
    const base = (body.base_generation as number | null) ?? 0;
    if (base > kept.generation) return refuse("generation_incompatible");
    if (part.index === 0) upload = { id: part.upload_id, base, last: 0, files: new Map() };
    else if (upload?.id !== part.upload_id || base !== kept.generation || part.index > upload.last + 1) { upload = null; return refuse("stale"); } // prettier-ignore
    upload.last = part.index;
    for (const path of body.removed as string[]) upload.files.set(path, null);
    for (const o of body.outlines as { path: string; digest: string }[]) upload.files.set(o.path, o.digest); // prettier-ignore
    const conflicts = part.last ? kept.conflicts(upload) : [];
    const published = part.last && !conflicts.length;
    if (published) kept.publish(upload);
    if (part.last) upload = null;
    if (cut(part)) return { status: 0, body: null };
    const answer = { generation: kept.generation, part: { upload_id: part.upload_id, index: part.index, published }, accepted: 0, omitted: [], conflicts, cli_update: null }; // prettier-ignore
    return { status: 200, body: answer };
  });
  return {
    kept,
    lose(which: (part: Part) => boolean) {
      cut = which;
    },
  };
}

const doc = (n: number) => `dossier/docs/${n}.md`;
const text = (n: number, more = "") => `# Doc ${n}\n\nText ${n}.${more}\n`;
/** Documents 0 to `n - 1`: 500 of them fill a batch. */
async function project(n: number): Promise<string> {
  const root = tempProject(Object.fromEntries(Array.from({ length: n }, (_, i) => [doc(i), text(i)]))); // prettier-ignore
  roots.push(root);
  await cli(root, ["init"]);
  return root;
}
const write = (root: string, n: number, more = "") => writeFileSync(join(root, doc(n)), text(n, more)); // prettier-ignore
const file = (root: string) => join(root, "graph/.local/remotra-cli/state.json");
const state = (root: string) => JSON.parse(readFileSync(file(root), "utf8")) as Record<string, any>;
const remotra = async (root: string, ...args: string[]) =>
  JSON.parse((await cli(root, [...args, "--json"], { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN })).stdout) as Record<string, unknown>; // prettier-ignore

/** The server has the files of the folder and no other, and the CLI is at its generation. */
async function expectWhole(root: string, at: ReturnType<typeof server>): Promise<void> {
  expect(state(root).facts_ref.generation).toBe(at.kept.generation);
  expect([...at.kept.files].toSorted(), "the server has the folder").toEqual(
    Object.entries(state(root).files).toSorted(),
  );
}

describe("an upload whose answer is lost", () => {
  it("the last answer of several batches: the CLI does not say it was published, and the next sync ends well", async () => {
    const root = await project(700);
    const at = server();
    at.lose((part) => part.last);
    expect(await remotra(root, "sync")).toMatchObject({ result: "offline" });
    expect(at.kept.generation).toBe(1);
    expect(state(root).facts_ref).toBeNull();
    // two new documents of the lost upload go away, one of each batch, and another changes
    rmSync(join(root, doc(10)));
    rmSync(join(root, doc(699)));
    write(root, 1, " Second.");
    at.lose(never);
    expect(await remotra(root, "sync")).toMatchObject({ result: "synced" });
    expect(at.kept.files.has(doc(10)), "of the first batch").toBe(false);
    expect(at.kept.files.has(doc(699)), "of the last one").toBe(false);
    await expectWhole(root, at);
    expect(state(root)).not.toHaveProperty("unconfirmed");
  }, 120_000);

  it.each([5, 700])(
    "a text put back as it was before the lost upload goes again, and what that upload removed comes back (%i files)",
    async (n) => {
      const root = await project(n);
      const at = server();
      await remotra(root, "sync");
      for (let i = 0; i < n; i += 1) write(root, i, " Second.");
      rmSync(join(root, doc(2)));
      write(root, 9_000);
      at.lose((part) => part.last);
      expect(await remotra(root, "sync")).toMatchObject({ result: "offline" });
      for (let i = 0; i < n; i += 1) write(root, i);
      rmSync(join(root, doc(9_000)));
      expect(await remotra(root, "sync", "--last"), "it does not know").toMatchObject({
        ok: false,
      });
      at.lose(never);
      expect(await remotra(root, "sync")).toMatchObject({ result: "synced" });
      await expectWhole(root, at);
      expect(at.kept.files.size).toBe(n);
      expect(await remotra(root, "sync", "--last"), "and now it does").toMatchObject({ ok: true });
    },
    120_000,
  );

  it("files removed in a batch before the last, and back as they were: they go again", async () => {
    const root = await project(700);
    const at = server();
    await remotra(root, "sync");
    for (let i = 0; i < 600; i += 1) rmSync(join(root, doc(i)));
    app.received.length = 0;
    at.lose((part) => part.last);
    expect(await remotra(root, "sync")).toMatchObject({ result: "offline" });
    expect(app.received[0]!.body.removed, "the first batch has only removals").toHaveLength(500);
    expect(at.kept.files.size).toBe(100);
    for (let i = 0; i < 600; i += 1) write(root, i);
    at.lose(never);
    expect(await remotra(root, "sync")).toMatchObject({ result: "synced" });
    expect(at.kept.files.size, "the server has them all").toBe(700);
    await expectWhole(root, at);
  }, 120_000);

  it("a clear refusal of the last batch published nothing: sync --last still gives the reference", async () => {
    const root = await project(5);
    server();
    await remotra(root, "sync");
    app.handle(() => ({ status: 409, body: { code: "project_paused" } }));
    expect(await remotra(root, "sync")).toMatchObject({ ok: false });
    expect(await remotra(root, "sync", "--last")).toMatchObject({ ok: true, facts_ref: { generation: 1 } }); // prettier-ignore
    // an error of the network in between, with no word of the server, says nothing of what it did
    app.handle(() => ({ status: 502, body: {} }));
    expect(await remotra(root, "sync")).toMatchObject({ ok: false });
    expect(await remotra(root, "sync", "--last")).toMatchObject({ ok: false });
    // and the refusal that comes after it does not make the earlier answer known
    app.handle(() => ({ status: 409, body: { code: "project_paused" } }));
    expect(await remotra(root, "sync")).toMatchObject({ ok: false });
    expect(await remotra(root, "sync", "--last")).toMatchObject({ ok: false });
  }, 120_000);

  it("a copy an earlier CLI left behind, with no trace of the lost upload: everything goes again from where the server is", async () => {
    const root = await project(700);
    const at = server();
    await remotra(root, "sync");
    const before = state(root);
    for (let i = 0; i < 700; i += 1) write(root, i, " Second.");
    at.lose((part) => part.last);
    await remotra(root, "sync");
    writeFileSync(file(root), JSON.stringify({ ...before, upload: null }));
    write(root, 4);
    at.lose(never);
    expect(await remotra(root, "sync")).toMatchObject({ result: "synced" });
    expect(at.kept.generation).toBe(3);
    await expectWhole(root, at);
  }, 120_000);

  it.each([
    ["0.3.6", undefined],
    ["0.3.7", "facts/1+xd1+nt1"],
  ])(
    "what %s had sent of the lost upload and is no longer in the folder leaves the server",
    async (_cli, format) => {
      const root = await project(700);
      const at = server();
      at.lose((part) => part.last);
      await remotra(root, "sync");
      const { unconfirmed: _, ...kept } = state(root);
      const { format: _f, removed: _r, lists: _l, ...rest } = kept.upload;
      const upload = { ...rest, ...(format ? { format } : {}) };
      writeFileSync(file(root), JSON.stringify({ ...kept, upload }));
      const gone = Object.keys(upload.sent)[0]!;
      rmSync(join(root, gone));
      at.lose(never);
      expect(await remotra(root, "sync")).toMatchObject({ result: "synced" });
      expect(at.kept.files.has(gone)).toBe(false);
      await expectWhole(root, at);
    },
    120_000,
  );

  it("a middle answer: nothing was published, and the next sync goes on from the batch that got none", async () => {
    const root = await project(1_100);
    const at = server();
    at.lose((part) => part.index === 1);
    expect(await remotra(root, "sync")).toMatchObject({ result: "offline" });
    expect(at.kept.generation).toBe(0);
    at.lose(never);
    expect(await remotra(root, "sync")).toMatchObject({ result: "synced", resumed_from: 1 });
    await expectWhole(root, at);
  }, 120_000);

  it("the answer lost again and again: each sync ends or stays where it was, and the one that is answered puts all right", async () => {
    const root = await project(700);
    const at = server();
    at.lose((part) => part.last);
    for (let i = 0; i < 3; i += 1) {
      write(root, 10_000 + i);
      expect(await remotra(root, "sync")).toMatchObject({ result: "offline" });
      rmSync(join(root, doc(10_000 + i)));
    }
    at.lose(never);
    expect(await remotra(root, "sync")).toMatchObject({ result: "synced" });
    await expectWhole(root, at);
    expect(at.kept.files.size).toBe(700);
  }, 120_000);
});
