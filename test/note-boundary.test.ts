// Nothing taken from the body of a note leaves this
// machine. The marker is planted in every construct the outline reads (the anchors in their two forms, the headings, the
// rows, the items, the criteria and the tasks, the links, the repeated keys, the journal, the parts) and in the header
// fields the spec does not list; the facts of the note keep its path, id, digests, state, «when» and declared relations.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planBatches, type PublishedFacts } from "../src/facts.ts";
import { prepareFacts } from "../src/graph/outline.ts";

const PLANTED = "plantado7f3a";
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-note-boundary-"));
  mkdirSync(join(root, "graph", "profiles"), { recursive: true });
  put("graph/project.json", JSON.stringify({ schema_version: 2, project_id: "a3000000-0000-4000-8000-0000000000a3", roots: { dossier: "dossier" } })); // prettier-ignore
  put("dossier/app-docs/idea/brief.md", "---\nid: brief\n---\n# Brief\n\n<!-- anchor: features -->\n## Features\n\nListas.\n"); // prettier-ignore
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const NOTE = "dossier/notes/note-20261222-1.md";
const ABOUT = "    - {key: about-brief-features, type: references, target: {artifact: {id: brief}, selector: {kind: anchor, value: features}}}"; // prettier-ignore
const noteText = (body: string, relations: string[] = [ABOUT], extra: string[] = []) =>
  ["---", "graph:", "  schema_version: 1", "  id: note-20261222-1", "  kind: note", "  authority: descriptive", "  lifecycle: active", '  note: {state: open, when: design, origin: "conversation 2026-12-22"}', ...extra, "  relations:", ...relations, "---", "# Title", "", body, ""].join("\n"); // prettier-ignore

const sent = (previous: PublishedFacts | null = null) =>
  JSON.stringify(planBatches(prepareFacts(root), previous).batches);

/** Each construct the outline, the relations and the warnings read, with the marker where they would take it from. */
const CONSTRUCTS: Record<string, string> = {
  "a comment anchor": `<!-- anchor: ${PLANTED} -->\n## Assunto\n\ntexto`,
  "an <a id> anchor": `<a id="${PLANTED}"></a>\n\ntexto`,
  "an anchor with no heading": `texto\n\n<!-- anchor: ${PLANTED} -->\n\nmais`,
  "a repeated anchor": `<!-- anchor: ${PLANTED} -->\n## A\n\na\n\n<!-- anchor: ${PLANTED} -->\n## B\n\nb`,
  "a heading": `## ${PLANTED}\n\ntexto`,
  "a heading with a code": `## C-${PLANTED} titulo\n\ntexto`,
  "a table row": `| ID | O que |\n|---|---|\n| JOAO-${PLANTED} | demitir |`,
  "a repeated table row": `| ID | O que |\n|---|---|\n| JO-${PLANTED} | a |\n\n| ID | O que |\n|---|---|\n| JO-${PLANTED} | b |`,
  "a list item with a code": `- **AC-${PLANTED}:** x`,
  "a criterion": `<!-- graph:criteria -->\n- **AC-${PLANTED}:** x`,
  "a task": `<!-- graph:tasks -->\n- [ ] **T-${PLANTED}** x`,
  "a link target": `[a](../${PLANTED}.md)`,
  "a link fragment": `[a](../app-docs/idea/brief.md#${PLANTED})`,
  "a reference link": `[a][r]\n\n[r]: ../app-docs/idea/${PLANTED}.md`,
  "an image": `![a](../${PLANTED}.png)`,
  "an outside address": `<https://example.com/${PLANTED}> e [m](mailto:${PLANTED}@example.com)`,
  "a journal": `<!-- graph:journal -->\n## ${PLANTED}\n\n<!-- anchor: j-${PLANTED} -->\n\ntexto`,
};

describe("AC-04: nothing from the body of a note reaches the facts", () => {
  it.each(Object.entries(CONSTRUCTS))("%s", (_name, body) => {
    put(NOTE, noteText(body));
    const facts = prepareFacts(root);
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
    const note = facts.outlines.get(NOTE)!;
    expect([note.sections, note.codes]).toEqual([[], []]);
    // what the spec lists still goes
    expect(note).toMatchObject({ document_id: "note-20261222-1", profile: { type: "note" }, note: { state: "open", when: "design" } }); // prettier-ignore
    expect(facts.relations.filter((r) => r.declared_by === "note-20261222-1").map((r) => [r.type, r.target])).toEqual([["references", "brief#features"]]); // prettier-ignore
  });

  it("the same constructs in another document keep leaving as before: the rule is the note's alone", () => {
    put("dossier/app-docs/idea/other.md", `---\nid: other\n---\n# Other\n\n${CONSTRUCTS["a comment anchor"]}\n\n${CONSTRUCTS["a link target"]}\n`); // prettier-ignore
    const text = sent();
    expect(text).toContain(`"anchor":"${PLANTED}"`);
    expect(text).toContain(`${PLANTED}.md`);
  });

  it("the header fields the spec does not list do not leave either", () => {
    put(
      NOTE,
      noteText(
        `<!-- anchor: ${PLANTED} -->\n## A\n\ntexto`,
        [
          ABOUT,
          `    - {key: k1, type: references, target: {artifact: {external_uri: "https://example.com/${PLANTED}"}}}`,
          `    - {key: k2, type: references, target: {artifact: {self: true}, selector: {kind: anchor, value: ${PLANTED}}}}`,
          `    - {key: k3, type: references, source_selector: {kind: anchor, value: ${PLANTED}}, target: {artifact: {id: brief}}}`,
        ],
        [`  execution: {evidence_refs: [{key: ev-${PLANTED}, criteria: [AC-${PLANTED}]}]}`],
      ).replace("---\ngraph:", `---\nparts: [${PLANTED}.md]\ngraph:`),
    );
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
  });

  // Fields nobody had listed; the walk of every field is in the workspace test of the contract
  it("a name inside a note does not leave in its own target, in its «when», nor in what the header writes beside a target", () => {
    put(
      NOTE,
      noteText(`<!-- anchor: ${PLANTED} -->\n## A\n\ntexto`, [
        ABOUT,
        `    - {key: k1, type: references, target: {artifact: {id: note-20261222-1}, selector: {kind: anchor, value: ${PLANTED}}}}`,
        `    - {key: k2, type: references, target: {artifact: {path: ${NOTE}}, selector: {kind: anchor, value: ${PLANTED}}}}`,
        `    - {key: k3, type: references, target: {artifact: {id: note-20261222-9}, selector: {kind: anchor, value: ${PLANTED}}}}`,
        `    - {key: k4, type: references, target: {artifact: {id: brief, comment: ${PLANTED}}, why: ${PLANTED}}}`,
        `    - {key: k5, type: references, target: {artifact: {id: "o ${PLANTED} amanhã"}}}`,
        `    - {key: k6, type: references, target: {artifact: {id: brief}, selector: {kind: ${PLANTED}, value: x}}}`,
      ]).replace("when: design", `when: "note-20261222-1#${PLANTED}"`),
    );
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
    const facts = prepareFacts(root);
    expect(facts.outlines.get(NOTE)!.note).toEqual({ state: "open", when: null });
    expect(facts.relations.filter((r) => r.declared_by === "note-20261222-1").map((r) => [r.target, r.target_ref]).toSorted()).toEqual([
      ["brief#features", { artifact: { id: "brief" }, selector: { kind: "anchor", value: "features" } }],
      ["brief", { artifact: { id: "brief" } }],
    ]); // prettier-ignore
  });

  it("the word a note file gives as its kind does not leave", () => {
    put(NOTE, noteText("texto").replace("kind: note", "kind: demitir_joao"));
    put("dossier/notes/ata.md", "---\ngraph:\n  id: ata\n  kind: demitir_joao\n---\n# T\n");
    expect(sent()).not.toContain("demitir_joao");
  });

  it("a part goes again without its text when its document becomes a note, though the part did not change", () => {
    const main = (kind: string) => put("dossier/app-docs/x.md", `---\nparts: [y.md]\ngraph:\n  schema_version: 1\n  id: X\n  kind: ${kind}\n---\n# X\n`); // prettier-ignore
    main("document");
    put("dossier/app-docs/y.md", `---\nparent: x.md\n---\n## ${PLANTED}\n`);
    const plan = planBatches(prepareFacts(root), null);
    expect(JSON.stringify(plan.batches), "an ordinary document until then").toContain(PLANTED);
    main("note");
    const after = planBatches(prepareFacts(root), { generation: 1, files: plan.files, meta: plan.meta }); // prettier-ignore
    const again = after.batches.flat().flatMap((i) => ("outlines" in i ? [i["outlines"] as { path: string; sections: unknown[] }] : [])); // prettier-ignore
    expect(again.map((o) => [o.path, o.sections]), "AC-04: the stored sections are replaced").toEqual([["dossier/app-docs/x.md", []], ["dossier/app-docs/y.md", []]]); // prettier-ignore
  });

  it("a link from another document to a heading of a note does not bring the note's anchor back", () => {
    put(NOTE, noteText(`<!-- anchor: ${PLANTED} -->\n## Assunto\n\ntexto`));
    put("dossier/app-docs/idea/other.md", "---\nid: other\n---\n# Other\n\n[a](../../notes/note-20261222-1.md#assunto)\n"); // prettier-ignore
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
  });

  it.each([
    ["cut before the end of the header", (t: string) => t.replace("\n---\n# ", "\n# ")],
    ["with a header that is not YAML", (t: string) => t.replace("  note: {", "  note: {{")],
    ["without its header", (t: string) => t.slice(t.indexOf("# Title"))],
    ["with another kind", (t: string) => t.replace("kind: note", "kind: nota")],
  ])("a note file %s is still a note: no heading nor anchor of it leaves", (_name, broken) => {
    put(NOTE, broken(noteText(`<!-- anchor: ${PLANTED} -->\n## ${PLANTED} b\n\n## Demitir ${PLANTED}\n\n${CONSTRUCTS["a link target"]}`))); // prettier-ignore
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
  });

  it("a broken note moved out of the folder is still a note by its name", () => {
    put("dossier/app-docs/old/note-20261222-9.md", `# T\n\n## ${PLANTED}\n`);
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
  });

  it("a broken file of the notes folder with another name is a note too", () => {
    put("dossier/notes/reuniao.md", `# T\n\n## ${PLANTED}\n`);
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
  });

  it("a part of a note, wherever it is, follows the rule of the note", () => {
    put(NOTE, noteText("texto").replace("---\ngraph:", "---\nparts: [../app-docs/idea/part.md]\ngraph:")); // prettier-ignore
    put("dossier/app-docs/idea/part.md", `---\nparent: ../../notes/note-20261222-1.md\n---\n## ${PLANTED}\n\n${CONSTRUCTS["a table row"]}\n`); // prettier-ignore
    expect(sent().includes(PLANTED), "AC-04: the marker left the machine").toBe(false);
  });

  it("the parts a note lists do not leave", () => {
    put(NOTE, noteText("texto").replace("---\ngraph:", "---\nparts: [part.md]\ngraph:"));
    put("dossier/notes/part.md", "---\nparent: note-20261222-1.md\n---\ntexto\n");
    const outlines = prepareFacts(root).outlines;
    expect([NOTE, "dossier/notes/part.md"].map((p) => outlines.get(p)!.cohesive), "no part listed").toEqual([null, null]); // prettier-ignore
  });

  it("after the update, the first sync sends every outline again, so what an earlier CLI stored is replaced", () => {
    put(NOTE, noteText("texto"));
    const facts = prepareFacts(root);
    const plan = planBatches(facts, null);
    const now: PublishedFacts = { generation: 1, files: plan.files, meta: plan.meta };
    expect(planBatches(facts, now).outlines).toBe(0);
    // the keys the 0.3.6 stored for the same files
    const meta = {
      "dossier/app-docs/idea/brief.md":
        "52088f97a827230542b8e47cc83cc08c4432e6b43e2e51f86df19371cda6f543",
      "dossier/notes/note-20261222-1.md":
        "d0bad872f034bcc92db496f06d236fa19bb234c012f7350c529832f29a36098b",
    };
    const before: PublishedFacts = { generation: 1, files: plan.files, meta };
    expect(planBatches(facts, before).outlines, "the note goes again").toBe(plan.outlines);
  });
});
