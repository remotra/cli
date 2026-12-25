// The strips every digest of a document goes through, against the expressions they replace: the same result for every
// character at both ends, and in a time that grows with the text and not with its square.
import { describe, expect, it } from "vitest";
import { parse } from "../src/graph/markdown.ts";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareFacts } from "../src/graph/outline.ts";
import { pyRstrip, pyStrip, withoutOuterLines, withoutTags } from "../src/graph/strip.ts";

const SPACE = String.raw`\s\x1c-\x1f\x85`;
const BOM = "\uFEFF";
/** What the CLI did up to 0.3.7. */
const before = {
  strip(text: string): string {
    if (!text.includes(BOM)) return text.replace(new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu"), "");
    const chars = [...text];
    const space = (ch: string) => ch !== BOM && new RegExp(`^[${SPACE}]$`, "u").test(ch);
    let from = 0;
    let to = chars.length;
    while (from < to && space(chars[from]!)) from += 1;
    while (to > from && space(chars[to - 1]!)) to -= 1;
    return chars.slice(from, to).join("");
  },
  rstrip: (text: string) => text.replace(new RegExp(`[${SPACE}]+$`, "u"), ""),
  tags: (text: string) => text.replace(/<[^>]+>/g, ""),
  /** Up to 1.0.0. */
  outerLines: (text: string) => text.replace(/^\n+|\n+$/g, ""),
};
/** Texts of these pieces, always the same ones. */
function* texts(pieces: readonly string[], count: number): Generator<string> {
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let i = 0; i < count; i += 1) yield Array.from({ length: next(9) }, () => pieces[next(pieces.length)]).join(""); // prettier-ignore
}

describe("the same result as before", () => {
  it("for every character, at both ends, alone and beside a space or a BOM", () => {
    const other: string[] = [];
    for (let code = 0; code < 0x10000; code += 1) {
      const ch = String.fromCharCode(code);
      for (const text of [ch, `${ch} a ${ch}`, ` ${ch}a${ch} `, `${BOM}${ch}a${ch}${BOM}`])
        if (pyStrip(text) !== before.strip(text) || pyRstrip(text) !== before.rstrip(text))
          other.push(`${code.toString(16)} in ${JSON.stringify(text)}`);
    }
    expect(other).toEqual([]);
  }, 120_000);

  it("for texts of spaces, BOMs, separators and letters", () => {
    const pieces = [" ", "\t", "\n", "\r", "\u00a0", "\u0085", "\u001c", "\u2003", "\u200b", BOM, "a", "ação", "😀", "\ud800"]; // prettier-ignore
    const other = [...texts(pieces, 50_000)].filter((text) => pyStrip(text) !== before.strip(text) || pyRstrip(text) !== before.rstrip(text)); // prettier-ignore
    expect(other).toEqual([]);
  }, 120_000);

  it("for line ends at both ends and in the middle, beside spaces, other line ends and letters", () => {
    const pieces = ["\n", "\n", "\n\n\n", " ", "\t", "\r", "\r\n", "\u0085", "\u2028", BOM, "a", "ação", "😀", "\ud800"]; // prettier-ignore
    const every = ["", "\n", "\n\n", "a", "\na", "a\n", ...texts(pieces, 100_000)];
    expect(every.filter((text) => withoutOuterLines(text) !== before.outerLines(text))).toEqual([]);
  }, 120_000);

  it("for tags, whole, empty, open and one inside another", () => {
    const pieces = ["<", ">", "<>", "<a id='x'>", "</a>", "a", " ", "\n", "<!-- b -->", ">>", "<<"];
    const other = [...texts(pieces, 50_000)].filter((text) => withoutTags(text) !== before.tags(text)); // prettier-ignore
    expect(other).toEqual([]);
  }, 120_000);
});

describe("a long run in the middle of a line does not hold the command", () => {
  // each of these took minutes: the limit is far from both
  const LONG = 150_000;
  it.each([
    ["a table cell", `| ID | What |\n|---|---|\n| A-1 | x${" ".repeat(LONG)}y |\n`],
    ["a paragraph", `x${" ".repeat(LONG)}y\n`],
    ["a heading", `## x${" ".repeat(LONG)}y\n`],
    ["a list item", `- **AC-01:** x${" ".repeat(LONG)}y\n`],
    ["open tags in a heading", `## x ${"<".repeat(LONG)} y\n`],
  ])(
    "%s",
    (_name, body) => {
      const started = performance.now();
      parse(`---\nid: a\n---\n# A\n\n${body}`, "a.md");
      expect(performance.now() - started).toBeLessThan(10_000);
    },
    60_000,
  );
});

const blank = (count: number) => `a{}\n${"\n".repeat(count)}b{}\n`;
const took = (work: () => unknown) => {
  const started = performance.now();
  work();
  return performance.now() - started;
};

/** The old expression over a quarter of the lines, on this machine and now: sixteen times less than it would take over all. */
const measure = () => took(() => before.outerLines(blank(50_000)));

describe("many blank lines in the middle of a file do not hold the command", () => {
  it("the strip of 200 thousand takes less than the old expression took over a quarter of them", () => {
    expect(took(() => withoutOuterLines(blank(200_000)))).toBeLessThan(measure());
  }, 120_000);

  it("and so do the facts of a folder with such a file", () => {
    const root = mkdtempSync(join(tmpdir(), "remotra-lines-"));
    try {
      mkdirSync(join(root, "dossier"));
      writeFileSync(join(root, "remotra.json"), "{}");
      writeFileSync(join(root, "dossier", "a.css"), "a{}\n");
      // what is read once goes first: only the file is in the measure
      prepareFacts(root);
      writeFileSync(join(root, "dossier", "a.css"), blank(200_000));
      expect(took(() => prepareFacts(root))).toBeLessThan(measure() * 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("no text of a file goes through the old expression", () => {
    const folder = join(import.meta.dirname, "..", "src", "graph");
    const found = readdirSync(folder).filter(
      (file) =>
        file.endsWith(".ts") && readFileSync(join(folder, file), "utf8").includes("\\n+$/g"),
    );
    // there, over a constant of the program
    expect(found).toEqual(["udiff.ts"]);
  });
});
