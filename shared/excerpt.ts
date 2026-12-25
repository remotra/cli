// The excerpt digest (`excerpt_digest`, `xd1:<sha256>`). A single rule, in this pure module with no dependency: the
// `remotra` CLI applies it to lines `line` to `end_line` of each section and puts the digest in the facts. The rule
// removes only what does not change the visible text: the BOM, `\r\n` and `\r` (they become `\n`), the Unicode form
// (NFC), trailing spaces and tabs on each line, blank lines at the start and end, and repeated blank lines (each run
// becomes one). Every line break and every visible character stays: a text reflowed into other lines does not match.

/** The prefix of the rule version; a new rule would be `xd2:`. */
export const EXCERPT_DIGEST_PREFIX = "xd1:";
export const EXCERPT_DIGEST_PATTERN = /^xd1:[0-9a-f]{64}$/;

/** The text normalized by the `excerpt_digest` rule, lines separated by `\n`, with no trailing line break. */
export function normalizeExcerpt(text: string): string {
  const unix = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, "\n");
  const out: string[] = [];
  let blank = false;
  for (const raw of unix.normalize("NFC").split("\n")) {
    const line = trimEnd(raw);
    if (line === "") {
      blank = out.length > 0;
      continue;
    }
    if (blank) out.push("");
    blank = false;
    out.push(line);
  }
  return out.join("\n");
}

/** Removes trailing spaces and tabs from the line, without a regular expression (linear time in the line length). */
function trimEnd(line: string): string {
  let end = line.length;
  while (end > 0) {
    const code = line.charCodeAt(end - 1);
    if (code !== 0x20 && code !== 0x09) break;
    end -= 1;
  }
  return end === line.length ? line : line.slice(0, end);
}

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The `excerpt_digest` of a text, using the SHA-256 of the Web Crypto API. */
export async function excerptDigest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeExcerpt(text));
  return `${EXCERPT_DIGEST_PREFIX}${hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))}`;
}

/**
 * The `excerpt_digest` of a text with the given SHA-256 (the `remotra` CLI, which computes the facts without `await`,
 * with `node:crypto`): `sha256Hex` receives the normalized text and returns the hex SHA-256 of its UTF-8 bytes.
 */
export function excerptDigestWith(text: string, sha256Hex: (normalized: string) => string): string {
  return `${EXCERPT_DIGEST_PREFIX}${sha256Hex(normalizeExcerpt(text))}`;
}
