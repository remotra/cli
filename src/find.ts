// `remotra find <terms…>`: finds, on this machine, the address of a decision from the terms of a question. It reads the
// same files that `remotra sync` reads (the roots, the exclusions and the profiles in `graph/`) and searches by word
// (BM25) the titles of documents and sections, the declared codes (the code and the line that declares it), the
// decision records (the title and the `id`) and the body of the sections; never the reason of the reviews. No model
// and no dependency: only the code here. It does not ask for login, does not open a connection and does not write
// anything: nothing here goes to the server.
import { computeFacts, type FolderFacts } from "./graph/facts.ts";
import { compareCodePoints } from "./graph/markdown.ts";
import { nodeProfile } from "./graph/outline.ts";
import type { MessageKey } from "./messages.ts";

/** The search field; the smallest gives the result line when the address has more than one. */
export const FIELD = { exact: 0, title: 1, section: 2, code: 3 } as const;
type Field = (typeof FIELD)[keyof typeof FIELD];

export interface Candidate {
  readonly address: string;
  readonly path: string;
  /** 1-based. */
  readonly line: number;
  /** What the result line shows: the title of the document, the section or the code. */
  readonly title: string;
  /** The text in which the terms are searched. */
  readonly text: string;
  readonly field: Exclude<Field, 0>;
  /** A decision record comes before another node in a tie. */
  readonly record: boolean;
  /** The keys that, equal to a term, count as the exact code or `id` (the `id`, the code, the address). */
  readonly exact: readonly string[];
}

export interface FindResult {
  readonly address: string;
  readonly path: string;
  readonly line: number;
  readonly title: string;
  /** How many terms are the exact code or `id` of the result. */
  readonly exact: number;
  /** The BM25 score in the titles and the body. */
  readonly score: number;
  readonly record: boolean;
}

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 200;
const TITLE_MAX = 160;

/** Case- and accent-insensitive: the form in which terms and texts are compared. */
export const fold = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const clip = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX - 1)}…` : flat;
};

/** The table row that declares a code, without the bars: the cells separated by " · ". */
const row = (text: string): string =>
  text.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim()).filter(Boolean).join(" · "); // prettier-ignore

/** The distinct terms, case- and accent-insensitive, in the order they came. */
export const terms = (raw: readonly string[]): string[] => [
  ...new Set(raw.flatMap((t) => fold(t).split(/\s+/)).filter(Boolean)),
];

/**
 * The short, common words of Portuguese and English, which do not say what the question is about: they are removed from
 * the terms before matching, because words like "o", "do" and "para" match the start of many words and pull in wrong
 * results. Case- and accent-insensitive.
 */
export const STOPWORDS: ReadonlySet<string> = new Set(
  ("o a os as um uma uns umas de do da dos das em no na nos nas ao aos à às por pelo pela pelos pelas para pra pro com " +
    "sem e ou que se é foi era ser ter tem como mais mas já não nao sim isso esse essa este esta isto aquele aquela lá " +
    "aqui ele ela eles elas eu você voce nós nos me te lhe seu sua seus suas meu minha nosso nossa só so " +
    "the of and to in on for is are with a an or by at from as be it this that").split(" ").map(fold),
); // prettier-ignore

/** The search terms: those of the question without the short common words; with only those, the question stays as it came. */
export const searchTerms = (raw: readonly string[]): string[] => {
  const all = terms(raw);
  const meaningful = all.filter((t) => !STOPWORDS.has(t));
  return meaningful.length ? meaningful : all;
};

/** The search fields of each file that `remotra sync` reads. */
// oxlint-disable-next-line eslint/complexity -- 17, predates the rule; revisit when the function changes
export function candidates(facts: FolderFacts): Candidate[] {
  const out: Candidate[] = [];
  for (const [path, ext] of facts.extractions) {
    const id = facts.fileNode.get(path);
    if (!id) continue;
    const profile = nodeProfile(facts, path);
    const record = profile.type === "decision" || profile.class === "record";
    const doc = ext.doc;
    const head = doc.headings[0];
    out.push({
      address: id, path, line: head ? head.line + 1 : 1, title: clip(doc.title ?? ""),
      text: doc.title ?? "", field: FIELD.title, record, exact: [id],
    }); // prettier-ignore
    for (const heading of doc.headings.slice(1)) {
      const anchor = heading.anchors.find((a) => doc.anchors.has(a) && !doc.invalidAnchors.has(a));
      out.push({
        address: anchor ? `${id}#${anchor}` : id, path, line: heading.line + 1,
        title: clip(heading.title), text: heading.title, field: FIELD.section, record,
        exact: anchor ? [`${id}#${anchor}`] : [],
      }); // prettier-ignore
    }
    for (const unit of doc.idUnits.values()) {
      const line = doc.lines[unit.line] ?? unit.title;
      out.push({
        address: `${id}#${unit.key}`, path, line: unit.line + 1,
        title: clip(unit.source === "table_row" ? row(unit.title || line) : unit.title || line),
        text: `${unit.key} ${line}`, field: FIELD.code, record,
        exact: [unit.key, `${id}#${unit.key}`],
      }); // prettier-ignore
    }
    for (const item of doc.profile) {
      const line = doc.lines[item.line] ?? item.text;
      out.push({
        address: `${id}#${item.key}`, path, line: item.line + 1, title: clip(line.replace(/^\s*[-*]\s*(\[[ xX]\]\s*)?/, "")),
        text: `${item.key} ${line}`, field: FIELD.code, record, exact: [item.key, `${id}#${item.key}`],
      }); // prettier-ignore
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the body

/** The Markdown as running text: without comments, without link targets, without emphasis, backticks, hashes, quotes,
 * table bars or list markers. */
export const plain = (text: string): string =>
  text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]+/g, " ")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

/** The size of a body chunk, in words, and how many it repeats from the previous one. */
export const CHUNK_WORDS = 120;
const OVERLAP_WORDS = 20;

// ------------------------------------------------------------------------------------------------ BM25

/** The stem size, in letters. */
export const RADICAL = 6;

/** The stem of a word already case- and accent-insensitive: without the plural "s" in words of more than 4 letters and cut to the
 * first `RADICAL` letters. */
const stem = (word: string): string =>
  (word.length > 4 ? word.replace(/s$/, "") : word).slice(0, RADICAL);

/** The words of a text for BM25: case- and accent-insensitive, without the short common words and reduced to the stem (a
 * simple stem). */
export const keywords = (text: string): string[] =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOPWORDS.has(w))
    .map(stem);

/** The BM25 weights (the standard values, with no tuning). */
const K1 = 1.2;
const B = 0.75;

/** The size of the body block into which a chunk is split: the chunk (120) and its step (100) are multiples of it. */
const BLOCK_WORDS = 20;

/** A short word of the letters "a" to "z" as a number (5 bits per letter), to check the short common words without
 * building the word: all of them, without accents, have only those letters. */
const STOPWORD_CODES: ReadonlySet<number> = new Set(
  [...STOPWORDS].map((w) => [...w].reduce((code, c) => code * 32 + c.charCodeAt(0) - 96, 0)),
);
const STOPWORD_MAX = Math.max(...[...STOPWORDS].map((w) => w.length));
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** Whether each unit of the basic plane is a letter or digit (1), is not (2) or is not known yet (0). */
const letterOrDigit = new Uint8Array(0x10000);
const isLetterOrDigit = (point: number): boolean => {
  if (point > 0xffff) return LETTER_OR_DIGIT.test(String.fromCodePoint(point));
  if (!letterOrDigit[point]) letterOrDigit[point] = LETTER_OR_DIGIT.test(String.fromCharCode(point)) ? 1 : 2; // prettier-ignore
  return letterOrDigit[point] === 1;
};

/**
 * Counts the words of `keywords` in a text already case- and accent-insensitive, without building them: the runs of
 * letters and digits that are not short common words. With `every`, it also splits the text at every `every` spaces:
 * `cuts[b]` is where block b starts (and the last one, the end of the text plus 1), and `counts[b]`, how many words it has.
 */
function scanWords(
  folded: string,
  every = Infinity,
): { cuts: number[]; counts: number[]; spaces: number } {
  const cuts = [0];
  const counts: number[] = [];
  let count = 0;
  let spaces = 0;
  const n = folded.length;
  for (let i = 0; i < n;) {
    let c = folded.charCodeAt(i);
    let width = letterWidth(folded, i, c);
    if (!width) {
      if (c === 32 && ++spaces % every === 0) {
        counts.push(count);
        cuts.push(i + 1);
        count = 0;
      }
      i++;
      continue;
    }
    // a word: as a number while it is short and only "a" to "z" (-1, if it cannot be a common word)
    let size = 0;
    let code = 0;
    do {
      size += width;
      code = c >= 97 && c <= 122 && code >= 0 && size <= STOPWORD_MAX ? code * 32 + c - 96 : -1;
      i += width;
      if (i >= n) break;
      c = folded.charCodeAt(i);
      width = letterWidth(folded, i, c);
    } while (width);
    if (code < 0 || !STOPWORD_CODES.has(code)) count++;
  }
  counts.push(count);
  cuts.push(n + 1);
  return { cuts, counts, spaces };
}

/** How many units the letter or digit that starts at `i` has (`c`, the unit at `i`); 0, if it is neither a letter nor a
 * digit. */
function letterWidth(text: string, i: number, c: number): number {
  if (c < 128) return (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) ? 1 : 0;
  if (c < 0xd800 || c > 0xdbff) return isLetterOrDigit(c) ? 1 : 0;
  const point = text.codePointAt(i)!;
  return isLetterOrDigit(point) ? (point > 0xffff ? 2 : 1) : 0;
}

export interface FindIndex {
  /** The field that gives the result line of each address: the title, the section or the code, in that order. */
  readonly shown: ReadonlyMap<string, Candidate>;
  /** The exact keys of each address, from all its fields, case- and accent-insensitive. */
  readonly exact: ReadonlyMap<string, ReadonlySet<string>>;
  readonly addresses: readonly string[];
  /** The pieces of text, case- and accent-insensitive, one after the other and separated by a line break. */
  readonly corpus: string;
  /** Where each piece starts in `corpus`. */
  readonly starts: readonly number[];
  /** The pieces of text of each address; a piece can serve more than one chunk. */
  readonly parts: readonly (readonly number[])[];
  readonly lengths: readonly number[];
  readonly avg: number;
}

/**
 * The search index: the search fields of the folder (`candidates`) and, with `body` (the default), the body of each
 * section, without the subsections, in chunks of 120 words that repeat 20 from the previous one, each with the title of
 * the document and that of the section in front. The chunk stays with the address of the section: the code declared in
 * its title, otherwise the anchor, otherwise the document; what comes before the first title stays with the document.
 * A text repeated at the same address counts once.
 *
 * The chunk is split at spaces and the title in front of it ends in ": ", so the words of the chunk are those of the title
 * followed by those of each 20-word piece of the body: each piece enters only once, and the chunk is the list of its
 * pieces. The index only counts the words of each piece; which they are, the search looks for in the `corpus` (`rank`),
 * only those of the question.
 */
// oxlint-disable-next-line eslint/complexity -- 21, predates the rule; revisit when the function changes
export function wordIndex(facts: FolderFacts, body = true): FindIndex {
  const fields = candidates(facts);
  const shown = new Map<string, Candidate>();
  const exact = new Map<string, Set<string>>();
  for (const c of fields) {
    const current = shown.get(c.address);
    if (!current || c.field < current.field) shown.set(c.address, c);
    const keys = exact.get(c.address) ?? new Set<string>();
    for (const key of c.exact) keys.add(fold(key));
    exact.set(c.address, keys);
  }

  // the pieces: the case- and accent-insensitive text and how many words it has
  const texts: string[] = [];
  const counts: number[] = [];
  const part = (folded: string, count: number): number => {
    texts.push(folded);
    counts.push(count);
    return texts.length - 1;
  };
  // the titles and the fields, which repeat, enter once
  const named = new Map<string, number>();
  const shared = (text: string): number => {
    let n = named.get(text);
    if (n === undefined) {
      const folded = fold(text);
      named.set(text, (n = part(folded, scanWords(folded).counts[0]!)));
    }
    return n;
  };

  // a text repeated at the same address counts once. The check goes by the case- and accent-insensitive text (the
  // address, the size, the start and the end) and, only when it matches, by the text as it came
  const ENDS = 32;
  const byAddress = new Map<string, number[]>();
  const seen = new Map<string, (() => string)[]>();
  const push = (
    address: string,
    folded: readonly [string, string],
    text: () => string,
    parts: () => number[],
  ) => {
    const [a, z] = folded; // the case- and accent-insensitive text, in two parts (the title and the body of the chunk)
    const start = a.length >= ENDS ? a.slice(0, ENDS) : a + z.slice(0, ENDS - a.length);
    const end = z.length >= ENDS ? z.slice(-ENDS) : a.slice(-(ENDS - z.length)) + z;
    const key = `${address}\u0000${a.length + z.length}\u0000${start}\u0000${end}`;
    const same = seen.get(key);
    if (same) {
      const full = text();
      if (same.some((other) => other() === full)) return;
      same.push(text);
    } else seen.set(key, [text]);
    const list = byAddress.get(address);
    if (list) list.push(...parts());
    else byAddress.set(address, parts());
  };
  for (const c of fields) {
    const text = c.text.replace(/\s+/g, " ").trim();
    if (text)
      push(
        c.address,
        [texts[shared(text)]!, ""],
        () => text,
        () => [shared(text)],
      );
  }

  if (body)
    for (const [path, ext] of facts.extractions) {
      const id = facts.fileNode.get(path);
      if (!id) continue;
      const doc = ext.doc;
      const docTitle = doc.title ?? "";
      const codeAt = new Map([...doc.idUnits.values()].filter((u) => u.source === "heading").map((u) => [u.line, u.key])); // prettier-ignore
      const sections: { address: string; title: string; body: string }[] = [];
      const intro = plain(
        doc.lines.slice(doc.bodyStart, doc.headings[0]?.line ?? doc.lines.length).join("\n"),
      );
      if (intro) sections.push({ address: id, title: docTitle, body: intro });
      doc.headings.forEach((heading, i) => {
        const text = plain(doc.lines.slice(heading.line + 1, doc.headings[i + 1]?.line ?? doc.lines.length).join("\n")); // prettier-ignore
        if (!text) return;
        const code = codeAt.get(heading.line);
        const anchor = heading.anchors.find(
          (a) => doc.anchors.has(a) && !doc.invalidAnchors.has(a),
        );
        const address = i === 0 ? id : code ? `${id}#${code}` : anchor ? `${id}#${anchor}` : id;
        sections.push({ address, title: i === 0 ? docTitle : heading.title, body: text });
      });
      for (const s of sections) {
        // the body in 20-word pieces; the spaces of the case- and accent-insensitive text are those of the text as it came
        const folded = fold(s.body);
        const { cuts, counts: sizes, spaces } = scanWords(folded, BLOCK_WORDS);
        const words = spaces + 1;
        const blocks: number[] = [];
        const block = (b: number) =>
          (blocks[b] ??= part(folded.slice(cuts[b]!, cuts[b + 1]! - 1), sizes[b]!));
        let raw: number[] | undefined; // the same cuts in the text as it came, only if the check asks for them
        const rawCut = (b: number): number => {
          if (!raw) {
            raw = [0];
            let n = 0;
            for (let at = 0; at < s.body.length; at++)
              if (s.body.charCodeAt(at) === 32 && ++n % BLOCK_WORDS === 0) raw.push(at + 1);
            raw.push(s.body.length + 1);
          }
          return raw[b]!;
        };
        const head = s.title === docTitle ? `${docTitle}: ` : `${docTitle} · ${s.title}: `;
        const headPart = shared(head);
        for (let from = 0; from < words; from += CHUNK_WORDS - OVERLAP_WORDS) {
          const first = from / BLOCK_WORDS;
          const end = Math.ceil(Math.min(from + CHUNK_WORDS, words) / BLOCK_WORDS);
          push(
            s.address,
            [texts[headPart]!, folded.slice(cuts[first]!, cuts[end]! - 1)],
            () => head + s.body.slice(rawCut(first), rawCut(end) - 1),
            () => {
              const list = [headPart];
              for (let b = first; b < end; b++) list.push(block(b));
              return list;
            },
          );
          if (from + CHUNK_WORDS >= words) break;
        }
      }
    }

  const addresses = [...byAddress.keys()].filter((a) => shown.has(a));
  const parts = addresses.map((a) => byAddress.get(a)!);
  const lengths = parts.map((list) => list.reduce((sum, n) => sum + counts[n]!, 0));
  const avg = lengths.reduce((s, n) => s + n, 0) / Math.max(1, lengths.length);
  const starts: number[] = [];
  let offset = 0;
  for (const t of texts) {
    starts.push(offset);
    offset += t.length + 1;
  }
  return { shown, exact, addresses, corpus: texts.join("\n"), starts, parts, lengths, avg };
}

/** The ordering rule: first the exact code or `id`, equal to a term (the exact code before the title that cites it);
 * then the BM25 score in the titles and the body; in a tie, the decision record before another node, then the path, the
 * line and the address. */
// oxlint-disable-next-line eslint/complexity -- 17, predates the rule; revisit when the function changes
export function rank(index: FindIndex, query: readonly string[]): FindResult[] {
  const q = [...new Set(query.flatMap(keywords))];
  const slot = new Map(q.map((w, j) => [w, j]));
  // how many times each word of the question appears in each piece: each word of the `corpus` that starts with one of
  // the stems (which have only letters and digits) and whose stem is one of them
  const hits = new Map<number, Int32Array>();
  if (q.length) {
    const corpus = index.corpus;
    const pattern = new RegExp(q.join("|"), "g");
    let n = 0;
    for (let m = pattern.exec(corpus); m; m = pattern.exec(corpus)) {
      const at = m.index;
      let end = at + m[0].length;
      while (end < corpus.length) {
        const width = letterWidth(corpus, end, corpus.charCodeAt(end));
        if (!width) break;
        end += width;
      }
      pattern.lastIndex = end;
      if (at > 0) {
        // the word starts at `at` only if what comes before is neither a letter nor a digit
        const unit = corpus.charCodeAt(at - 1);
        const pair = unit >= 0xdc00 && unit <= 0xdfff && at > 1 && (corpus.charCodeAt(at - 2) & 0xfc00) === 0xd800; // prettier-ignore
        if (isLetterOrDigit(pair ? corpus.codePointAt(at - 2)! : unit)) continue;
      }
      const word = corpus.slice(at, end);
      if (STOPWORDS.has(word)) continue;
      const j = slot.get(stem(word));
      if (j === undefined) continue;
      while (n + 1 < index.starts.length && index.starts[n + 1]! <= at) n++;
      let counts = hits.get(n);
      if (!counts) hits.set(n, (counts = new Int32Array(q.length)));
      counts[j]!++;
    }
  }
  const n = index.addresses.length;
  const tf = new Int32Array(n * q.length);
  const df = new Int32Array(q.length);
  if (hits.size)
    index.parts.forEach((list, i) => {
      for (const p of list) {
        const counts = hits.get(p);
        if (counts) for (let j = 0; j < q.length; j++) tf[i * q.length + j]! += counts[j]!;
      }
      for (let j = 0; j < q.length; j++) if (tf[i * q.length + j]) df[j]!++;
    });
  const out: FindResult[] = [];
  index.addresses.forEach((address, i) => {
    const c = index.shown.get(address)!;
    const exact = index.exact.get(address)!;
    const exactCount = query.filter((t) => exact.has(t)).length;
    let score = 0;
    for (let j = 0; j < q.length; j++) {
      const f = tf[i * q.length + j]!;
      if (!f) continue;
      const idf = Math.log(1 + (n - df[j]! + 0.5) / (df[j]! + 0.5));
      score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * index.lengths[i]!) / index.avg));
    }
    if (exactCount === 0 && score <= 0) return;
    out.push({ address, path: c.path, line: c.line, title: c.title, exact: exactCount, score, record: c.record }); // prettier-ignore
  });
  return out.toSorted(order);
}

function order(a: FindResult, b: FindResult): number {
  return (
    b.exact - a.exact ||
    b.score - a.score ||
    Number(b.record) - Number(a.record) ||
    compareCodePoints(a.path, b.path) ||
    a.line - b.line ||
    compareCodePoints(a.address, b.address)
  );
}

export interface FindOutcome {
  readonly exitCode: number;
  readonly key: MessageKey;
  readonly params?: Record<string, string | number>;
  readonly data?: Record<string, unknown>;
  readonly result: string;
  /** One line per result (the `find_result` key), in place of the key's line. */
  readonly lines?: { readonly key: MessageKey; readonly params: Record<string, string | number> }[];
}

/** The command: `remotra find <terms…> [--limit N] [--json]`. */
export function findCommand(args: readonly string[], cwd: string): FindOutcome {
  const raw: string[] = [];
  let limit = DEFAULT_LIMIT;
  const rest = args.slice(args.indexOf("find") + 1);
  for (let n = 0; n < rest.length; n++) {
    const arg = rest[n]!;
    if (arg === "--json") continue;
    if (arg === "--limit" || arg.startsWith("--limit=")) {
      const value = arg === "--limit" ? rest[++n] : arg.slice("--limit=".length);
      const parsed = /^\d+$/.test(value ?? "") ? Number(value) : NaN;
      if (!(parsed >= 1 && parsed <= MAX_LIMIT)) return usage();
      limit = parsed;
    } else if (arg.startsWith("--")) return usage();
    else raw.push(arg);
  }
  const query = searchTerms(raw);
  if (query.length === 0) return usage();
  const found = rank(wordIndex(computeFacts(cwd)), query).slice(0, limit);
  const shown = query.join(" ");
  const results = found.map(({ address, path, line, title }) => ({ address, path, line, title }));
  if (found.length === 0)
    return { exitCode: 0, key: "find_none", params: { terms: shown }, result: "none", data: { terms: query, results } }; // prettier-ignore
  return {
    exitCode: 0,
    key: "find_found",
    params: { count: found.length, terms: shown },
    result: "found",
    data: { terms: query, results },
    lines: results.map((params) => ({ key: "find_result", params })),
  };
}

const usage = (): FindOutcome => ({ exitCode: 1, key: "find_usage", result: "usage" });
