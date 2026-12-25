// The unified diff of the graph engine (2.2.0): `difflib.unified_diff` with 3 lines of context, over the display text (the
// JSON head of the whole document, indented), capped at 64 KiB per end. The alignment is Myers' algorithm, not
// `SequenceMatcher`'s: the diff of a change may group the lines differently.
import { compareCodePoints, HEAD_SEPARATOR, isRecord } from "./markdown.ts";

export const DIFF_LIMIT = 64 * 1024;

function displayLines(text: string): string[] {
  const at = text.indexOf(HEAD_SEPARATOR);
  if (at >= 0) {
    const head = text.slice(0, at);
    const body = text.slice(at + HEAD_SEPARATOR.length);
    let meta: unknown = null;
    let ok = true;
    if (head) {
      try {
        meta = JSON.parse(head);
      } catch {
        ok = false;
      }
    }
    if (ok && (meta === null || isRecord(meta))) {
      const shown = meta === null ? [] : JSON.stringify(sortKeys(meta), null, 2).split("\n");
      return [...shown, HEAD_SEPARATOR.replace(/^\n+|\n+$/g, ""), ...body.split("\n")];
    }
  }
  return text.split("\n");
}

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).toSorted(compareCodePoints).map((k) => [k, sortKeys(value[k])])); // prettier-ignore
};

/** Myers' operations: `=` equal, `-` only in the old, `+` only in the new. */
// oxlint-disable-next-line eslint/complexity -- 20, predates the rule; revisit when the function changes
function myers(a: string[], b: string[]): ("=" | "-" | "+")[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const v = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v.get(k - 1)! < v.get(k + 1)!) ? v.get(k + 1)! : v.get(k - 1)! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) break outer;
    }
  }
  const ops: ("=" | "-" | "+")[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && vd.get(k - 1)! < vd.get(k + 1)!) ? k + 1 : k - 1;
    const prevX = vd.get(prevK) ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push("=");
      x--;
      y--;
    }
    if (d > 0) ops.push(x === prevX ? "+" : "-");
    x = prevX;
    y = prevY;
  }
  return ops.toReversed();
}

const range = (start: number, length: number): string =>
  length === 1 ? `${start + 1}` : length === 0 ? `${start},0` : `${start + 1},${length}`;

export function unifiedDiff(
  oldText: string,
  newText: string,
  end: string,
  fromDigest: string,
  toDigest: string,
): { text: string; truncated: boolean; added: number; removed: number } {
  const a = displayLines(oldText);
  const b = displayLines(newText);
  const ops = myers(a, b);
  const lines: string[] = [];
  let added = 0;
  let removed = 0;
  // the positions of each operation in the two sequences
  const pos: { op: string; i: number; j: number }[] = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    pos.push({ op, i, j });
    if (op !== "+") i++;
    if (op !== "-") j++;
  }
  const changed = pos.map((p, n) => (p.op !== "=" ? n : -1)).filter((n) => n >= 0);
  if (changed.length) {
    lines.push(`--- ${end}@${fromDigest}`, `+++ ${end}@${toDigest}`);
    let g = 0;
    while (g < changed.length) {
      let first = Math.max(0, changed[g]! - 3);
      let last = changed[g]!;
      while (g + 1 < changed.length && changed[g + 1]! - last <= 7) last = changed[++g]!;
      g++;
      const stop = Math.min(pos.length - 1, last + 3);
      first = Math.max(0, first);
      const hunk = pos.slice(first, stop + 1);
      const aStart = hunk[0]!.i;
      const bStart = hunk[0]!.j;
      const aLen = hunk.filter((p) => p.op !== "+").length;
      const bLen = hunk.filter((p) => p.op !== "-").length;
      lines.push(`@@ -${range(aStart, aLen)} +${range(bStart, bLen)} @@`);
      for (const p of hunk) {
        if (p.op === "=") lines.push(` ${a[p.i]}`);
        else if (p.op === "-") {
          lines.push(`-${a[p.i]}`);
          removed++;
        } else {
          lines.push(`+${b[p.j]}`);
          added++;
        }
      }
    }
  }
  const out: string[] = [];
  let size = 0;
  for (const line of lines) {
    const cost = Buffer.byteLength(line, "utf8") + 1;
    if (size + cost > DIFF_LIMIT) return { text: out.join("\n"), truncated: true, added, removed };
    out.push(line);
    size += cost;
  }
  return { text: out.join("\n"), truncated: false, added, removed };
}
