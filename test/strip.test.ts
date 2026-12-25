// The strips every digest of a document goes through, against the expressions they replace: the same result for every
// character at both ends, and in a time that grows with the text and not with its square.
import { describe, expect, it } from "vitest";
import { parse } from "../src/graph/markdown.ts";
import { pyRstrip, pyStrip, withoutTags } from "../src/graph/strip.ts";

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
