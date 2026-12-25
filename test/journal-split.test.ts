// A journal split by date (engine 2.8.0): a part of a split document that opens with the journal marker followed by text
// is journal to its end, so it adds nothing to the document's digest and its codes are no task. The digests and the
// units written here are the source engine's, given by it for these same files.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "../src/graph/markdown.ts";
import { prepareFacts } from "../src/graph/outline.ts";
import { PROJECT_ID } from "./helpers.ts";

const SPEC =
  "---\ngraph:\n  schema_version: 1\n  id: SPEC-A\n  kind: spec\n  authority: normative\n  lifecycle: active\n" +
  "parts: [a-journal.md, a-journal-2.md]\n---\n# SPEC-A\n\n## Criteria\n\n<!-- graph:criteria -->\n" +
  "- **AC-01:** it works.\n\n## Tasks\n\n<!-- graph:tasks -->\n- [x] **T-01** One. (AC-01)\n- [ ] **T-02** Two. (AC-01)\n";
const PART = "---\nparent: a.md\n---\n";
const FIRST = `${PART}<!-- graph:journal -->\n## Journal\n\n- day one.\n`;

/** The second part of the journal, without its frontmatter; the document's `cd1`, `cd2` and `cdl`; the units of the document. */
const ENGINE: [name: string, day: string, digest: string, normalized: string, link: string, units: string][] = [
  ["by date", "<!-- graph:journal -->\n\n**Day two**, in its own file.\n\n## What was done\n\n- **T-02** half done.\n", "cd1:8dc64a3e794d1550f821e1c0a7c8d1799f9b2d6b7d2ee1798da0722fc3fd601b", "cd2:bde66e7d5d3740c38874ed26f38edb9dacedfa1cc6a9f7a09a4ca348c3064ba7", "cdl:789909f8f5c530d09ccb6a4a03b3b6526f633a3c54bb168fb70bb3f84ed096bb", "AC-01 T-01 T-02"],
  ["by date, one more line", "<!-- graph:journal -->\n\n**Day two**, in its own file.\n\n## What was done\n\n- **T-02** half done.\n- one more line.\n", "cd1:8dc64a3e794d1550f821e1c0a7c8d1799f9b2d6b7d2ee1798da0722fc3fd601b", "cd2:bde66e7d5d3740c38874ed26f38edb9dacedfa1cc6a9f7a09a4ca348c3064ba7", "cdl:789909f8f5c530d09ccb6a4a03b3b6526f633a3c54bb168fb70bb3f84ed096bb", "AC-01 T-01 T-02"],
  ["blank lines first", "\n\n<!-- graph:journal -->\n**Day two**, in its own file.\n\n## What was done\n\n- **T-02** half done.\n", "cd1:8dc64a3e794d1550f821e1c0a7c8d1799f9b2d6b7d2ee1798da0722fc3fd601b", "cd2:bde66e7d5d3740c38874ed26f38edb9dacedfa1cc6a9f7a09a4ca348c3064ba7", "cdl:789909f8f5c530d09ccb6a4a03b3b6526f633a3c54bb168fb70bb3f84ed096bb", "AC-01 T-01 T-02"],
  ["marker before a heading", "<!-- graph:journal -->\n## Day two\n\n- **T-02** half done.\n", "cd1:a6afc7398b6a2140bf400ce12f16c905c2b004fc8905898736f633be2748aae6", "cd2:3c3369d38222e8ef8953cce5eab1f9c5212823b92c82e2fa504f817136bf95a1", "cdl:3c3369d38222e8ef8953cce5eab1f9c5212823b92c82e2fa504f817136bf95a1", "AC-01 T-01 T-02"],
  ["text before the marker", "A line.\n\n<!-- graph:journal -->\n**Day two**, in its own file.\n\n## What was done\n\n- **T-02** half done.\n", "cd1:c8ae05bdb8c08dc875ed0b19d30e660d513ba997b65b04d1b0a18d521a741fbe", "cd2:a026ce562706cb960930d54ad64aa965ffcee6191e76098702d3b8a9cde214bd", "cdl:a026ce562706cb960930d54ad64aa965ffcee6191e76098702d3b8a9cde214bd", "AC-01 T-01"],
  ["without the marker", "**Day two**, in its own file.\n\n## What was done\n\n- **T-02** half done.\n", "cd1:9abdcadd3351c4feeecd1add67c3c8b04a6de79dfdf8455cdb83ab37357065a2", "cd2:0c38a1aa0eceba76849b70490e6a53121e57b85d122c2ab97a3fbf74773afa6b", "cdl:0c38a1aa0eceba76849b70490e6a53121e57b85d122c2ab97a3fbf74773afa6b", "AC-01 T-01"],
  ["a task inside", "<!-- graph:journal -->\n\nText.\n\n<!-- graph:tasks -->\n- [ ] **T-09** Hidden. (AC-01)\n", "cd1:0eefb7cfcdea129d7c75a6d963f6cf0e181165fb8fd0199bed917002b4ef2908", "cd2:350fb56e45ce16e7a4a3b70013b54f648eac9501cd198294bd87cf1d10473cda", "cdl:350fb56e45ce16e7a4a3b70013b54f648eac9501cd198294bd87cf1d10473cda", "AC-01 T-01 T-02 T-09"],
]; // prettier-ignore

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "remotra-journal-"));
  const put = (path: string, text: string) => writeFileSync(join(root, path), text);
  for (const folder of ["graph", "dossier"]) mkdirSync(join(root, folder));
  put("graph/project.json", JSON.stringify({ schema_version: 2, project_id: PROJECT_ID, project_slug: "app", roots: { dossier: "dossier", codebase: "codebase" }, engine: { version: "2.8.0", package_digest: `sha256:${"0".repeat(64)}` }, methodology_path: null, entrypoints: [], profiles: [], extensions: { node_kinds: [], relation_types: [] }, config_templates: [], auxiliary: [], exclusions: [], props: {} })); // prettier-ignore
  put("dossier/a.md", SPEC);
  put("dossier/a-journal.md", FIRST);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function read(day: string) {
  writeFileSync(join(root, "dossier/a-journal-2.md"), PART + day);
  const facts = prepareFacts(root);
  const twice = new Set(facts.warnings.filter((w) => w.code === "id_duplicate").map((w) => w.key));
  const outlines = ["dossier/a.md", "dossier/a-journal.md", "dossier/a-journal-2.md"].map((p) => facts.outlines.get(p)!); // prettier-ignore
  const codes = outlines.flatMap((o) => o.codes.map((c) => c.code)).filter((c) => !twice.has(c));
  return { digest: outlines[0]!.digest, normalized: outlines[0]!.normalized_digest, link: outlines[0]!.link_normalized_digest, units: [...new Set(codes)].toSorted().join(" ") }; // prettier-ignore
}

describe("a journal split by date", () => {
  it.each(ENGINE)(
    "%s: what the source engine says",
    (_name, day, digest, normalized, link, units) => {
      expect(read(day)).toMatchObject({ digest, normalized, link, units });
    },
  );

  // the lines of the journal the source engine gives: only a part of another document is journal from its marker to its end
  it.each([
    ["a part", "parent: a.md", [3, 11]],
    ["a document with its own id", "parent: a.md\nid: OTHER", [5, 8]],
    ["a document with its own graph", "parent: a.md\ngraph: {schema_version: 1}", [5, 8]],
    ["a parent that is not a text", "parent: [a.md]", [4, 7]],
    ["a document with no parent", "title: x", [4, 7]],
  ])("%s that opens with the marker", (_name, head, lines) => {
    expect(parse(`---\n${head}\n---\n<!-- graph:journal -->\n\nText.\n\n## Title\n\nMore.\n`, "x").journal).toEqual(lines); // prettier-ignore
  });

  it("writing in it changes no digest of the document, not even the one that follows the links", () => {
    const [before, after] = [ENGINE[0]![1], `${ENGINE[0]![1]}- and [a link](a.md).\n`].map(read);
    expect(after).toEqual(before);
  });
});
