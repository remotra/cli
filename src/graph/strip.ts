// Python's `strip` and `rstrip`, and the title without its tags, as the graph engine does them. Each walks the text once:
// a regular expression of the spaces at the end tries again from every space in the middle, and a document with a long run
// of them held the command for minutes. Every digest of a document goes through here, so what they give never changes.

const BOM = 0xfeff;

/** Python's whitespace (`str.isspace`), which has four separators and the next-line mark that JavaScript's has not. */
const isSpace = (code: number): boolean =>
  code <= 0x20
    ? code === 0x20 || (code >= 0x09 && code <= 0x0d) || (code >= 0x1c && code <= 0x1f)
    : code === 0x85 || (code >= 0xa0 && code !== BOM && /\s/.test(String.fromCharCode(code)));

/** Python's `str.strip()`: a BOM at an end stays, which JavaScript's `trim` takes. */
export function pyStrip(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && isSpace(text.charCodeAt(from))) from += 1;
  while (to > from && isSpace(text.charCodeAt(to - 1))) to -= 1;
  return text.slice(from, to);
}

/** The text without the spaces at its end, and without a BOM among them: unlike `pyStrip`, and as it always was here. */
export function pyRstrip(text: string): string {
  let to = text.length;
  while (to > 0 && (isSpace(text.charCodeAt(to - 1)) || text.charCodeAt(to - 1) === BOM)) to -= 1;
  return text.slice(0, to);
}

/** The text without the line ends at its two ends, and nothing else of it: what the digest of a text or code file is made of. */
export function withoutOuterLines(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && text.charCodeAt(from) === 0x0a) from += 1;
  while (to > from && text.charCodeAt(to - 1) === 0x0a) to -= 1;
  return text.slice(from, to);
}

/** The text without its tags: from a `<` with something after it to the next `>`. */
export function withoutTags(text: string): string {
  let out = "";
  let from = 0;
  let at = text.indexOf("<");
  while (at >= 0) {
    const close = text.indexOf(">", at + 1);
    if (close < 0) break;
    if (close > at + 1) {
      out += text.slice(from, at);
      from = close + 1;
      at = text.indexOf("<", from);
    } else at = text.indexOf("<", at + 1);
  }
  return out + text.slice(from);
}
