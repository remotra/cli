// The Markdown reader of the facts half: a port of the graph engine's 2.2.0 Markdown reader (the frontmatter, the headings,
// the anchors, the declared codes, the spec profile, the journal and the three digests), over the same parser (`markdown-it`,
// from which `markdown-it-py` was ported). The rule is the engine's, fixed by the conformance corpus; nothing here
// rewrites it.
import { createHash } from "node:crypto";
import MarkdownIt from "markdown-it";
import { loadFrontmatter } from "./yaml.ts";
import { pyRstrip, pyStrip, withoutTags } from "./strip.ts";
export { pyStrip };

type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** The engine's canonical JSON: keys in order, no spaces, non-ASCII not escaped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object" || value instanceof PyFloat)
    return pyScalar(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).toSorted(compareCodePoints);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

/** A scalar as Python's `json.dumps` writes it (a number with a point keeps the point: `1.0`). */
function pyScalar(value: unknown): string {
  if (value instanceof PyFloat) return value.toJSON();
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isInteger(value) && !Object.is(value, -0))
    return String(value);
  if (typeof value === "number") return pyFloatRepr(value);
  return JSON.stringify(value) ?? "null";
}

/** The YAML floating-point number, which Python always writes with a point or an exponent. */
export class PyFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
  toJSON(): string {
    return pyFloatRepr(this.value);
  }
}

function pyFloatRepr(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Infinity";
  if (value === -Infinity) return "-Infinity";
  if (Object.is(value, -0)) return "-0.0";
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e16 || abs < 1e-4)) {
    const [mantissa, exponent] = value.toExponential().split("e") as [string, string];
    const sign = exponent.startsWith("-") ? "-" : "+";
    const digits = exponent.replace(/^[+-]/, "").padStart(2, "0");
    return `${mantissa}e${sign}${digits}`;
  }
  const text = String(value);
  return text.includes(".") || text.includes("e") ? text : `${text}.0`;
}

/** Python's `sort_keys` order: by code point, not by UTF-16 unit. */
export function compareCodePoints(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i] as string).codePointAt(0)! - (y[i] as string).codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

export const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ANCHOR_COMMENT = String.raw`<!--\s*anchor:\s*([^\s>]+)\s*-->`;
const A_ID = String.raw`<a\s+(?:[^>]*?\s)?id\s*=\s*["']([^"']+)["'][^>]*>`;
const PROFILE_MARKER_RE = /<!--\s*graph:(criteria|tasks)\s*-->/g;
const JOURNAL_MARKER_RE = /<!--\s*graph:journal\s*-->/;
const CLOSE_A_RE = /<\/a\s*>/gi;
const CRITERION_RE = /^\*\*(?<id>[A-Za-z0-9][A-Za-z0-9._-]*)(?::\*\*|\*\*:)\s*(?<text>.*)$/s;
const TASK_RE = /^\[(?<mark>[ xX])\]\s+\*\*(?<id>[A-Za-z0-9][A-Za-z0-9._-]*)\*\*:?\s*(?<text>.*)$/s;
const REFS_RE =
  /\(\s*(?<refs>[A-Za-z][A-Za-z0-9._]*-[A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z][A-Za-z0-9._]*-[A-Za-z0-9._-]+)*)\s*\)\s*$/;
const CHECKBOX_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[[xX]\]/;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const ID = String.raw`[A-Z]{1,4}(?:-[A-Za-z0-9]+)+`;
export const TECHNICAL_PREFIXES = new Set([
  "AES", "ASVS", "CVE", "CWE", "ECMA", "FIPS", "GMT", "GPT", "HMAC", "HTTP", "IEC", "IEEE", "ISO", "NIST", "PCI",
  "RFC", "RSA", "SHA", "SOC", "SSL", "TLS", "UTC", "UTF", "WCAG",
]); // prettier-ignore
const SOURCE_PRIORITY: Record<IdSource, number> = { heading: 0, list_item: 1, table_row: 2 };
// Python's \w is Unicode: letter, number or underscore
const CELL_ID_RE = new RegExp(String.raw`^(?<id>${ID})(?:\s+[^\p{L}\p{N}\p{Mn}_\s]+)?$`, "u");
const HEADING_ID_RE = new RegExp(String.raw`^[\x60*]*(?<id>${ID})[\x60*]*(?=$|[\s·:—])`, "u");
const ITEM_ID_RE = new RegExp(
  String.raw`^\*\*(?<id>${ID})(?:[:.]?\*\*(?=$|[\s:.·—])|(?=(?:,|:|\s+[—–·])\s+[^*]*\*\*)|(?=\s+\([^()*\n]{1,40}\)[:.]?\*\*))`,
  "u",
);
const TABLE_DELIMITER_RE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
const SERIAL_MAX_DIGITS = 6;

const md = new MarkdownIt("commonmark", { html: true });

export class GraphError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ------------------------------------------------------------------------------------------- the engine's types

export type IdSource = "table_row" | "heading" | "list_item";

export interface Heading {
  level: number;
  title: string;
  line: number; // 0-based
  end: number; // exclusive
  slug: string;
  anchors: string[];
  folded: string;
}

export interface Anchor {
  id: string;
  line: number;
  end: number;
  heading: number | null;
  raw: string;
}

export interface ProfileItem {
  kind: "criterion" | "task";
  key: string;
  text: string;
  line: number;
  end: number;
  checked: boolean;
  refs: string[];
}

export interface IdUnit {
  key: string;
  line: number;
  end: number;
  source: IdSource;
  title: string;
  spans: [number, number][];
}

export interface MarkdownDoc {
  lines: string[];
  digestLines: (string | null)[];
  bodyStart: number;
  frontmatter: Record<string, unknown> | null;
  title: string | null;
  headings: Heading[];
  anchors: Map<string, Anchor>;
  duplicateAnchors: Set<string>;
  invalidAnchors: Set<string>;
  links: { href: string; line: number; image: boolean }[];
  profile: ProfileItem[];
  profileErrors: { code: string; line: number; message: string }[];
  anchorAliases: Map<string, string>;
  journal: [number, number] | null;
  journalHeading: number | null;
  normLines: (string | null)[];
  idUnits: Map<string, IdUnit>;
  duplicateIds: Set<string>;
  anchorLines: Map<number, number>;
  verbatimLines: Set<number>;
  codeFormInvalid: [string, number][];
  declaredAs: Map<string, string>;
}

// ---------------------------------------------------------------------------------------------- the codes

export function serialForm(
  key: string,
  serial: ReadonlySet<string>,
): "ok" | "zero" | "long" | null {
  const segments = key.split("-");
  if (segments.length !== 2 || !serial.has(segments[0]!) || !isDigits(segments[1]!)) return null;
  if (segments[1]!.length > SERIAL_MAX_DIGITS) return "long";
  return segments[1]!.startsWith("0") ? "zero" : "ok";
}

const isDigits = (text: string): boolean => text.length > 0 && /^\p{Nd}+$/u.test(text);

export function codeProblem(key: string, serial: ReadonlySet<string>): string | null {
  const segments = key.split("-");
  if (!/^[A-Z]{1,4}$/.test(segments[0]!)) return "prefix";
  if (TECHNICAL_PREFIXES.has(segments[0]!)) return "technical";
  const form = serialForm(key, serial);
  if (form === "ok") return null;
  if (form === "zero" || form === "long") return form;
  if (!/\p{Nd}/u.test(segments.at(-1)!)) return "no_digit";
  for (const seg of segments.slice(1))
    if (isDigits(seg) && seg.length > 3 && !(seg.length === 4 && seg.startsWith("0")))
      return "long_number";
  return null;
}

export const zeroFree = (key: string): string =>
  key
    .split("-")
    .map((seg) => (isDigits(seg) ? seg.replace(/^0+/, "") || "0" : seg))
    .join("-");

function matchId(text: string, pattern: RegExp): string | null {
  return pattern.exec(text)?.groups?.["id"] ?? null;
}

export function aliasCode(key: string, aliases: readonly (readonly [string, string])[]): string {
  for (const [old, replacement] of aliases)
    if (key.startsWith(old)) return replacement + key.slice(old.length);
  return key;
}

function firstCell(row: string): string {
  let text = row.trim();
  if (text.startsWith("|")) text = text.slice(1);
  const cell = text.split(/(?<!\\)\|/, 1)[0] ?? "";
  return pyStrip(cell.replaceAll("`", "").replaceAll("*", ""));
}

function tableRows(content: string, start: number, end: number): [number, string][] {
  const parts = content.split("\n");
  if (parts.length !== end - start) return [];
  const rows: [number, string][] = [];
  let inTable = false;
  for (const [k, raw] of parts.entries()) {
    const text = pyStrip(raw);
    if (inTable) {
      if (!text.includes("|")) {
        inTable = false;
        continue;
      }
      rows.push([start + k, text]);
    } else if (
      k &&
      text.includes("|") &&
      parts[k - 1]!.includes("|") &&
      TABLE_DELIMITER_RE.test(text)
    ) {
      inTable = true;
    }
  }
  return rows;
}

// -------------------------------------------------------------------------------------------- text and keys

/** Python's whitespace in a regular expression, and a BOM, which JavaScript counts as one. */
const PY_SPACE = String.raw`\s\x1c-\x1f\x85`;

const rstripChars = (text: string, chars: string): string => {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
};
const lstripChars = (text: string, chars: string): string => {
  let start = 0;
  while (start < text.length && chars.includes(text[start]!)) start++;
  return text.slice(start);
};
const stripChars = (text: string, chars: string) => lstripChars(rstripChars(text, chars), chars);

export function normalizeText(text: string): string {
  const body = text.startsWith("﻿") ? text.slice(1) : text;
  return body.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

export function githubSlug(title: string): string {
  const text = pyStrip(withoutTags(title)).toLowerCase();
  return [...text]
    .filter((ch) => /[\p{L}\p{N}\p{Mn} _-]/u.test(ch))
    .join("")
    .replaceAll(" ", "-");
}

/** Python's `casefold()` in the cases that Portuguese and Spanish use. */
const casefold = (text: string) => text.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");

export function foldKey(text: string): string {
  const decomposed = casefold(text).normalize("NFKD");
  const ascii = [...decomposed].filter((ch) => !/\p{M}/u.test(ch)).join("");
  let folded = ascii.replaceAll(" ", "-").replace(/[^a-z0-9._-]+/g, "-");
  folded = folded.replace(/-{2,}/g, "-");
  return rstripChars(folded.replace(/^[^a-z0-9]+/, ""), "-");
}

export const suggestKey = (value: string): string => foldKey(githubSlug(value));

export function splitFrontmatter(
  text: string,
  source: string,
): [Record<string, unknown> | null, number] {
  if (!text.startsWith("---\n")) return [null, 0];
  const lines = text.split("\n");
  for (let idx = 1; idx < lines.length; idx++) {
    if (lines[idx] !== "---" && lines[idx] !== "...") continue;
    const raw = lines.slice(1, idx).join("\n");
    let data = pyStrip(raw) ? loadFrontmatter(raw, source) : {};
    if (data === null || data === undefined) data = {};
    if (typeof data !== "object" || Array.isArray(data) || data instanceof PyFloat)
      throw new GraphError(
        "frontmatter_not_mapping",
        `${source}: frontmatter deve ser um mapeamento YAML`,
      );
    return [data as Record<string, unknown>, idx + 1];
  }
  return [null, 0];
}

const anchorCommentRe = () => new RegExp(ANCHOR_COMMENT, "g");
const aIdRe = () => new RegExp(A_ID, "gi");
const globalCopy = (re: RegExp) =>
  new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);

function stripMarks(text: string, markers: readonly RegExp[]): string {
  let out = text.replace(aIdRe(), "").replace(anchorCommentRe(), "");
  for (const marker of markers) out = out.replace(globalCopy(marker), "");
  return out.replace(CLOSE_A_RE, "");
}

function findMarks(text: string, markers: readonly RegExp[]): string[] {
  const found = [...text.matchAll(anchorCommentRe())].map((m) => m[1]!);
  found.push(...[...text.matchAll(aIdRe())].map((m) => m[1]!));
  for (const marker of markers)
    found.push(...[...text.matchAll(globalCopy(marker))].map((m) => m[1]!));
  return found;
}

function onlyMarks(line: string, markers: readonly RegExp[]): boolean {
  const stripped = pyStrip(line);
  return (
    Boolean(stripped) &&
    findMarks(stripped, markers).length > 0 &&
    !pyStrip(stripMarks(stripped, markers))
  );
}

const attrGet = (tok: Token, name: string): string | null => {
  const value = tok.attrGet(name);
  return value === null ? null : String(value);
};

// ------------------------------------------------------------------------------------------------- the parse

export interface ParseOptions {
  readonly markers?: readonly RegExp[];
  readonly serial?: ReadonlySet<string>;
  readonly codeAliases?: readonly (readonly [string, string])[];
}

// oxlint-disable-next-line eslint/complexity -- 110, predates the rule; revisit when the function changes
export function parse(input: string, source: string, options: ParseOptions = {}): MarkdownDoc {
  const markers = options.markers ?? [];
  const serial = options.serial ?? new Set<string>();
  const codeAliases = options.codeAliases ?? [];
  const text = normalizeText(input);
  const [frontmatter, bodyStart] = splitFrontmatter(text, source);
  const lines = text.split("\n");
  const body = lines.slice(bodyStart).join("\n");
  const tokens = md.parse(body, {});

  const headings: Heading[] = [];
  const anchors = new Map<string, Anchor>();
  const duplicates = new Set<string>();
  const invalid = new Set<string>();
  const links: MarkdownDoc["links"] = [];
  const profile: ProfileItem[] = [];
  const profileErrors: MarkdownDoc["profileErrors"] = [];
  let pending: [string, number][] = [];
  const pointAnchors: [string, number][] = [];
  const headingInline = new Set<number>();
  let expectList: [string, number] | null = null;
  const profileMarkerLines: number[] = [];
  const journalMarkers: [number, number][] = [];
  let expectJournal = false;
  let journalNextHeading: number | null = null;
  const anchorLines = new Map<number, number>();
  const verbatimLines = new Set<number>();
  const formInvalid: [string, number][] = [];
  const aliases = new Map<string, string>();
  const idFound: [string, IdSource, number, number | null, number | null, string][] = [];

  const declared = (value: string, pattern: RegExp, line: number): string | null => {
    const key = matchId(value, pattern);
    if (key === null) return null;
    if (serialForm(key, serial) === "zero") formInvalid.push([key, line]);
    return codeProblem(key, serial) ? null : key;
  };
  const markAnchorLines = (first: number, last: number, paragraph: boolean) => {
    for (let k = first; k < Math.min(last, lines.length); k++)
      if (onlyMarks(lines[k]!, markers)) anchorLines.set(k, paragraph && k === last - 1 ? 0 : 2);
  };
  const addAnchor = (anchorId: string, line: number, headingIdx: number | null): string => {
    const raw = anchorId;
    let id = anchorId;
    if (!KEY_RE.test(id)) {
      const folded = foldKey(id);
      if (folded && KEY_RE.test(folded)) {
        aliases.set(raw, folded);
        id = folded;
      } else {
        invalid.add(id);
      }
    }
    if (anchors.has(id)) {
      duplicates.add(id);
      if (headingIdx !== null && !headings[headingIdx]!.anchors.includes(id))
        headings[headingIdx]!.anchors.push(id);
      return id;
    }
    anchors.set(id, { id, line, end: line, heading: headingIdx, raw: raw !== id ? raw : "" });
    if (headingIdx !== null) headings[headingIdx]!.anchors.push(id);
    return id;
  };

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    const line = tok.map ? tok.map[0] + bodyStart : null;

    if (
      expectJournal &&
      tok.block &&
      tok.nesting >= 0 &&
      tok.type !== "html_block" &&
      !anchorOnlyParagraph(tokens, i, markers)
    ) {
      expectJournal = false;
      if (tok.type === "heading_open") journalNextHeading = headings.length;
    }

    if (expectList !== null && tok.block && tok.nesting >= 0 && tok.type !== "html_block") {
      const [kind, markerLine] = expectList;
      expectList = null;
      if (
        (tok.type === "bullet_list_open" || tok.type === "ordered_list_open") &&
        tok.level === 0
      ) {
        i = parseProfileList(tokens, i, kind, bodyStart, profile, profileErrors);
        continue;
      }
      profileErrors.push({
        code: "profile_marker_without_list",
        line: markerLine + 1,
        message: `marcador graph:${kind} não é seguido por uma lista de primeiro nível`,
      });
    }

    if ((tok.type === "fence" || tok.type === "code_block" || tok.type === "html_block") && tok.map)
      for (let k = tok.map[0] + bodyStart; k < tok.map[1] + bodyStart; k++) verbatimLines.add(k);

    if (tok.type === "html_block") {
      const content = tok.content;
      for (const m of content.matchAll(PROFILE_MARKER_RE)) {
        if (expectList !== null)
          profileErrors.push({
            code: "profile_marker_without_list",
            line: expectList[1] + 1,
            message: `marcador graph:${expectList[0]} seguido por outro marcador`,
          });
        expectList = [m[1]!, line ?? 0];
        profileMarkerLines.push(line ?? 0);
      }
      if (JOURNAL_MARKER_RE.test(content)) {
        if (tok.level > 0) {
          profileErrors.push({
            code: "journal_marker_nested",
            line: (line ?? 0) + 1,
            message:
              "marcador graph:journal dentro de lista ou citação não delimita região; coloque-o no primeiro nível",
          });
        } else {
          journalMarkers.push([line ?? 0, tok.map ? tok.map[1] + bodyStart : (line ?? 0) + 1]);
          if (journalMarkers.length === 1) expectJournal = true;
        }
      }
      const found = findMarks(content, markers);
      for (const anchorId of found) pending.push([anchorId, line ?? 0]);
      if (found.length && tok.map && !pyStrip(stripMarks(content, markers)))
        markAnchorLines(tok.map[0] + bodyStart, tok.map[1] + bodyStart, false);
      i++;
      continue;
    }

    if (tok.type === "heading_open") {
      const inline = tokens[i + 1]!;
      headingInline.add(i + 1);
      const rawTitle = inline.content;
      const inlineIds = [...rawTitle.matchAll(aIdRe())].map((m) => m[1]!);
      inlineIds.push(...[...rawTitle.matchAll(anchorCommentRe())].map((m) => m[1]!));
      const title = pyStrip(withoutTags(rawTitle));
      headings.push({
        level: Number(tok.tag[1]),
        title,
        line: line ?? 0,
        end: 0,
        slug: "",
        anchors: [],
        folded: "",
      });
      const idx = headings.length - 1;
      for (const [anchorId, aline] of pending) addAnchor(anchorId, aline, idx);
      pending = [];
      for (const anchorId of inlineIds) addAnchor(anchorId, line ?? 0, idx);
      const headingId = tok.tag !== "h1" ? declared(title, HEADING_ID_RE, line ?? 0) : null;
      if (headingId) idFound.push([headingId, "heading", line ?? 0, null, idx, title]);
      i++;
      continue;
    }

    if (
      tok.type === "paragraph_open" &&
      i + 2 < tokens.length &&
      tokens[i + 1]!.type === "inline"
    ) {
      const content = tokens[i + 1]!.content;
      const ids = findMarks(content, markers);
      if (ids.length && !pyStrip(stripMarks(content, markers))) {
        for (const anchorId of ids) pending.push([anchorId, line ?? 0]);
        if (tok.map) markAnchorLines(tok.map[0] + bodyStart, tok.map[1] + bodyStart, true);
        i += 3;
        continue;
      }
    }

    if (
      tok.type === "paragraph_open" &&
      tok.map &&
      i + 1 < tokens.length &&
      tokens[i + 1]!.type === "inline" &&
      tokens[i + 1]!.content.includes("|")
    ) {
      for (const [rowLine, row] of tableRows(
        tokens[i + 1]!.content,
        tok.map[0] + bodyStart,
        tok.map[1] + bodyStart,
      )) {
        const rowId = declared(firstCell(row), CELL_ID_RE, rowLine);
        if (rowId)
          idFound.push([
            rowId,
            "table_row",
            rowLine,
            rowLine + 1,
            null,
            [...row].slice(0, 200).join(""),
          ]);
      }
    } else if (
      tok.type === "list_item_open" &&
      tok.map &&
      i + 2 < tokens.length &&
      tokens[i + 1]!.type === "paragraph_open" &&
      tokens[i + 2]!.type === "inline"
    ) {
      const content = tokens[i + 2]!.content;
      const itemId = declared(content, ITEM_ID_RE, tok.map[0] + bodyStart);
      if (itemId)
        idFound.push([
          itemId,
          "list_item",
          tok.map[0] + bodyStart,
          tok.map[1] + bodyStart,
          null,
          [...pySplit(content).join(" ")].slice(0, 200).join(""),
        ]);
    }

    if (pending.length && tok.block && tok.nesting >= 0 && tok.type !== "inline") {
      pointAnchors.push(...pending);
      pending = [];
    }

    if (tok.type === "inline") {
      const inHeading = headingInline.has(i);
      for (const child of tok.children ?? []) {
        if (child.type === "link_open") {
          const href = attrGet(child, "href");
          if (href) links.push({ href, line: (line ?? 0) + 1, image: false });
        } else if (child.type === "image") {
          const src = attrGet(child, "src");
          if (src) links.push({ href: src, line: (line ?? 0) + 1, image: true });
        } else if (child.type === "html_inline" && !inHeading) {
          for (const m of child.content.matchAll(aIdRe())) pointAnchors.push([m[1]!, line ?? 0]);
        }
      }
    }
    i++;
  }

  if (expectList !== null)
    profileErrors.push({
      code: "profile_marker_without_list",
      line: expectList[1] + 1,
      message: `marcador graph:${expectList[0]} sem lista seguinte`,
    });
  pointAnchors.push(...pending);

  const total = lines.length;
  for (const [idx, heading] of headings.entries()) {
    let end = total;
    for (const next of headings.slice(idx + 1))
      if (next.level <= heading.level) {
        end = next.line;
        break;
      }
    heading.end = end;
  }
  const seen = new Map<string, number>();
  for (const heading of headings) {
    const base = githubSlug(heading.title);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    heading.slug = count === 0 ? base : `${base}-${count}`;
    heading.folded = foldKey(heading.slug);
  }
  for (const anchor of anchors.values())
    if (anchor.heading !== null) {
      const heading = headings[anchor.heading]!;
      anchor.line = Math.min(anchor.line, heading.line);
      anchor.end = heading.end;
    }
  for (const [anchorId, aline] of pointAnchors) {
    const anchor = anchors.get(addAnchor(anchorId, aline, null));
    if (anchor && anchor.heading === null && anchor.end === anchor.line)
      anchor.end = headings.find((h) => h.line > aline)?.line ?? total;
  }

  const digestLines: (string | null)[] = [...lines];
  for (const item of profile)
    if (item.kind === "task")
      digestLines[item.line] = digestLines[item.line]!.replace(CHECKBOX_RE, "$1[ ]");

  // a part of a split document whose body opens with the marker: it continues the document's journal (one split by date)
  const journalPart =
    typeof frontmatter?.["parent"] === "string" &&
    !("id" in frontmatter) &&
    !("graph" in frontmatter) &&
    journalMarkers.length > 0 &&
    !lines.slice(bodyStart, journalMarkers[0]![0]).some((l) => pyStrip(l));
  const [journal, journalHeading] = journalRegion(
    journalMarkers,
    journalNextHeading,
    headings,
    total,
    profile,
    profileMarkerLines,
    profileErrors,
    journalPart,
  );
  if (journal !== null) for (let k = journal[0]; k < journal[1]; k++) digestLines[k] = null;
  const restore = new Map([...anchorLines].filter(([k]) => digestLines[k] !== null));
  for (const k of restore.keys()) digestLines[k] = null;
  const [idUnits, duplicateIds, declaredAs] = buildIdUnits(
    idFound,
    headings,
    journal,
    journalHeading,
    codeAliases,
  );

  const title = headings.length ? headings[0]!.title : null;
  const normLines = normalizedLines(tokens, lines, digestLines, bodyStart);
  return {
    lines, digestLines, bodyStart, frontmatter, title, headings, anchors, duplicateAnchors: duplicates,
    invalidAnchors: invalid, links, profile, profileErrors, anchorAliases: aliases, journal, journalHeading,
    normLines, idUnits, duplicateIds, anchorLines: restore, verbatimLines, codeFormInvalid: formInvalid, declaredAs,
  }; // prettier-ignore
}

/** Python's `str.split()` with no argument: splits on whitespace and discards the empty strings. */
const pySplit = (text: string): string[] =>
  text.split(new RegExp(`[${PY_SPACE}]+`, "u")).filter(Boolean);

function buildIdUnits(
  found: [string, IdSource, number, number | null, number | null, string][],
  headings: Heading[],
  journal: [number, number] | null,
  journalHeading: number | null,
  codeAliases: readonly (readonly [string, string])[],
): [Map<string, IdUnit>, Set<string>, Map<string, string>] {
  const occurrences = new Map<string, IdUnit[]>();
  const declaredAs = new Map<string, string>();
  for (const [key, source, line, endIn, headingIdx, title] of found) {
    if (journal !== null && journal[0] <= line && line < journal[1]) continue;
    let end = endIn;
    if (headingIdx !== null) {
      if (headingIdx === journalHeading) continue;
      end = headings[headingIdx]!.end;
    }
    const final = aliasCode(key, codeAliases);
    if (final !== key && !declaredAs.has(final)) declaredAs.set(final, key);
    const list = occurrences.get(final) ?? [];
    list.push({ key: final, line, end: end ?? line + 1, source, title, spans: [] });
    occurrences.set(final, list);
  }
  const units = new Map<string, IdUnit>();
  const duplicates = new Set<string>();
  for (const [key, list] of occurrences) {
    const best = Math.min(...list.map((u) => SOURCE_PRIORITY[u.source]));
    const richest = list.filter((u) => SOURCE_PRIORITY[u.source] === best);
    if (richest.length > 1) duplicates.add(key);
    else {
      const unit = richest[0]!;
      unit.spans = mergedSpans(list.map((u) => [u.line, u.end]));
      units.set(key, unit);
    }
  }
  return [units, duplicates, declaredAs];
}

function mergedSpans(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [start, end] of spans.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out.at(-1);
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

function anchorOnlyParagraph(tokens: Token[], i: number, markers: readonly RegExp[]): boolean {
  if (
    tokens[i]!.type !== "paragraph_open" ||
    i + 1 >= tokens.length ||
    tokens[i + 1]!.type !== "inline"
  )
    return false;
  const content = tokens[i + 1]!.content;
  return findMarks(content, markers).length > 0 && !pyStrip(stripMarks(content, markers));
}

/**
 * The lines of the journal, and the heading that opens it when the marker comes right before one. In a part that
 * continues a journal split by date (`part`), text after the marker makes the whole file journal, its headings included.
 */
function journalRegion(
  markers: [number, number][],
  nextHeading: number | null,
  headings: Heading[],
  total: number,
  profile: ProfileItem[],
  profileMarkerLines: number[],
  errors: MarkdownDoc["profileErrors"],
  part: boolean,
): [[number, number] | null, number | null] {
  if (!markers.length) return [null, null];
  for (const [extra] of markers.slice(1))
    errors.push({
      code: "journal_duplicate",
      line: extra + 1,
      message: "mais de um marcador graph:journal; só o primeiro delimita a região",
    });
  const [markerLine, afterMarker] = markers[0]!;
  const enclosing = headings.findLast((h) => h.line < markerLine) ?? null;
  const heading =
    nextHeading !== null && nextHeading < headings.length ? headings[nextHeading]! : null;
  let start: number;
  let end: number;
  let opener: number | null = null;
  if (heading !== null && (enclosing === null || heading.level <= enclosing.level)) {
    start = heading.line + 1;
    end = heading.end;
    opener = nextHeading;
  } else if (part) {
    start = markerLine;
    end = total;
  } else if (enclosing !== null) {
    start = afterMarker;
    end = enclosing.end;
  } else {
    start = afterMarker;
    end = headings.find((h) => h.line >= afterMarker)?.line ?? total;
  }
  const contract = [...profile.map((item) => item.line), ...profileMarkerLines].filter(
    (l) => start <= l && l < end,
  );
  if (contract.length) {
    errors.push({
      code: "journal_contains_contract",
      line: Math.min(...contract) + 1,
      message:
        "região graph:journal contém critérios ou tarefas; o diário não pode esconder contrato e nada foi excluído do digest",
    });
    return [null, null];
  }
  if (start >= end) return [null, null];
  return [[start, end], opener];
}

function parseProfileList(
  tokens: Token[],
  start: number,
  kind: string,
  bodyStart: number,
  profile: ProfileItem[],
  errors: MarkdownDoc["profileErrors"],
): number {
  const listLevel = tokens[start]!.level;
  const closeType = tokens[start]!.type.replace("_open", "_close");
  let i = start + 1;
  const itemKind = kind === "criteria" ? "criterion" : "task";
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.type === closeType && tok.level === listLevel) return i + 1;
    if (tok.type === "list_item_open" && tok.level === listLevel + 1 && tok.map) {
      const itemStart = tok.map[0] + bodyStart;
      const itemEnd = tok.map[1] + bodyStart;
      let text = "";
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j]!.type === "inline") {
          text = tokens[j]!.content;
          break;
        }
        if (tokens[j]!.type === "list_item_close" && tokens[j]!.level === tok.level) break;
      }
      parseItem(itemKind, text, itemStart, itemEnd, profile, errors);
    }
    i++;
  }
  return i;
}

function parseItem(
  kind: "criterion" | "task",
  text: string,
  line: number,
  end: number,
  profile: ProfileItem[],
  errors: MarkdownDoc["profileErrors"],
): void {
  const flat = pyStrip(text.split("\n").map(pyStrip).join(" "));
  if (kind === "criterion") {
    const match = CRITERION_RE.exec(flat);
    if (!match) {
      errors.push({
        code: "criterion_without_id",
        line: line + 1,
        message: "item de graph:criteria deve começar com **ID:**",
      });
      return;
    }
    profile.push({
      kind,
      key: match.groups!["id"]!,
      text: pyStrip(match.groups!["text"]!),
      line,
      end,
      checked: false,
      refs: [],
    });
    return;
  }
  const match = TASK_RE.exec(flat);
  if (!match) {
    errors.push({
      code: "task_without_id",
      line: line + 1,
      message: "item de graph:tasks deve começar com [ ] **ID**",
    });
    return;
  }
  let bodyText = pyStrip(match.groups!["text"]!);
  let refs: string[] = [];
  const refMatch = REFS_RE.exec(bodyText);
  if (refMatch) {
    refs = refMatch.groups!["refs"]!.split(",").map(pyStrip);
    bodyText = bodyText.slice(0, refMatch.index).trimEnd();
  }
  profile.push({
    kind,
    key: match.groups!["id"]!,
    text: bodyText,
    line,
    end,
    checked: "xX".includes(match.groups!["mark"]!),
    refs,
  });
}

// ------------------------------------------------------------------------------------------------ the digests

export const HEAD_SEPARATOR = "\n␞\n";

export const linesText = (lines: readonly (string | null)[]): string =>
  stripChars(lines.filter((line): line is string => line !== null).join("\n"), "\n");

export function headCd1(frontmatter: Record<string, unknown> | null): string {
  if (frontmatter === null) return "";
  const meta: Record<string, unknown> = { ...frontmatter };
  const graph = meta["graph"];
  if (isRecord(graph) && "execution" in graph) {
    const { execution: _execution, ...rest } = graph;
    meta["graph"] = rest;
  }
  return canonicalJson(meta);
}

const HEAD_IGNORED = new Set(["execution", "relations"]);
const HEAD_TRANSIENT_LIFECYCLE = new Set(["draft", "active"]);
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !(value instanceof PyFloat);

export function headCd2(
  frontmatter: Record<string, unknown> | null,
  drop: ReadonlySet<string> = new Set(),
): string {
  if (frontmatter === null) return "";
  const meta: Record<string, unknown> = { ...frontmatter };
  const graph = meta["graph"];
  if (isRecord(graph))
    meta["graph"] = Object.fromEntries(
      Object.entries(graph).filter(
        ([k, v]) =>
          !HEAD_IGNORED.has(k) &&
          !(k === "lifecycle" && HEAD_TRANSIENT_LIFECYCLE.has(v as string)) &&
          k !== "id",
      ),
    );
  delete meta["id"];
  for (const key of ["parts", "parent", ...drop]) delete meta[key];
  if (!Object.keys(meta).length) return "";
  return canonicalJson(meta);
}

export const wholeText = (doc: MarkdownDoc): string =>
  headCd1(doc.frontmatter) + HEAD_SEPARATOR + linesText(doc.digestLines.slice(doc.bodyStart));
export const wholeDigest = (doc: MarkdownDoc): string => `cd1:${sha256Hex(wholeText(doc))}`;
export const spanText = (doc: MarkdownDoc, start: number, end: number): string =>
  linesText(doc.digestLines.slice(start, end));
export const spanDigest = (doc: MarkdownDoc, start: number, end: number): string =>
  `cd1:${sha256Hex(spanText(doc, start, end))}`;
export const unitSpans = (unit: IdUnit): [number, number][] =>
  unit.spans.length ? unit.spans : [[unit.line, unit.end]];
export const unitDigest = (doc: MarkdownDoc, unit: IdUnit): string =>
  `cd1:${sha256Hex(
    unitSpans(unit)
      .map(([s, e]) => spanText(doc, s, e))
      .join("\n"),
  )}`;
export const unitNormalized = (doc: MarkdownDoc, unit: IdUnit): string =>
  `cd2:${sha256Hex(
    unitSpans(unit)
      .map(([s, e]) => linesText(doc.normLines.slice(s, e)))
      .join("\n"),
  )}`;
export const wholeNormalizedText = (
  doc: MarkdownDoc,
  drop: ReadonlySet<string> = new Set(),
): string =>
  headCd2(doc.frontmatter, drop) + HEAD_SEPARATOR + linesText(doc.normLines.slice(doc.bodyStart));
export const wholeNormalized = (doc: MarkdownDoc, drop: ReadonlySet<string> = new Set()): string =>
  `cd2:${sha256Hex(wholeNormalizedText(doc, drop))}`;
export const spanNormalized = (doc: MarkdownDoc, start: number, end: number): string =>
  `cd2:${sha256Hex(linesText(doc.normLines.slice(start, end)))}`;

/** The text of a copy (the snapshot): the excerpt without the anchor-only lines. */
export function stripAnchorLines(text: string, markers: readonly RegExp[] = []): string | null {
  const at = text.indexOf(HEAD_SEPARATOR);
  const [head, bodyText] =
    at >= 0 ? [text.slice(0, at), text.slice(at + HEAD_SEPARATOR.length)] : ["", text];
  let doc: MarkdownDoc;
  try {
    doc = parse(bodyText, "<snapshot>", { markers });
  } catch {
    return null;
  }
  const stripped = linesText(doc.digestLines);
  return at >= 0 ? head + HEAD_SEPARATOR + stripped : stripped;
}

// ------------------------------------------------------------------------------------- light normalization (cd2)

const WS_RE = /[ \t]+/g;
const TICKS_RE = /`+/g;
const CODE_SPAN_RE = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gs;
const SOFT_WS_RE = /[ \t\n]+/g;
const ATTR_WS_RE = /  |[\t\n]/;
const ORDERED_MARKER_RE = /^([ \t>]*)(\d{1,9})([.)])(?=[ \t]|$)/;
const VERBATIM_TOKENS = new Set(["fence", "code_block", "html_block"]);
const HARD_BREAK = "￿";
const REPLACEMENT = "�";

// oxlint-disable-next-line eslint/complexity -- 23, predates the rule; revisit when the function changes
function normalizedLines(
  tokens: Token[],
  lines: string[],
  digestLines: (string | null)[],
  bodyStart: number,
): (string | null)[] {
  const norm = [...digestLines];
  const total = lines.length;
  const state = new Uint8Array(total);
  const lists: [boolean, number | null, number][] = [];
  const renumber: [number, string, number][] = [];
  for (const [idx, tok] of tokens.entries()) {
    const type = tok.type;
    if (type === "ordered_list_close" || type === "bullet_list_close") {
      lists.pop();
      continue;
    }
    if (!tok.map) continue;
    const start = tok.map[0] + bodyStart;
    const end = tok.map[1] + bodyStart;
    if (type === "paragraph_open")
      normParagraph(tokens[idx + 1]!, start, end, lines, digestLines, norm, state);
    else if (type === "heading_open")
      normHeading(tok, tokens[idx + 1]!, start, end, lines, digestLines, norm, state);
    else if (VERBATIM_TOKENS.has(type))
      for (let k = start; k < Math.min(end, total); k++) state[k] = 2;
    else if (type === "ordered_list_open" || type === "bullet_list_open")
      lists.push([type === "ordered_list_open", null, -1]);
    else if (type === "list_item_open" && lists.length && lists.at(-1)![0]) {
      const entry = lists.at(-1)!;
      entry[2] += 1;
      const number = /^[0-9]+$/.test(tok.info) ? tok.info : null;
      if (entry[2] === 0) entry[1] = number ? Number(number) : null;
      else if (entry[1] !== null && number) renumber.push([start, number, entry[1] + entry[2]]);
    }
  }
  for (const [line, number, canonical] of renumber) {
    const text = norm[line];
    const match = text != null ? ORDERED_MARKER_RE.exec(text) : null;
    if (match && match[2] === number) {
      const at = match[1]!.length;
      norm[line] = text!.slice(0, at) + String(canonical) + text!.slice(at + number.length);
    }
  }
  collapseBlankLines(norm, state, bodyStart, total);
  return norm;
}

function collapseBlankLines(
  norm: (string | null)[],
  state: Uint8Array,
  bodyStart: number,
  total: number,
): void {
  let blank = false;
  for (let k = bodyStart; k < total; k++) {
    let text = norm[k];
    if (text === null || text === undefined) continue;
    if (state[k] === 2) {
      blank = false;
      continue;
    }
    if (state[k] === 0) text = norm[k] = rstripChars(text, " \t");
    if (text) blank = false;
    else if (blank) norm[k] = null;
    else blank = true;
  }
}

function contentOffsets(
  content: string,
  start: number,
  end: number,
  lines: string[],
  digestLines: (string | null)[],
): number[] | null {
  const parts = content.split("\n");
  if (parts.length !== end - start) return null;
  const offsets: number[] = [];
  for (let k = start; k < end; k++) {
    if (digestLines[k] === null) return null;
    const raw = pyRstrip(lines[k]!);
    const part = pyRstrip(parts[k - start]!);
    if (!raw.endsWith(part)) return null;
    offsets.push(raw.length - part.length);
  }
  return offsets;
}

function* walk(children: Token[] | null): Generator<Token> {
  for (const child of children ?? []) {
    yield child;
    if (child.children) yield* walk(child.children);
  }
}

function pyUnquote(text: string): string {
  try {
    return decodeURIComponent(text.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));
  } catch {
    return text.replace(/(%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return Buffer.from(
          seq
            .split("%")
            .slice(1)
            .map((h) => parseInt(h, 16)),
        ).toString("utf8");
      }
    });
  }
}

function collapseSafe(inline: Token): boolean {
  for (const child of walk(inline.children)) {
    let values: (string | null)[];
    if (child.type === "html_inline") return false;
    if (child.type === "link_open") {
      if (child.markup === "autolink") return false;
      values = [pyUnquote(attrGet(child, "href") ?? ""), attrGet(child, "title")];
    } else if (child.type === "image") {
      values = [pyUnquote(attrGet(child, "src") ?? ""), attrGet(child, "title")];
    } else continue;
    for (const value of values)
      if (value && (ATTR_WS_RE.test(value) || value.normalize("NFC") !== value)) return false;
  }
  return true;
}

const parserCode = (inline: Token): string[] =>
  [...walk(inline.children)]
    .filter((c) => c.type === "code_inline")
    .map((c) => c.content.replaceAll(HARD_BREAK, REPLACEMENT));

function spanContents(text: string, spans: [number, number][]): string[] {
  return spans.map(([codeStart, codeEnd]) => {
    let width = 0;
    while (codeStart + width < codeEnd && text[codeStart + width] === "`") width++;
    let inner = text.slice(codeStart + width, codeEnd - width).replaceAll("\n", " ");
    if (inner.startsWith(" ") && inner.endsWith(" ") && stripChars(inner, " "))
      inner = inner.slice(1, -1);
    return inner;
  });
}

// oxlint-disable-next-line no-control-regex -- the control character is what is refused
const isAscii = (text: string) => /^[\x00-\x7f]*$/.test(text);
const nfc = (text: string) => (isAscii(text) ? text : text.normalize("NFC"));

function normParagraph(
  inline: Token,
  start: number,
  end: number,
  lines: string[],
  digestLines: (string | null)[],
  norm: (string | null)[],
  state: Uint8Array,
): void {
  if (inline.content.includes("|")) {
    state.fill(2, start, end);
    return;
  }
  normInlineBlock(inline, start, end, lines, digestLines, norm, state);
}

function normInlineBlock(
  inline: Token,
  start: number,
  end: number,
  lines: string[],
  digestLines: (string | null)[],
  norm: (string | null)[],
  state: Uint8Array,
): void {
  let segments: [number, string][] | null = null;
  const offsets = collapseSafe(inline)
    ? contentOffsets(inline.content, start, end, lines, digestLines)
    : null;
  if (offsets !== null) {
    const parts = offsets.map((off, i) =>
      digestLines[start + i]!.slice(off).replaceAll(HARD_BREAK, REPLACEMENT),
    );
    segments = inline.content.includes("`")
      ? paragraphSegments(parts, parserCode(inline))
      : plainSegments(parts);
  }
  if (segments === null) {
    if (end - 1 > start) state.fill(2, start, end - 1);
    return;
  }
  for (let k = start; k < end; k++) norm[k] = null;
  state.fill(1, start, end);
  for (const [offset, text] of segments) {
    const line = start + offset;
    norm[line] = digestLines[line]!.slice(0, offsets![offset]) + text;
  }
}

function backslashRun(text: string): number {
  return text.length - rstripChars(text, "\\").length;
}

function plainSegments(parts: string[]): [number, string][] {
  const segments: [number, string][] = [];
  let current: string[] = [];
  let segLine = 0;
  const last = parts.length - 1;
  for (let [i, part] of parts.entries()) {
    if (i) part = lstripChars(part, " \t");
    if (i < last) {
      if (part.endsWith("  ")) current.push(part);
      else if (backslashRun(part) % 2) current.push(part.slice(0, -1));
      else {
        current.push(part);
        continue;
      }
      segments.push([segLine, nfc(collapsePlain(current.join(" "))) + HARD_BREAK]);
      current = [];
      segLine = i + 1;
    } else current.push(part);
  }
  segments.push([segLine, nfc(collapsePlain(current.join(" ")))]);
  return segments;
}

function collapsePlain(text: string): string {
  const stripped = stripChars(text, " \t");
  return stripped.includes("  ") || stripped.includes("\t")
    ? stripped.replace(WS_RE, " ")
    : stripped;
}

function paragraphSegments(parts: string[], expectedCode: string[]): [number, string][] | null {
  const text = parts.join("\n");
  const spans = codeSpans(text);
  const contents = spanContents(text, spans);
  if (contents.length !== expectedCode.length || contents.some((c, i) => c !== expectedCode[i]))
    return null;
  const segments: [number, string][] = [];
  let pieces: [boolean, string][] = [];
  let segLine = 0;
  let line = 0;
  let pos = 0;
  for (const [codeStart, codeEnd] of [...spans, [text.length, text.length] as [number, number]]) {
    const chunks = text.slice(pos, codeStart).split("\n");
    for (let [j, chunk] of chunks.entries()) {
      if (j === chunks.length - 1) {
        pieces.push([false, chunk]);
        break;
      }
      line++;
      if (chunk.endsWith("  ")) chunk = rstripChars(chunk, " \t");
      else if (backslashRun(chunk) % 2) chunk = chunk.slice(0, -1);
      else {
        pieces.push([false, `${chunk}\n`]);
        continue;
      }
      pieces.push([false, chunk]);
      segments.push([segLine, joinPieces(pieces) + HARD_BREAK]);
      pieces = [];
      segLine = line;
    }
    if (codeStart < text.length) {
      const code = text.slice(codeStart, codeEnd);
      line += code.split("\n").length - 1;
      pieces.push([true, code.replaceAll("\n", " ")]);
    }
    pos = codeEnd;
  }
  segments.push([segLine, joinPieces(pieces)]);
  return segments;
}

function joinPieces(pieces: [boolean, string][]): string {
  const out: string[] = [];
  let plain: string[] = [];
  for (const [isCode, piece] of pieces) {
    if (isCode) {
      if (plain.length) {
        out.push(nfc(soft(plain.join(""))));
        plain = [];
      }
      out.push(piece);
    } else plain.push(piece);
  }
  if (plain.length) out.push(nfc(soft(plain.join(""))));
  return stripChars(out.join(""), " ");
}

const soft = (text: string): string =>
  text.includes("\n") || text.includes("\t") || text.includes("  ")
    ? text.replace(SOFT_WS_RE, " ")
    : text;

export function codeSpans(text: string): [number, number][] {
  if (!text.includes("\\`"))
    return [...text.matchAll(CODE_SPAN_RE)].map((m) => [m.index, m.index + m[0].length]);
  const runs = [...text.matchAll(TICKS_RE)].map(
    (m) => [m.index, m.index + m[0].length] as [number, number],
  );
  const spans: [number, number][] = [];
  let pos = 0;
  let i = 0;
  while (i < runs.length) {
    let [runStart, runEnd] = runs[i]!;
    i++;
    let back = runStart;
    while (back > pos && text[back - 1] === "\\") back--;
    if ((runStart - back) % 2) {
      runStart++;
      if (runStart === runEnd) continue;
    }
    const width = runEnd - runStart;
    let close: number | null = null;
    for (let j = i; j < runs.length; j++)
      if (runs[j]![1] - runs[j]![0] === width) {
        close = j;
        break;
      }
    if (close === null) continue;
    spans.push([runStart, runs[close]![1]]);
    pos = runs[close]![1];
    i = close + 1;
  }
  return spans;
}

function collapse(text: string, spans: [number, number][]): string {
  const out: string[] = [];
  let pos = 0;
  for (const [codeStart, codeEnd] of spans) {
    out.push(nfc(text.slice(pos, codeStart).replace(WS_RE, " ")));
    out.push(text.slice(codeStart, codeEnd));
    pos = codeEnd;
  }
  out.push(nfc(text.slice(pos).replace(WS_RE, " ")));
  return out.join("");
}

function normHeading(
  tok: Token,
  inline: Token,
  start: number,
  end: number,
  lines: string[],
  digestLines: (string | null)[],
  norm: (string | null)[],
  state: Uint8Array,
): void {
  if (!tok.markup.startsWith("#")) {
    normInlineBlock(inline, start, end - 1, lines, digestLines, norm, state);
    return;
  }
  const text = digestLines[start];
  const cut = text != null ? text.indexOf("#") : -1;
  if (cut < 0 || !collapseSafe(inline)) return;
  const bodyText = text!.slice(cut).replaceAll(HARD_BREAK, REPLACEMENT);
  const spans = bodyText.includes("`") ? codeSpans(bodyText) : [];
  if (bodyText.includes("`")) {
    const contents = spanContents(bodyText, spans);
    const expected = parserCode(inline);
    if (contents.length !== expected.length || contents.some((c, i) => c !== expected[i])) return;
  }
  norm[start] = text!.slice(0, cut) + rstripChars(collapse(bodyText, spans), " \t");
  state[start] = 1;
}

// ------------------------------------------------------------------------------------ the links (cdl)

export function classifyHref(href: string): ["fragment" | "path", string, string] | null {
  if (!href || href.startsWith("//") || SCHEME_RE.test(href)) return null;
  const hash = href.indexOf("#");
  let path = hash >= 0 ? href.slice(0, hash) : href;
  const fragment = hash >= 0 ? href.slice(hash + 1) : "";
  path = path.split("?", 1)[0]!;
  if (!path) return ["fragment", "", fragment];
  return ["path", path, fragment];
}

export { pyUnquote as unquote };

const REF_DEF_RE = /^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]*>|\S+)/;

function linkDestination(text: string, start: number): [number, number] | null {
  let pos = start;
  while (pos < text.length && " \t".includes(text[pos]!)) pos++;
  if (pos >= text.length) return null;
  if (text[pos] === "<") {
    const close = text.indexOf(">", pos + 1);
    return close > pos ? [pos + 1, close] : null;
  }
  let depth = 0;
  let end = pos;
  while (end < text.length) {
    const ch = text[end]!;
    if (ch === "\\") {
      end += 2;
      continue;
    }
    if (" \t\n".includes(ch)) break;
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (depth === 0) break;
      depth--;
    }
    end++;
  }
  end = Math.min(end, text.length);
  return end > pos ? [pos, end] : null;
}

export type LinkReplace = (destination: string) => string | null;

export function replaceLinkDestinations(input: string, replace: LinkReplace): string {
  let text = input;
  const code = text.includes("`") ? codeSpans(text) : [];
  const inCode = (index: number) => code.some(([s, e]) => s <= index && index < e);
  const edits: [number, number, string][] = [];
  const match = REF_DEF_RE.exec(text);
  if (match) {
    const destStart = match[1]!.length;
    if (!inCode(destStart)) {
      const dest = match[2]!;
      const wrapped = dest.startsWith("<") && dest.endsWith(">");
      const inner = wrapped ? dest.slice(1, -1) : dest;
      const replacement = replace(inner);
      if (replacement !== null) {
        const offset = wrapped ? 1 : 0;
        edits.push([destStart + offset, destStart + offset + inner.length, replacement]);
      }
    }
  }
  let pos = text.indexOf("](");
  while (pos >= 0) {
    if (!inCode(pos)) {
      const found = linkDestination(text, pos + 2);
      if (found) {
        const replacement = replace(text.slice(found[0], found[1]));
        if (replacement !== null) edits.push([found[0], found[1], replacement]);
      }
    }
    pos = text.indexOf("](", pos + 2);
  }
  for (const [start, end, replacement] of edits.toSorted((a, b) => b[0] - a[0] || b[1] - a[1]))
    text = text.slice(0, start) + replacement + text.slice(end);
  return text;
}

export function linkLines(
  doc: MarkdownDoc,
  start: number,
  end: number,
  replace: LinkReplace,
): (string | null)[] {
  const out: (string | null)[] = [];
  for (let k = start; k < end; k++) {
    const line = doc.normLines[k] ?? null;
    if (line === null || doc.verbatimLines.has(k) || (!line.includes("](") && !line.includes("]:")))
      out.push(line);
    else out.push(replaceLinkDestinations(line, replace));
  }
  return out;
}

export const linkNormalizedSpans = (
  doc: MarkdownDoc,
  spans: [number, number][],
  replace: LinkReplace,
): string =>
  `cdl:${sha256Hex(spans.map(([s, e]) => linesText(linkLines(doc, s, e, replace))).join("\n"))}`;

export function linkNormalizedWhole(
  doc: MarkdownDoc,
  replace: LinkReplace,
  drop: ReadonlySet<string> = new Set(),
): string {
  const bodyText = linesText(linkLines(doc, doc.bodyStart, doc.lines.length, replace));
  return `cdl:${sha256Hex(headCd2(doc.frontmatter, drop) + HEAD_SEPARATOR + bodyText)}`;
}

export const DOCUMENT_LIMIT = 204_800;
