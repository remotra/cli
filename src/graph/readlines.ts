// The line numbers of the read plan: the rules of graph engine 2.2.0's range reader, run on the machine. Only the
// integers leave it (the total line count, the end of the head, the line of the journal marker, the header of the
// table of a table-row code); never the text or the length of a line.
//
// Lines are those of the file's bytes with the line endings normalized (`\r\n` and `\r` become `\n`); the last line of
// a file without a final line break counts without it. The text of each line is its UTF-8, without the `\n`.
import { pyStrip } from "./strip.ts";

/** Python's whitespace (`str.isspace`, the `\s` of `re` on text), which differs from JavaScript's `\s`. */
const PY_WS =
  "\\t\\n\\x0b\\x0c\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
/** The engine's journal-marker pattern. */
const JOURNAL_MARKER_RE = new RegExp(`<!--[${PY_WS}]*graph:journal[${PY_WS}]*-->`);
/** The engine's table-delimiter pattern. */
const TABLE_DELIMITER_RE = new RegExp(
  `^\\|?[${PY_WS}]*:?-+:?[${PY_WS}]*(?:\\|[${PY_WS}]*:?-+:?[${PY_WS}]*)*\\|?$`,
);

const NL = 0x0a;
const CR = 0x0d;
const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

/** How many lines the bytes have with the endings normalized, counted in chunks (for a large or binary file). */
export class LineCounter {
  #lines = 0;
  #open = false;
  #pendingCr = false;

  push(chunk: Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i]!;
      if (this.#pendingCr) {
        this.#pendingCr = false;
        if (b === NL) continue; // `\r\n` is a single break
      }
      if (b === CR || b === NL) {
        this.#lines++;
        this.#open = false;
        if (b === CR) this.#pendingCr = true;
      } else this.#open = true;
    }
  }

  get count(): number {
    return this.#lines + (this.#open ? 1 : 0);
  }
}

/** The lines of a file, read as the engine reads them. */
export class FileLines {
  readonly #lines: string[];

  constructor(data: Uint8Array) {
    const lines: string[] = [];
    let start = 0;
    let i = 0;
    while (i < data.length) {
      const b = data[i]!;
      if (b === NL || b === CR) {
        lines.push(decoder.decode(data.subarray(start, i)));
        i += b === CR && data[i + 1] === NL ? 2 : 1;
        start = i;
      } else i++;
    }
    if (start < data.length) lines.push(decoder.decode(data.subarray(start)));
    this.#lines = lines;
  }

  get count(): number {
    return this.#lines.length;
  }

  text(idx: number): string {
    return idx >= 0 && idx < this.#lines.length ? this.#lines[idx]! : "";
  }

  /** The last line of the head (1-based): from the start through the line of the first level-1 heading, inclusive. With no
   * level-1 heading before another heading, only the frontmatter; with no frontmatter or heading, the first line; 0 with no lines. */
  headEnd(): number {
    const total = this.count;
    let bodyStart = 0;
    if (total && this.text(0) === "---") {
      for (let idx = 1; idx < total; idx++) {
        const line = this.text(idx);
        if (line === "---" || line === "...") {
          bodyStart = idx + 1;
          break;
        }
      }
    }
    let fence: string | null = null;
    for (let idx = bodyStart; idx < total; idx++) {
      const line = this.text(idx);
      const opened = FENCE_RE.exec(line);
      if (fence !== null) {
        if (opened && opened[1]![0] === fence[0] && opened[1]!.length >= fence.length) fence = null;
        continue;
      }
      if (opened) {
        fence = opened[1]!;
        continue;
      }
      const heading = HEADING_RE.exec(line);
      if (heading) return heading[1]!.length === 1 ? idx + 1 : Math.max(bodyStart, 1);
    }
    return total ? Math.max(bodyStart, 1) : 0;
  }

  /** The line of the `<!-- graph:journal -->` marker (1-based); `null` without the marker. */
  journalLine(): number | null {
    for (let idx = 0; idx < this.count; idx++)
      if (JOURNAL_MARKER_RE.test(this.text(idx))) return idx + 1;
    return null;
  }

  /** The header and the delimiter line of the table that contains the given line (1-based), or `null`. */
  tableHeader(line: number): { line: number; end_line: number } | null {
    let idx = line - 2; // 0-based: the line above the table row
    while (idx > 0) {
      const text = pyStrip(this.text(idx));
      if (!text.includes("|")) return null;
      if (TABLE_DELIMITER_RE.test(text) && this.text(idx - 1).includes("|"))
        return { line: idx, end_line: idx + 1 };
      idx--;
    }
    return null;
  }
}
