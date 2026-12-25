// The CLI's batch upload. Consecutive batches of the same `upload_id`, none above a limit; resuming from the local state
// after a batch that failed; restarting when an already uploaded file changed; the file above a limit that is left out;
// the conflict and the incompatible generation.
import { createHash } from "node:crypto";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { FACTS_LIMITS } from "../src/facts.ts";
import { prepareFacts } from "../src/graph/outline.ts";
import { type FakeApp, cli, fakeApp, removeProject, tempProject, TOKEN } from "./helpers.ts";

const hex = (n: number) => n.toString(16).padStart(64, "0");
let app: FakeApp;
const roots: string[] = [];
beforeAll(async () => (app = await fakeApp()));
afterAll(() => app.close());
afterEach(() => {
  app.received.length = 0;
  app.handle(null);
  for (const root of roots.splice(0)) removeProject(root);
});
const project = (files: Record<string, string>) => {
  const root = tempProject(files);
  roots.push(root);
  return root;
};
const env = () => ({ REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN });
const part = (n: number) =>
  app.received[n]!.body.part as { upload_id: string; index: number; last: boolean };
const ok = (body: Record<string, unknown>, generation = 1) => {
  const p = body.part as { upload_id: string; index: number; last: boolean };
  return {
    status: 200,
    body: {
      // only the last batch publishes: the others are answered with the generation the server is at
      generation: p.last ? generation : ((body.base_generation as number | null) ?? 0),
      part: { upload_id: p.upload_id, index: p.index, published: p.last },
      accepted: (body.outlines as unknown[]).length,
      omitted: [],
      conflicts: [],
      cli_update: null,
    },
  };
};
const many = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`dossier/docs/${i}.md`, `# Doc ${i}\n\nTexto ${i}.\n`]),
  );
/** One link per line to distinct anchors: each is a relation declared by the file. */
const links = (n: number) =>
  Array.from({ length: n }, (_, i) => `[r${i}](pequeno.md#a-${i})`).join("\n");
const state = (root: string) =>
  JSON.parse(readFileSync(join(root, "graph/.local/remotra-cli/state.json"), "utf8")) as Record<
    string,
    any
  >;

describe("o envio em lotes", () => {
  it.skipIf(process.platform === "win32")(
    "the links that hide a document from the panel stay in the local state, and nothing of them is sent",
    async () => {
      const root = project({ "dossier/a.md": "# A\n", "documents/b.md": "# B\n", "photo.png": "" });
      symlinkSync(join(root, "documents"), join(root, "dossier/linked"));
      symlinkSync(join(root, "photo.png"), join(root, "dossier/photo.png"));
      await cli(root, ["init"]);
      app.handle((body) => ok(body));
      expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
      expect(state(root).links).toEqual(["dossier/linked"]);
      expect(JSON.stringify(app.received.map(({ body }) => body))).not.toContain("dossier/linked");
      rmSync(join(root, "dossier/linked"));
      await cli(root, ["sync"], env());
      expect(state(root).links).toEqual([]);
    },
  );

  it("1.200 arquivos chegam em três lotes do mesmo upload_id, nenhum acima de um limite, e só o último publica", async () => {
    const root = project(many(1_199));
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(app.received.map((_, n) => [part(n).index, part(n).last])).toEqual([
      [0, false],
      [1, false],
      [2, true],
    ]);
    expect(new Set(app.received.map((_, n) => part(n).upload_id)).size).toBe(1);
    for (const { body } of app.received) {
      expect(
        (body.outlines as unknown[]).length + (body.removed as unknown[]).length,
      ).toBeLessThanOrEqual(FACTS_LIMITS.maxFilesPerBatch);
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(
        FACTS_LIMITS.maxBatchBytes,
      );
    }
    expect(state(root).upload).toBeNull();
  }, 120_000);

  it("um lote que falha no meio não publica, e o sync seguinte retoma do lote seguinte ao último aceito", async () => {
    const root = project(many(1_199));
    await cli(root, ["init"]);
    app.handle((body, n) =>
      n === 1 ? { status: 503, body: { code: "service_unavailable" } } : ok(body),
    );
    const first = await cli(root, ["sync", "--json"], env());
    expect(first.exitCode).toBe(EXIT.contract);
    expect(state(root).upload).toMatchObject({ upload_id: part(0).upload_id, accepted_index: 0 });
    expect(state(root).facts_ref).toBeNull();
    app.received.length = 0;
    app.handle((body) => ok(body));
    const second = await cli(root, ["sync", "--json"], env());
    expect(second.exitCode).toBe(EXIT.ok);
    expect(JSON.parse(second.stdout)).toMatchObject({ resumed_from: 1 });
    expect(app.received.map((_, n) => part(n).index)).toEqual([1, 2]);
    expect(part(0).upload_id).toBe(state(root).facts_ref ? part(1).upload_id : "");
  }, 120_000);

  it("mudar um arquivo já enviado antes de retomar recomeça com outro upload_id", async () => {
    const root = project(many(600));
    await cli(root, ["init"]);
    app.handle((body, n) =>
      n === 1 ? { status: 503, body: { code: "service_unavailable" } } : ok(body),
    );
    await cli(root, ["sync"], env());
    const firstUpload = part(0).upload_id;
    writeFileSync(join(root, "dossier/docs/0.md"), "# Doc 0\n\nMudou.\n");
    app.received.length = 0;
    app.handle((body) => ok(body));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(part(0).index).toBe(0);
    expect(part(0).upload_id).not.toBe(firstUpload);
  }, 120_000);

  it("a file whose removal was already sent and is back before the upload resumes: it starts over, and the file stays", async () => {
    const root = project({ "dossier/kept.md": "# Kept\n", ...many(600) });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    await cli(root, ["sync"], env());
    const back = "dossier/docs/0.md";
    const text = readFileSync(join(root, back), "utf8");
    for (const path of Object.keys(many(600))) rmSync(join(root, path));
    app.received.length = 0;
    app.handle((body, n) =>
      n === 1 ? { status: 503, body: { code: "service_unavailable" } } : ok(body),
    );
    await cli(root, ["sync"], env());
    const firstUpload = part(0).upload_id;
    expect(app.received[0]!.body.removed, "the removal was accepted").toContain(back);
    expect(state(root).upload).toMatchObject({ upload_id: firstUpload, accepted_index: 0 });
    // the same text as the published one: nothing else would ever send it again
    writeFileSync(join(root, back), text);
    app.received.length = 0;
    app.handle((body) => ok(body, 2));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(part(0).index).toBe(0);
    expect(part(0).upload_id).not.toBe(firstUpload);
    expect(app.received.flatMap((r) => r.body.removed)).not.toContain(back);
  }, 120_000);

  it("a list already sent that changed before the upload resumes: it starts over", async () => {
    const root = project({ "dossier/pequeno.md": "# P\n", "dossier/a.md": `# A\n\n${links(4_000)}\n`, "dossier/b.md": `# B\n\n${links(4_000)}\n` }); // prettier-ignore
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    await cli(root, ["sync"], env());
    expect(app.received.length, "the lists take more than one batch").toBeGreaterThan(1);
    app.received.length = 0;
    app.handle((body, n) =>
      n === 1 ? { status: 503, body: { code: "service_unavailable" } } : ok(body),
    );
    await cli(root, ["sync"], env());
    const firstUpload = part(0).upload_id;
    writeFileSync(join(root, "dossier/a.md"), "# A\n");
    app.received.length = 0;
    app.handle((body) => ok(body, 2));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(part(0).index).toBe(0);
    expect(part(0).upload_id).not.toBe(firstUpload);
  }, 120_000);

  it("an upload an earlier CLI left half done starts over, so nothing it sent stays in what this one publishes", async () => {
    const root = project(many(600));
    await cli(root, ["init"]);
    app.handle((body, n) =>
      n === 1 ? { status: 503, body: { code: "service_unavailable" } } : ok(body),
    );
    await cli(root, ["sync"], env());
    const firstUpload = part(0).upload_id;
    const file = join(root, "graph/.local/remotra-cli/state.json");
    const { format: _format, ...upload } = state(root).upload as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...state(root), upload })); // as the 0.3.6 writes it
    app.received.length = 0;
    app.handle((body) => ok(body));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(part(0).index, "from the first batch").toBe(0);
    expect(part(0).upload_id, "another upload").not.toBe(firstUpload);
  }, 120_000);

  it("the first sync after the update sends every file again, once: what an earlier CLI left out of the project comes back", async () => {
    const root = project(many(3));
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    await cli(root, ["sync"], env());
    const paths = () => app.received.flatMap((r) => (r.body.outlines as { path: string }[]).map((o) => o.path)); // prettier-ignore
    const all = paths();
    expect(all.length).toBeGreaterThanOrEqual(3);
    // the state as the 0.3.7 leaves it: the same files, each with the mark of its format. It says that a file is on the
    // server even when an upload cut short lost it there, and nothing else would ever send it again
    const outlines = [...prepareFacts(root).outlines];
    const meta = Object.fromEntries(outlines.map(([path, o]) => [path, createHash("sha256").update(JSON.stringify(["facts/1+xd1+nt1", o.profile, o.role, o.line_count, o.head_end, o.journal_line])).digest("hex")])); // prettier-ignore
    writeFileSync(join(root, "graph/.local/remotra-cli/state.json"), JSON.stringify({ ...state(root), meta })); // prettier-ignore
    app.received.length = 0;
    app.handle((body) => ok(body, 2));
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(paths(), "every file again").toEqual(all);
    expect(app.received[0]!.body.base_generation, "over what the server has").toBe(1);
    app.received.length = 0;
    app.handle((body) => ok(body, 3));
    await cli(root, ["sync"], env());
    expect(paths(), "only once").toEqual([]);
  }, 60_000);

  it("um arquivo com 5.001 unidades fica de fora, com o motivo e o aviso file_over_limit, e os outros chegam", async () => {
    const table = [
      "| ID | Item |",
      "|---|---|",
      ...Array.from(
        { length: 5_001 },
        (_, i) => `| C-${Math.floor(i / 900) + 1}-${(i % 900) + 1} | item |`,
      ),
    ].join("\n");
    const root = project({
      "dossier/grande.md": `# Grande\n\n${table}\n`,
      "dossier/pequeno.md": "# Pequeno\n",
    });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    const result = await cli(root, ["sync", "--json"], { ...env(), LANG: "pt_BR.UTF-8" });
    expect(result.exitCode).toBe(EXIT.ok);
    const body = app.received[0]!.body;
    expect((body.outlines as { path: string }[]).map((o) => o.path)).toEqual([
      "dossier/pequeno.md",
    ]);
    expect(body.warnings).toContainEqual({
      code: "file_over_limit",
      path: "dossier/grande.md",
      key: "units_per_file",
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      omitted: [{ path: "dossier/grande.md", limit: "units_per_file" }],
    });
    expect(JSON.parse(result.stdout).message).toContain("dossier/grande.md");
  }, 120_000);

  // sections without an anchor do not count as a unit (they only come out folded), but weigh on the batch.
  it("um arquivo cujo esboço sozinho passa dos 4.000.000 bytes fica de fora (batch_bytes), e nenhum lote passa do limite", async () => {
    const headings = Array.from({ length: 14_000 }, (_, i) => `## h${i}\n\nTexto da seção ${i}.\n`).join("\n"); // prettier-ignore
    const root = project({
      "dossier/titulos.md": `# Títulos\n\n${headings}`,
      "dossier/pequeno.md": "# Pequeno\n",
    });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    const result = await cli(root, ["sync", "--json"], { ...env(), LANG: "pt_BR.UTF-8" });
    expect(result.exitCode).toBe(EXIT.ok);
    for (const { body } of app.received)
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(
        FACTS_LIMITS.maxBatchBytes,
      );
    const outlines = app.received.flatMap(({ body }) => body.outlines as { path: string }[]);
    expect(outlines.map((o) => o.path)).toEqual(["dossier/pequeno.md"]);
    expect(app.received.at(-1)!.body.warnings).toContainEqual({
      code: "file_over_limit",
      path: "dossier/titulos.md",
      key: "batch_bytes",
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      omitted: [{ path: "dossier/titulos.md", limit: "batch_bytes" }],
    });
    expect(JSON.parse(result.stdout).message).toContain("dossier/titulos.md");
  }, 120_000);

  it("um esboço grande que cabe no limite chega inteiro, sem aviso", async () => {
    const headings = Array.from({ length: 6_000 }, (_, i) => `## h${i}\n\nTexto da seção ${i}.\n`).join("\n"); // prettier-ignore
    const root = project({ "dossier/titulos.md": `# Títulos\n\n${headings}` });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    const result = await cli(root, ["sync", "--json"], env());
    expect(result.exitCode).toBe(EXIT.ok);
    const outlines = app.received.flatMap(({ body }) => body.outlines as { path: string; sections: unknown[] }[]); // prettier-ignore
    expect(outlines.map((o) => o.path)).toEqual(["dossier/titulos.md"]);
    expect(outlines[0]!.sections.length).toBeGreaterThan(6_000);
    expect(JSON.parse(result.stdout)).toMatchObject({ omitted: [] });
  }, 120_000);

  // the review the server would refuse is left out, with a warning, and the upload goes on.
  it("uma revisão com # no id e um registro ilegível ficam de fora com aviso; as válidas chegam e o envio publica", async () => {
    const root = project({ "dossier/brief.md": "# Brief\n" });
    await cli(root, ["init"]);
    const end = (node_id: string) => ({ node_id, digest: `cd1:${hex(7)}`, normalized_digest: null, link_normalized_digest: null, snapshot: false }); // prettier-ignore
    const record = (n: number, target: string) => ({ schema_version: 3, edge_id: hex(n), declared_by: "brief", basis: "full", definition_digest: hex(n + 100), normalization: null, source: end("brief"), target: end(target), context: [], carried_from: null, recorded_at: "2026-12-09T10:00:00Z" }); // prettier-ignore
    const folder = join(root, "graph/records/reviews");
    writeFileSync(join(folder, `${hex(1)}.json`), JSON.stringify(record(1, "file:codebase:src/meu arquivo.ts"))); // prettier-ignore
    writeFileSync(
      join(folder, `${hex(2)}.json`),
      JSON.stringify(record(2, "file:codebase:src/C#.ts")),
    );
    writeFileSync(join(folder, `${hex(3)}.json`), "{");
    app.handle((body) => ok(body));
    const result = await cli(root, ["sync", "--json"], env());
    expect(result.exitCode).toBe(EXIT.ok);
    const reviews = app.received.flatMap(({ body }) => body.reviews as { edge_id: string }[]);
    expect(reviews.map((r) => r.edge_id)).toEqual([hex(1)]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      result: "synced",
      not_sent: [
        { path: `graph/records/reviews/${hex(3)}.json`, reason: "review_unreadable" },
        { path: `graph/records/reviews/${hex(2)}.json`, reason: "review_refused" },
      ],
    });
    const text = await cli(root, ["sync"], { ...env(), LANG: "pt_BR.UTF-8" });
    expect(text.stdout).toContain("2 registro(s) ficaram de fora dos fatos");
  }, 120_000);

  // a file kept where the notes are that is not a note loses its sections on the server: the sync says so, by its path alone
  it("a document in the notes folder that is not a note is named after the upload, with the way out; a folder without one says nothing", async () => {
    const root = project({ "dossier/brief.md": "# Brief\n", "dossier/notes/meeting.md": "---\nid: meeting\n---\n# Ata\n\n## demitir o joao\n" }); // prettier-ignore
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    const text = await cli(root, ["sync"], { ...env(), LANG: "en_US.UTF-8" });
    expect(text.exitCode).toBe(EXIT.ok);
    expect(text.stdout.split("\n"), "the sync names the file").toContain("dossier/notes/meeting.md is not a note, but it is in the notes folder or has the name of one: its sections do not go to Remotra and cannot be cited. Move the file to another folder, with another name if that is the case, and run remotra sync again."); // prettier-ignore
    expect(JSON.stringify(app.received)).not.toContain("demitir");
    expect(JSON.parse((await cli(root, ["sync", "--json"], env())).stdout)).toMatchObject({ result: "synced", not_notes: ["dossier/notes/meeting.md"] }); // prettier-ignore
    rmSync(join(root, "dossier/notes"), { recursive: true });
    const quiet = await cli(root, ["sync"], { ...env(), LANG: "en_US.UTF-8" });
    expect(quiet.stdout).not.toContain("is not a note");
  }, 120_000);

  // limit on the facts: up to 5,000 relations declared per file
  it("um arquivo com 5.000 relações declaradas chega inteiro", async () => {
    const root = project({
      "dossier/grande.md": `# Grande\n\n${links(5_000)}\n`,
      "dossier/pequeno.md": "# Pequeno\n",
    });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    const result = await cli(root, ["sync", "--json"], env());
    expect(result.exitCode).toBe(EXIT.ok);
    const outlines = app.received.flatMap(({ body }) =>
      (body.outlines as { path: string }[]).map((o) => o.path),
    );
    expect(outlines).toContain("dossier/grande.md");
    const declared = app.received.flatMap(({ body }) =>
      (body.relations as { type: string }[]).filter((r) => r.type === "references"),
    );
    expect(declared).toHaveLength(5_000);
    expect(JSON.parse(result.stdout).omitted).toEqual([]);
  }, 120_000);

  it("um arquivo com 5.001 relações declaradas fica de fora, com o motivo e o aviso file_over_limit, e os outros chegam", async () => {
    const root = project({
      "dossier/grande.md": `# Grande\n\n${links(5_001)}\n`,
      "dossier/pequeno.md": "# Pequeno\n",
    });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    const result = await cli(root, ["sync", "--json"], { ...env(), LANG: "pt_BR.UTF-8" });
    expect(result.exitCode).toBe(EXIT.ok);
    const body = app.received[0]!.body;
    expect((body.outlines as { path: string }[]).map((o) => o.path)).toEqual([
      "dossier/pequeno.md",
    ]);
    expect(body.warnings).toContainEqual({
      code: "file_over_limit",
      path: "dossier/grande.md",
      key: "relations_per_file",
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      omitted: [{ path: "dossier/grande.md", limit: "relations_per_file" }],
    });
    expect(JSON.parse(result.stdout).message).toContain("dossier/grande.md");
  }, 120_000);

  it("um conflito manda de novo a partir do digest do servidor, e a geração incompatível manda tudo de novo", async () => {
    const root = project({ "dossier/a.md": "# A\n", "dossier/b.md": "# B\n" });
    await cli(root, ["init"]);
    app.handle((body) => ok(body));
    await cli(root, ["sync"], env());
    writeFileSync(join(root, "dossier/a.md"), "# A mudou\n");
    app.received.length = 0;
    app.handle((body, n) =>
      n === 0
        ? {
            status: 200,
            body: {
              generation: 5,
              part: { upload_id: "x", index: 0, published: false },
              accepted: 0,
              omitted: [],
              conflicts: [{ path: "dossier/b.md", current_digest: "cd1:servidor" }],
              cli_update: null,
            },
          }
        : ok(body, 6),
    );
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(app.received[1]!.body.base_generation).toBe(5);
    expect((app.received[1]!.body.outlines as { path: string }[]).map((o) => o.path)).toEqual([
      "dossier/a.md",
      "dossier/b.md",
    ]);
    app.received.length = 0;
    app.handle((body, n) =>
      n === 0 ? { status: 409, body: { code: "generation_incompatible" } } : ok(body, 1),
    );
    writeFileSync(join(root, "dossier/b.md"), "# B mudou\n");
    expect((await cli(root, ["sync"], env())).exitCode).toBe(EXIT.ok);
    expect(app.received[1]!.body.base_generation).toBeNull();
    expect((app.received[1]!.body.outlines as unknown[]).length).toBe(2);
  });
});
