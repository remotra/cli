// The transcript of the person's words: what they said goes nowhere, not even folded into a name. Of the file go its path,
// its digests and its counts; a link from another document to one of its passages stays on this machine, and one to the
// whole file goes. The marks are planted where the outline, the relations, the reviews and the warnings read from.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planBatches } from "../src/facts.ts";
import { prepareFacts } from "../src/graph/outline.ts";
import { isTranscriptPath } from "../src/note-form.ts";
import { writeProfiles } from "./helpers.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-transcript-"));
  writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: "p" }));
  writeProfiles(root);
  put("dossier/guitar-docs/idea/guitar-brief.md", "---\nid: brief\n---\n# Brief\n\n<!-- anchor: goal -->\n## Goal\n\nText.\n"); // prettier-ignore
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const sent = () => JSON.stringify(planBatches(prepareFacts(root), null).batches).toLowerCase();

const PLACE = "dossier/guitar-docs/idea/transcript/author-transcript.md";
const SAID = `# T

## 1 · 2026-11-18

Hello

## O sócio Paulo sai em março

See [the contract](https://example.com/contrato-paulo) and [this](../guitar-brief.md#o-segredo) and [that](../guitar-brief.md).

<!-- anchor: a-segredo -->
## Another

- **C-01:** value

| ID | What |
|---|---|
| SL-3 | y |
| SL-3 | z |
`;
const MARKS = ["paulo", "segredo", "c-01", "sl-3", "2026-11-18"];
const marksIn = (text: string) => MARKS.filter((mark) => text.includes(mark));

const to = (what: string) => `[x](transcript/author-transcript.md${what})`;
const hex = (n: number) => n.toString(16).padStart(64, "0");
/** Another document, with one declared relation to this id and, when it is given, to a passage of it. */
const declaring = (id: string, passage?: string) => {
  const selector = passage === undefined ? "" : `, selector: {kind: anchor, value: ${passage}}`;
  put("dossier/guitar-docs/idea/other.md", `---\ngraph:\n  schema_version: 1\n  id: other\n  kind: foundation\n  relations:\n    - {key: said, type: references, target: {artifact: {id: ${id}}${selector}}}\n---\n# Other\n`); // prettier-ignore
};

describe("the transcript of the person's words", () => {
  it("planted in another document the marks do go: the test sees what it looks for", () => {
    put("dossier/guitar-docs/idea/other.md", SAID.replaceAll("](../", "]("));
    expect(marksIn(sent())).toEqual(MARKS);
  });

  it.each([
    ["in its folder", PLACE, SAID],
    [
      "in the same folder with other capitals",
      "dossier/guitar-docs/idea/Transcript/interview.md",
      SAID,
    ],
    ["under another name", "dossier/guitar-docs/idea/transcript/2026/interview.md", SAID],
    ["in the older place", "dossier/guitar-docs/idea/author-transcript.md", SAID],
    ["in the oldest place", "dossier/guitar-docs/idea/fala-do-autor.md", SAID],
    ["a part of it, split by hand", "dossier/guitar-docs/idea/author-transcript-part-2.md", `---\npart_of: author-transcript.md\n---\n${SAID}`], // prettier-ignore
    ["a second one", "dossier/guitar-docs/idea/author-transcript-2.md", SAID],
    ["in a folder with its name", "dossier/guitar-docs/idea/Author-Transcript/002.md", SAID],
    ["with an id in its header", PLACE, `---\nid: speech\nstatus: approved\n---\n${SAID}`],
  ])("%s: only its path, its digests and its counts go", (_name, path, text) => {
    put(path, text);
    expect(marksIn(sent())).toEqual([]);
    const facts = prepareFacts(root);
    const outline = facts.outlines.get(path)!;
    expect(outline).toMatchObject({ path, frontmatter: {}, sections: [], codes: [], cohesive: null, profile: { type: "document", class: null } }); // prettier-ignore
    expect([outline.digest, outline.normalized_digest]).toEqual([expect.stringMatching(/^cd1:/), expect.stringMatching(/^cd2:/)]); // prettier-ignore
    expect(outline.words_total).toBeGreaterThan(20);
    expect(facts.relations).toEqual([]);
    expect(facts.warnings.filter((w) => w.path === path)).toEqual([]);
    // it is no note either, and nobody is asked to move it
    expect(facts.not_notes).toEqual([]);
  });

  it("a link to one of its passages stays here, with its review; one to the whole file goes", () => {
    put(PLACE, SAID);
    put("dossier/guitar-docs/idea/other.md", `---\nid: other\n---\n# Other\n\n${to("#o-socio-paulo-sai-em-marco")}\n\n${to("#a-segredo")}\n`); // prettier-ignore
    expect(marksIn(sent())).toEqual([]);
    expect(prepareFacts(root).relations).toEqual([]);
    put("dossier/guitar-docs/idea/other.md", `---\nid: other\n---\n# Other\n\n${to("")}\n`);
    expect(prepareFacts(root).relations).toHaveLength(1);
  });

  it("one with an id in its header: a relation to a passage by that id stays here, and one to the whole goes", () => {
    put(PLACE, `---\nid: speech\n---\n${SAID}`);
    declaring("speech", "a-segredo");
    expect(marksIn(sent())).toEqual([]);
    expect(prepareFacts(root).relations).toEqual([]);
    declaring("speech");
    expect(prepareFacts(root).relations).toHaveLength(1);
  });

  it("a passage of a transcript that is no longer there stays here too", () => {
    put("dossier/guitar-docs/idea/other.md", "---\nid: other\n---\n# Other\n\n[x](transcript/author-transcript.md#o-socio-paulo)\n"); // prettier-ignore
    expect(marksIn(sent())).toEqual([]);
  });

  it("a review that points inside it, or that a relation kept here left alone, does not say the passage", () => {
    put(PLACE, SAID);
    put("dossier/guitar-docs/idea/other.md", "---\nid: other\n---\n# Other\n\n[x](transcript/author-transcript.md#a-segredo)\n"); // prettier-ignore
    const end = (node_id: string) => ({ node_id, digest: `cd1:${hex(7)}`, normalized_digest: `cd2:${hex(7)}`, link_normalized_digest: null, snapshot: false }); // prettier-ignore
    const record = { schema_version: 3, edge_id: hex(1), declared_by: "other", basis: "full", definition_digest: hex(2), normalization: "cd2-md-v2", source: end("other"), target: end(`file:dossier:${PLACE}#a-segredo`), context: [end(`file:dossier:${PLACE}#o-socio-paulo`)], carried_from: null, recorded_at: "2026-12-09T10:00:00Z", revision: 1, actor: { kind: "agent", name: "a" }, reason: "Read." }; // prettier-ignore
    put(`graph/records/reviews/${hex(1)}.json`, JSON.stringify(record));
    expect(marksIn(sent())).toEqual([]);
    // the link is not sent, and neither is its record, whether it names the passage or the whole file
    expect(prepareFacts(root).reviews).toEqual([]);
    put(`graph/records/reviews/${hex(1)}.json`, JSON.stringify({ ...record, target: end(`file:dossier:${PLACE}`), context: [] })); // prettier-ignore
    expect(prepareFacts(root).reviews).toEqual([]);
  });
});

describe("where a transcript is", () => {
  it.each([
    PLACE,
    PLACE.toUpperCase().replace("DOSSIER/", "dossier/"),
    "dossier/x/y-docs/idea/transcript/a.txt",
    "dossier/author-transcript.md",
  ])(
    // prettier-ignore
    "%s is one",
    (path) => expect(isTranscriptPath(path, "dossier")).toBe(true),
  );
  it.each([
    "dossier/guitar-docs/idea/transcripts.md",
    "dossier/guitar-docs/idea/guitar-brief.md",
    "dossier/guitar-docs/research/transcript/interview.md",
    "codebase/idea/transcript/a.md",
    "dossier/guitar-docs/idea/my-author-transcript-notes.md",
    "dossier/guitar-docs/idea/author-transcripts.md",
  ])(
    // prettier-ignore
    "%s is not",
    (path) => expect(isTranscriptPath(path, "dossier")).toBe(false),
  );
});
