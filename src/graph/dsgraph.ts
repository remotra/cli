// The design-system graph: reads the kit's files and derives its sections, relations and records.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { OutsideProject, requireInside, realRelative, writeInside } from "../inside.ts";
import { canonicalJson } from "./markdown.ts";
import { isSecretPath } from "./facts.ts";
import { globRegex } from "./profiles.ts";

export const GRAPH_FILE = "_ds_graph.json";
export const GENERATOR = "design-system-kit";
/** The Design kit version that generated the file, when the design system has no `_tools/VERSION`. */
export const KIT_VERSION = "4.0.0";

const LIBRARIES = "docs/libraries.md";
const DECISIONS = "docs/decisions.md";
const PARTS_DIR = "docs/decisions";

// ── The grammar of items ───────────────────────────────────────────────────
/** A project address: `<id>` or `<id>#<anchor or code>`; a document id starts with a lowercase letter. */
const ADDRESS = /^([a-z][A-Za-z0-9_.-]*)(?:#([A-Za-z0-9][A-Za-z0-9._-]*))?$/;
const DSD_CODE = /^DSD-([1-9]\d{0,5})$/;
const LIB_CODE = /^LIB-([1-9]\d{0,5})$/;
const RULE_ID_SOURCE =
  "\\b((?:PRD|CNT|FND|PRM|CMP|SCR|DRV|PRC)|SRF-[a-z0-9]+(?:-[a-z0-9]+)*)-(\\d{3})\\b";
const RULE_CODE = new RegExp(`^${RULE_ID_SOURCE}$`);
/** An item written as a design-system path: a `/`, or a file name with its extension. */
const PATHISH = /^[\w.-]+(?:\/[\w.*-]*)+$|^[\w-]+\/$|^[\w-]+\.(?:md|html|css|jsx|js|json)$/;

const LIFE = new Map([
  ["planned", "draft"],
  ["in-progress", "draft"],
  ["built", "draft"],
  ["awaiting-visual-check", "draft"],
  ["verified", "active"],
  ["deprecated", "superseded"],
  ["removed", "archived"],
]);
const lifeOf = (status: string | undefined): string => LIFE.get(status ?? "") ?? "active";
const ruleLife = (status: string | null): string =>
  (status ?? "").startsWith("proposed")
    ? "draft"
    : (status ?? "").startsWith("superseded")
      ? "superseded"
      : (status ?? "").startsWith("retired")
        ? "archived"
        : "active";

/**
 * What a written item is, for whoever builds relations: `dsd` (a DSD-n code), `address` (an address) or `other`
 * (empty, the kit's own origin, a registered source, a line, prose: none of them creates a relation). The first two
 * do not overlap with the rest, so the kit's order (`none`, `dsd`, `kit`, `registered`, `address`) gives the same result here.
 */
function classify(raw: string): { kind: "dsd" | "address" | "other"; value: string } {
  const value = raw
    .trim()
    .replace(/^`([^`]*)`$/, "$1")
    .replace(/[.]$/, "")
    .trim();
  if (DSD_CODE.test(value)) return { kind: "dsd", value };
  if (ADDRESS.test(value)) return { kind: "address", value };
  return { kind: "other", value };
}

/** The items of a field, split on `;` (and on `,` with `commas`), never inside backticks or parentheses. */
function splitItems(text: string | null | undefined, { commas = false } = {}): string[] {
  const out: string[] = [];
  let cur = "";
  let tick = false;
  let depth = 0;
  for (const c of text ?? "") {
    if (c === "`") tick = !tick;
    else if (!tick && c === "(") depth++;
    else if (!tick && c === ")") depth = Math.max(0, depth - 1);
    if (!tick && !depth && (c === ";" || (commas && c === ","))) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

interface Selector {
  kind: "anchor";
  value: string;
}
interface Unit {
  artifact: string;
  selector: Selector | null;
}
interface Target {
  artifact: { id: string } | { path: string };
  selector: Selector | null;
}

function target(address: string): Target {
  const m = ADDRESS.exec(address);
  if (!m) throw new Error(`endereço inválido: ${address}`);
  return { artifact: { id: m[1]! }, selector: m[2] ? { kind: "anchor", value: m[2] } : null };
}
const unit = (artifact: string, key: string | null = null): Unit => ({
  artifact,
  selector: key ? { kind: "anchor", value: key } : null,
});

// ── The file system ───────────────────────────────────────────────────
/** The project being read: a link that leads outside it, or to a file of secrets, is as good as a file that is not there. */
let project = "";
const inProject = (path: string): boolean => {
  if (project === "") return true;
  const real = realRelative(project, relative(project, path) || ".");
  return real !== null && !isSecretPath(real);
};
/** The forms in which a text of a file goes to the generated one: nothing is copied as it comes. */
const VERSION = /^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]{1,40})?$/;
const APPLIED_BY = /^[A-Za-z][A-Za-z0-9_.-]{0,199}(?:#[A-Za-z0-9][A-Za-z0-9._-]{0,199})?$/;
const PACKAGE = /^(?:@[a-z0-9._~-]{1,100}\/)?[a-z0-9._~-]{1,214}(?:\/[\w.~-]{1,100}){0,5}$/i;
const exists = (path: string): boolean => existsSync(path) && inProject(path);
const read = (path: string): string => {
  if (!inProject(path)) throw new OutsideProject(relative(project, path));
  return readFileSync(path, "utf8");
};
const isFile = (path: string): boolean => exists(path) && statSync(path).isFile();
const isDir = (path: string): boolean => exists(path) && statSync(path).isDirectory();
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** The files under `dir`, as POSIX paths relative to `root`, in order; no symbolic links or `.DS_Store`. */
function walk(
  root: string,
  dir: string,
  skip: (rel: string, name: string) => boolean = () => false,
): string[] {
  const out: string[] = [];
  if (!exists(dir)) return out;
  for (const name of readdirSync(dir).toSorted()) {
    if (name === ".DS_Store") continue;
    const abs = join(dir, name);
    const rel = relative(root, abs).split(sep).join("/");
    if (skip(rel, name)) continue;
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...walk(root, abs, skip));
    else out.push(rel);
  }
  return out;
}

// ── Markdown ──────────────────────────────────────────────────────────────
const lf = (text: string): string => text.replace(/\r\n?/g, "\n");

/** The text under the `## <title>` heading, up to the next heading of the same level or above; `null` without the heading. */
function section(text: string, title: string): string | null {
  const lines = lf(text).split("\n");
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]!);
    if (!m) continue;
    if (start >= 0 && m[1]!.length <= level) return lines.slice(start + 1, i).join("\n");
    if (start < 0 && m[2]!.trim().toLowerCase() === title.toLowerCase()) {
      start = i;
      level = m[1]!.length;
    }
  }
  return start >= 0 ? lines.slice(start + 1).join("\n") : null;
}

type Row = Record<string, string>;

const cells = (l: string): string[] =>
  l
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/** The first pipe table in the text, one object per row with lowercase column names; surrounding backticks are dropped. */
function table(text: string | null): Row[] {
  if (!text) return [];
  const rows = lf(text)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("|"));
  if (rows.length < 2) return [];
  const head = cells(rows[0]!).map((h) => h.toLowerCase());
  const out: Row[] = [];
  for (const r of rows.slice(1)) {
    if (/^\|?\s*:?-{2,}/.test(r)) continue;
    const c = cells(r);
    const o: Row = {};
    head.forEach((h, i) => {
      o[h] = (c[i] ?? "").replace(/^`|`$/g, "");
    });
    out.push(o);
  }
  return out;
}

// ── CSS (only custom property names and var() uses) ──
interface Block {
  prelude: string;
  body: string;
  parents: string[];
}

/** The CSS as blocks (nested ones included): the selector, the body and the parents' selectors. */
// oxlint-disable-next-line eslint/complexity -- 18, predates the rule; revisit when the function changes
function parseBlocks(css: string): Block[] {
  const blocks: Block[] = [];
  const stack: { prelude: string; bodyStart: number; parents: string[] }[] = [];
  let preludeStart = 0;
  let inComment = false;
  let inString: string | null = null;
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    const n = css[i + 1];
    if (inComment) {
      if (c === "*" && n === "/") {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === inString) inString = null;
      continue;
    }
    if (c === "/" && n === "*") {
      inComment = true;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      inString = c;
      continue;
    }
    if (c === "{") {
      const clean = css
        .slice(preludeStart, i)
        .trim()
        .replace(/\/\*[\s\S]*?\*\//g, "");
      const cut = Math.max(clean.lastIndexOf(";"), clean.lastIndexOf("}"));
      stack.push({
        prelude: (cut >= 0 ? clean.slice(cut + 1) : clean).trim(),
        bodyStart: i + 1,
        parents: stack.map((s) => s.prelude),
      });
      preludeStart = i + 1;
    } else if (c === "}") {
      const top = stack.pop();
      if (top)
        blocks.push({
          prelude: top.prelude,
          body: css.slice(top.bodyStart, i),
          parents: top.parents,
        });
      preludeStart = i + 1;
    } else if (c === ";" && stack.length === 0) {
      preludeStart = i + 1;
    }
  }
  return blocks;
}

/** The body without nested blocks: only the block's own declarations. */
function ownDeclarations(body: string): string {
  let out = "";
  let depth = 0;
  let inComment = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    const n = body[i + 1];
    if (inComment) {
      out += depth === 0 ? c : "";
      if (c === "*" && n === "/") {
        inComment = false;
        if (depth === 0) out += "/";
        i++;
      }
      continue;
    }
    if (c === "/" && n === "*") {
      inComment = true;
      if (depth === 0) out += "/*";
      i++;
      continue;
    }
    if (c === "{") {
      depth++;
      continue;
    }
    if (c === "}") {
      depth--;
      continue;
    }
    if (depth === 0) out += c;
  }
  return out;
}

/** The custom property names of a CSS file (those declared inside @media and @supports do not count). */
function tokenNames(css: string): Set<string> {
  const names = new Set<string>();
  for (const b of parseBlocks(css)) {
    if (!b.prelude || b.prelude.startsWith("@")) continue;
    if (b.parents.some((p) => p.startsWith("@media") || p.startsWith("@supports"))) continue;
    for (const m of ownDeclarations(b.body).matchAll(
      /(--[A-Za-z0-9_-]+)\s*:\s*([^;]*?)\s*(;|$)/g,
    )) {
      if (m[2]!.replace(/\/\*[\s\S]*?\*\//g, "").trim()) names.add(m[1]!);
    }
  }
  return names;
}

/** The `var(--x)` uses (a name built at run time, `var(--serie-${n})`, is not checked and is left out). */
const varUses = (text: string): string[] =>
  [...text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)(\$\{)?/g)]
    .filter((m) => !m[2] && !m[1]!.endsWith("-"))
    .map((m) => m[1]!);

// ── The rules (RULES.md) ────────────────────────────────────────────────────
interface Rule {
  id: string;
  archived: boolean;
  appliesTo: string | null;
  origin: string | null;
  lifecycle: string;
}

function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  const lines = lf(text).split("\n");
  let inArchive = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^##\s+Archive\b/i.test(l)) inArchive = true;
    const m = /^###\s+([A-Z]{3}(?:-[a-z0-9-]+)?-\d{3})\s*·\s*(.+)$/.exec(l);
    if (!m) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length && !/^#{2,3}\s/.test(lines[j]!); j++) body.push(lines[j]!);
    const joined = body.join("\n").trim();
    const field = (name: string): string | null => {
      const f = new RegExp(`${name}:\\s*([^·\\n]+)`).exec(joined);
      return f ? f[1]!.trim() : null;
    };
    rules.push({
      id: m[1]!,
      archived: inArchive,
      appliesTo: field("Applies to"),
      origin: field("Origin"),
      lifecycle: ruleLife(field("Status")),
    });
  }
  return rules;
}

// ── The decisions (docs/decisions.md and its parts) ───────────────────────────
interface DecisionEntry {
  code: string | null;
  affects: string | null;
  amends: { address: string; applied: string | null }[];
}
interface BackItem {
  graph: boolean;
  code: string | null;
  address: string | null;
}
interface Decisions {
  parts: string[];
  entries: DecisionEntry[];
  back: BackItem[];
}

const HEADING = /^##\s+(?:(DSD-([1-9]\d{0,5}))\s*·\s*)?(\d{4}-\d{2}-\d{2})\s*·\s*(.+?)\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** The decision files, in text order: the index and the parts (`docs/decisions/*.md` by name). */
function decisionFiles(root: string): string[] {
  if (!exists(join(root, DECISIONS))) return [];
  const dir = join(root, PARTS_DIR);
  const parts = exists(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".md") && isFile(join(dir, f)))
        .toSorted()
        .map((f) => `${PARTS_DIR}/${f}`)
    : [];
  return [DECISIONS, ...parts];
}

/** The lines of a file, each marked with whether it is inside a fenced code block. */
function scan(text: string): { text: string; code: boolean }[] {
  let fence: string | null = null;
  return text.split("\n").map((raw) => {
    const l = raw.replace(/\r$/, "");
    const f = FENCE.exec(l);
    if (fence) {
      if (
        f &&
        f[1]![0] === fence[0] &&
        f[1]!.length >= fence.length &&
        !l.slice(l.indexOf(f[1]!) + f[1]!.length).trim()
      )
        fence = null;
      return { text: l, code: true };
    }
    if (f) {
      fence = f[1]!;
      return { text: l, code: true };
    }
    return { text: l, code: false };
  });
}

/** An item of "Back to the sources": the project's form (`- YYYY-MM-DD · DSD-n · what changed → address · what the source says`). */
function backItem(line: string): BackItem {
  const m = /^\s*[-*]\s+(\d{4}-\d{2}-\d{2})\s*·\s*(DSD-[1-9]\d{0,5})\s*·\s*(.*)$/.exec(line);
  if (!m || !m[3]!.includes("→")) return { graph: false, code: m ? m[2]! : null, address: null };
  const after = m[3]!.slice(m[3]!.lastIndexOf("→") + 1).trim();
  const dot = after.indexOf("·");
  const address = (dot >= 0 ? after.slice(0, dot) : after).trim().replace(/^`|`$/g, "");
  return { graph: true, code: m[2]!, address };
}

function readDecisions(root: string): Decisions {
  const files = decisionFiles(root);
  const entries: DecisionEntry[] = [];
  const back: BackItem[] = [];
  for (const rel of files) {
    let cur: DecisionEntry | null = null;
    let sec: string | null = null;
    for (const l of scan(read(join(root, rel)))) {
      if (l.code) continue;
      const h = /^##\s+(.+?)\s*$/.exec(l.text);
      if (h) {
        const e = HEADING.exec(l.text);
        if (e) {
          cur = { code: e[1] ?? null, affects: null, amends: [] };
          entries.push(cur);
          sec = null;
        } else {
          cur = null;
          sec = h[1]!.trim().toLowerCase();
        }
        continue;
      }
      if (cur) {
        const a = /^\s*(?:[-*]\s+)?\*\*Affects:\*\*\s*(.*)$/.exec(l.text);
        if (a) cur.affects = a[1]!.trim();
        const m = /^\s*(?:[-*]\s+)?\*\*Amends:\*\*\s*(.*)$/.exec(l.text);
        if (m) {
          const [addr = "", ...rest] = m[1]!.split("·").map((x) => x.trim());
          const applied = /^applied:\s*`?([^`\s]+)`?/.exec(rest.join("·"))?.[1] ?? null;
          cur.amends.push({ address: addr.replace(/^`|`$/g, ""), applied });
        }
        continue;
      }
      if (sec === "back to the sources" && /^\s*[-*]\s+/.test(l.text)) back.push(backItem(l.text));
    }
  }
  return { parts: files.slice(1), entries, back };
}

// ── The libraries (docs/libraries.md) ──────────────────────────────────────
interface Library {
  id: string;
  package: string;
  stack: string;
}

function readLibraries(root: string): Library[] | null {
  const f = join(root, LIBRARIES);
  if (!exists(f)) return null;
  const rows: Library[] = [];
  let head: string[] | null = null;
  for (const l of lf(read(f)).split("\n")) {
    if (!/^\s*\|/.test(l)) {
      head = null;
      continue;
    }
    const row = cells(l.trim());
    if (!head) {
      head = row.map((c) => c.toLowerCase());
      continue;
    }
    if (/^:?-{2,}/.test(row[0] ?? "")) continue;
    const o: Record<string, string> = {};
    head.forEach((h, k) => {
      o[h] = (row[k] ?? "").replace(/^`|`$/g, "").trim();
    });
    if (o["id"] !== undefined)
      rows.push({ id: o["id"], package: o["package"] ?? "", stack: o["stack"] ?? "" });
  }
  return rows;
}

/** The external packages a script imports, as written. */
const bareImports = (text: string): string[] =>
  [...text.matchAll(/^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)]
    .map((m) => m[1]!)
    .filter((p) => !p.startsWith(".") && !p.startsWith("/"));
const packageOf = (spec: string, rows: readonly Library[]): Library | undefined =>
  rows.find((r) => r.package && (spec === r.package || spec.startsWith(`${r.package}/`)));

// ── The interface kits (ui_kits/<kit>/index.html) ─────────────────────────
interface KitEntry {
  id: string;
  render: boolean;
  raw: string;
}

/** The text between the bracket opened at `open` and the one that closes it. */
function bracketBody(text: string, open: number): string {
  let i = open + 1;
  let depth = 1;
  for (; i < text.length && depth; i++) {
    if (text[i] === "[") depth++;
    else if (text[i] === "]") depth--;
  }
  return text.slice(open + 1, i - 1);
}

/** The value of a property of the first object literal in `call` (the options of `KitShell.mount({…})`). */
// oxlint-disable-next-line eslint/complexity -- 17, predates the rule; revisit when the function changes
function topLevelValue(call: string, key: string): string | null {
  const start = call.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let j = start; j < call.length; j++) {
    const c = call[j]!;
    if (quote) {
      if (c === "\\") j++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      quote = c;
      continue;
    }
    if ("{[(".includes(c)) depth++;
    else if ("}])".includes(c)) {
      if (--depth === 0) return null;
    } else if (depth === 1 && call.startsWith(key, j) && /[\s,{]/.test(call[j - 1] ?? "")) {
      const m = /^\s*:\s*/.exec(call.slice(j + key.length));
      if (m) return call.slice(j + key.length + m[0].length);
    }
  }
  return null;
}

/** The top-level `{…}` objects in the text of an array. */
function topObjects(arr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === "{") {
      if (!depth) start = i;
      depth++;
    } else if (arr[i] === "}") {
      depth--;
      if (!depth) out.push(arr.slice(start, i + 1));
    }
  }
  return out;
}

/** The screens a kit's `index.html` registers in `KitShell.mount` (the `screens` array, written there or by name). */
function kitRegistry(text: string): KitEntry[] | null {
  const at = text.indexOf("KitShell.mount(");
  if (at < 0) return null;
  const value = topLevelValue(text.slice(at), "screens");
  if (value === null) return null;
  let arr: string;
  if (value.startsWith("[")) arr = bracketBody(value, 0);
  else {
    const name = /^[A-Za-z_$][\w$]*/.exec(value)?.[0];
    const decl =
      name &&
      new RegExp(`(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}\\s*=\\s*\\[`).exec(text);
    if (!decl) return null;
    arr = bracketBody(text, decl.index + decl[0].length - 1);
  }
  const out: KitEntry[] = [];
  for (const o of topObjects(arr)) {
    const id = /\bid\s*:\s*['"]([\w-]+)['"]/.exec(o)?.[1];
    if (id) out.push({ id, render: /\brender\s*:/.test(o), raw: o });
  }
  return out;
}

const kitNames = (root: string): string[] => {
  const dir = join(root, "ui_kits");
  return exists(dir)
    ? readdirSync(dir)
        .filter((d) => d !== "_shared" && isDir(join(dir, d)))
        .toSorted()
    : [];
};

/** The source a kit screen's header names: `/* <Title> (<source>) — kit screen …`. */
function screenHeader(text: string): string | null {
  const head = /^\s*\/\*([\s\S]*?)[—–-]+\s*kit screen/.exec(text);
  if (!head) return null;
  return /\(([^()]*)\)\s*$/.exec(head[1]!.trim())?.[1]?.trim() ?? null;
}

/** The folders of copies generated from a template (the master's `copies.json`): they carry the master's files. */
function templateCopyFolders(root: string): Set<string> {
  const out = new Set<string>();
  for (const rel of walk(root, join(root, "templates")).filter((p) => p.endsWith("/copies.json"))) {
    try {
      const data = JSON.parse(read(join(root, rel))) as { copies?: { folder?: unknown }[] };
      for (const c of data.copies ?? []) out.add(String(c.folder).replace(/\/+$/, ""));
    } catch {
      // um copies.json ilegível não declara cópias
    }
  }
  return out;
}

// ── The model: everything the generator reads ───────────────────────────────────────
interface Component {
  name: string;
  group: string;
  jsx: string;
  dts: string | null;
  notes: string | null;
  text: string;
  row: Row | undefined;
  id: string;
}
interface Module {
  name: string;
  jsx: string;
  exports: string[];
  text: string;
  row: Row | undefined;
  id: string;
}
interface Screen {
  screen: string;
  file: string;
  text: string;
  header: string | null;
  row: Row | undefined;
  id: string;
}
interface Kit {
  kit: string;
  readme: string | null;
  id: string;
  screens: Screen[];
}
interface Named {
  path: string;
  id: string;
}
interface TokenFile extends Named {
  name: string;
  names: Set<string>;
}
interface Model {
  has: (rel: string) => boolean;
  classPrefix: string | null;
  components: Component[];
  modules: Module[];
  cards: Named[];
  guidelines: Named[];
  kits: Kit[];
  templates: (Named & { slug: string })[];
  tokens: TokenFile[];
  rules: Rule[];
  decisions: Decisions;
  libraries: Library[] | null;
}

/** The screen of a record: `screens/<id>.js`, or the screen file that defines the function `render` names. */
function screenFile(root: string, kit: string, entry: KitEntry, files: string[]): string | null {
  const own = `ui_kits/${kit}/screens/${entry.id}.js`;
  if (files.includes(own)) return own;
  const fn = /window\.([A-Za-z_$][\w$]*)/.exec(entry.raw)?.[1];
  if (!fn) return null;
  const re = new RegExp(`window\\.${fn}\\s*=|function\\s+${fn}\\b`);
  return files.find((f) => re.test(read(join(root, f)))) ?? null;
}

function readModel(root: string): Model {
  const has = (rel: string): boolean => exists(join(root, rel));
  let classPrefix: string | null = null;
  try {
    const cfg = JSON.parse(read(join(root, "ds.config.json"))) as { classPrefix?: unknown };
    classPrefix = (cfg.classPrefix as string | undefined) || null;
  } catch {
    // sem ds.config.json legível, sem prefixo de classe
  }
  const inv = has("inventory.md") ? lf(read(join(root, "inventory.md"))) : "";
  const invComponents = table(section(inv, "Components"));
  const invModules = table(section(inv, "Modules"));
  const invScreens = table(section(inv, "Kits and screens"));
  const jsx = walk(root, join(root, "components")).filter((p) =>
    /^components\/[^/]+\/[^/]+\.jsx$/.test(p),
  );
  const components: Component[] = [];
  const modules: Module[] = [];
  const seen = new Set<string>();
  for (const f of jsx) {
    const [, group = "", file = ""] = f.split("/");
    const stem = file.replace(/\.jsx$/, "");
    const text = read(join(root, f));
    if (/^[A-Z]/.test(stem)) {
      if (seen.has(`c:${stem}`)) continue;
      seen.add(`c:${stem}`);
      const base = f.replace(/\.jsx$/, "");
      components.push({
        name: stem,
        group,
        jsx: f,
        dts: has(`${base}.d.ts`) ? `${base}.d.ts` : null,
        notes: has(`${base}.prompt.md`) ? `${base}.prompt.md` : null,
        text,
        row: invComponents.find((r) => r["component"] === stem),
        id: `ds-component-${stem}`,
      });
    } else {
      if (seen.has(`m:${stem}`)) continue;
      seen.add(`m:${stem}`);
      const exportsList = [
        ...text.matchAll(/^export\s+(?:const|function|class)\s+([A-Za-z_$][\w$]*)/gm),
      ].map((m) => m[1]!);
      modules.push({
        name: stem,
        jsx: f,
        exports: exportsList,
        text,
        row: invModules.find(
          (r) =>
            r["module"] === stem ||
            r["module"] === `${stem}.jsx` ||
            exportsList.includes(r["module"]!),
        ),
        id: `ds-module-${stem}`,
      });
    }
  }
  const cards = [...new Set(jsx.map((f) => f.split("/")[1]!))]
    .filter((g) => has(`components/${g}/${g}.card.html`))
    .toSorted()
    .map((g) => ({ path: `components/${g}/${g}.card.html`, id: `ds-card-${g}` }));
  const guidelines = walk(root, join(root, "guidelines"))
    .filter((p) => /^guidelines\/[^/]+\.html$/.test(p))
    .map((p) => ({ path: p, id: `ds-guideline-${posix.basename(p, ".html")}` }));
  const kits: Kit[] = kitNames(root).map((kit) => {
    const files = walk(root, join(root, "ui_kits", kit, "screens")).filter((f) =>
      f.endsWith(".js"),
    );
    const indexPath = join(root, "ui_kits", kit, "index.html");
    const registry = (exists(indexPath) ? kitRegistry(read(indexPath)) : null) ?? [];
    // A file belongs to one screen only: the entry that bears its name, otherwise the first that names it.
    const entries = registry
      .filter((e) => e.render)
      .map((e) => ({ e, file: screenFile(root, kit, e, files) }))
      .filter((x): x is { e: KitEntry; file: string } => x.file !== null);
    const claimed = new Map<string, KitEntry>();
    for (const x of [
      ...entries.filter((y) => posix.basename(y.file, ".js") === y.e.id),
      ...entries.filter((y) => posix.basename(y.file, ".js") !== y.e.id),
    ])
      if (!claimed.has(x.file)) claimed.set(x.file, x.e);
    const screens: Screen[] = [...claimed]
      .toSorted((a, b) => (a[1].id < b[1].id ? -1 : 1))
      .map(([file, e]) => {
        const text = read(join(root, file));
        return {
          screen: e.id,
          file,
          text,
          header: screenHeader(text),
          row: invScreens.find((r) => r["kit"] === kit && r["screen"] === e.id),
          id: `ds-screen-${kit}.${e.id}`,
        };
      });
    return {
      kit,
      readme: has(`ui_kits/${kit}/README.md`) ? `ui_kits/${kit}/README.md` : null,
      id: `ds-kit-${kit}`,
      screens,
    };
  });
  const copies = templateCopyFolders(root);
  const templates = [
    ...new Set(
      walk(root, join(root, "templates"))
        .filter((p) => /^templates\/[^/]+\/[^/]+\.dc\.html$/.test(p))
        .map((p) => p.split("/")[1]!),
    ),
  ]
    .filter((slug) => !copies.has(`templates/${slug}`))
    .toSorted()
    .flatMap((slug) => {
      const path = walk(root, join(root, "templates", slug)).find((p) =>
        /^templates\/[^/]+\/[^/]+\.dc\.html$/.test(p),
      );
      return path ? [{ slug, path, id: `ds-template-${slug}` }] : [];
    });
  const tokens = walk(root, join(root, "tokens"))
    .filter((p) => /^tokens\/[^/]+\.css$/.test(p))
    .map((p) => {
      const name = posix.basename(p, ".css");
      return { name, path: p, id: `ds-tokens-${name}`, names: tokenNames(read(join(root, p))) };
    });
  const rules = has("RULES.md") ? parseRules(read(join(root, "RULES.md"))) : [];
  return {
    has,
    classPrefix,
    components,
    modules,
    cards,
    guidelines,
    kits,
    templates,
    tokens,
    rules,
    decisions: has(DECISIONS) ? readDecisions(root) : { parts: [], entries: [], back: [] },
    libraries: readLibraries(root),
  };
}

// ── Distant artwork: what each file repeats from the others ────────────────
/** What each readme section repeats (the sections the kit's template has; the others only with `@depicts`). */
const README_DEPS: Record<string, string[]> = {
  foundations: ["tokens", "guidelines"],
  surfaces: ["ui_kits"],
  "kits-and-templates": ["ui_kits/*", "templates"],
  content: ["RULES.md#CNT"],
  "product-principles": ["RULES.md#PRD"],
};
/** The token files a category's guideline card repeats: `tokens/<prefix>*.css`. */
const CARD_TOKENS: Record<string, string[]> = {
  colors: ["color"],
  color: ["color"],
  states: ["color"],
  type: ["type", "typography", "font"],
  typography: ["type", "typography", "font"],
  fonts: ["font", "type", "typography"],
  font: ["font", "type", "typography"],
  spacing: ["spacing", "space"],
  space: ["spacing", "space"],
  layout: ["layout", "spacing", "space"],
  shape: ["shape", "radius", "radii"],
  radius: ["shape", "radius", "radii"],
  radii: ["shape", "radius", "radii"],
  elevation: ["elevation", "shadow", "shape"],
  motion: ["motion", "animation"],
  icons: ["icon"],
  iconography: ["icon"],
};

const citedRules = (text: string): string[] =>
  [...new Set([...text.matchAll(new RegExp(RULE_ID_SOURCE, "g"))].map((m) => m[0]))].map(
    (id) => `RULES.md#${id}`,
  );

/** The Markdown of `[start, end)` of the code parts (fenced blocks and excerpts), where a marker is an example. */
const codeRanges = (text: string): [number, number][] =>
  [...text.matchAll(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$|`[^`\n]+`/gm)].map((m) => [
    m.index,
    m.index + m[0].length,
  ]);

/** The text of each readme section, by `<!-- ds:section <anchor> -->`, up to the next anchor. */
function readmeSections(text: string): Record<string, string> {
  const marks = [...text.matchAll(/<!--\s*ds:section\s+([\w-]+)\s*-->/g)];
  return Object.fromEntries(
    marks.map((m, i) => [
      m[1]!,
      text.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1]!.index : text.length),
    ]),
  );
}

/** The dependencies a file adds with `<!-- @depicts a b c -->` (in Markdown, anything in code is an example). */
function depicts(text: string, file = ""): string[] {
  const code = file.endsWith(".md") ? codeRanges(text) : [];
  return [...text.matchAll(/<!--\s*@depicts\s+([\s\S]*?)-->/g)]
    .filter((m) => !code.some(([a, b]) => m.index >= a && m.index < b))
    .flatMap((m) => m[1]!.trim().split(/\s+/))
    .filter(Boolean);
}

/**
 * The distant artwork that has an identity in the graph and what each depends on: `readme.md#<section>`, `SKILL.md`,
 * `ui_kits/<kit>/README.md`, `guidelines/<category>-*.html` and `thumbnail.html`.
 */
// oxlint-disable-next-line eslint/complexity -- 18, predates the rule; revisit when the function changes
function farArtifacts(root: string): { id: string; deps: string[] }[] {
  const out: { id: string; deps: string[] }[] = [];
  const add = (id: string, deps: string[], explicit: string[] = []) =>
    out.push({ id, deps: [...new Set([...deps, ...explicit])] });
  const has = (rel: string): boolean => exists(join(root, rel));
  if (has("readme.md"))
    for (const [a, text] of Object.entries(readmeSections(read(join(root, "readme.md"))))) {
      const own = depicts(text, "readme.md");
      const typed = a === "foundations" ? [`tokens#typed:readme.md#${a}`] : [];
      if (README_DEPS[a] || own.length)
        add(`readme.md#${a}`, [...(README_DEPS[a] ?? []), ...typed, ...citedRules(text)], own);
    }
  if (has("SKILL.md")) {
    const text = read(join(root, "SKILL.md"));
    add(
      "SKILL.md",
      ["ui_kits", "templates", "RULES.md#ids", ...citedRules(text)],
      depicts(text, "SKILL.md"),
    );
  }
  for (const k of kitNames(root)) {
    const f = `ui_kits/${k}/README.md`;
    if (has(f)) add(f, [`ui_kits/${k}`], depicts(read(join(root, f)), f));
  }
  const tokenFiles = walk(root, join(root, "tokens")).filter((p) => /^tokens\/[^/]+\.css$/.test(p));
  for (const f of walk(root, join(root, "guidelines")).filter((p) =>
    /^guidelines\/[^/]+\.html$/.test(p),
  )) {
    const text = read(join(root, f));
    const cat = /^([a-z0-9]+)-/.exec(posix.basename(f))?.[1] ?? "";
    const prefixes = CARD_TOKENS[cat] ?? (cat ? [cat] : []);
    // A card repeats the names its token files declare and the values it types.
    const deps = [
      ...tokenFiles
        .filter((t) => prefixes.some((x) => posix.basename(t).startsWith(x)))
        .flatMap((t) => [`${t}#names`, `${t}#typed:${f}`]),
      ...citedRules(text),
    ];
    const own = depicts(text);
    if (deps.length || own.length) add(f, deps, own);
  }
  if (has("thumbnail.html"))
    add("thumbnail.html", ["tokens/"], depicts(read(join(root, "thumbnail.html"))));
  return out;
}

// ── The declarations ──────────────────────────────────────────────────────────
/** The files at the design-system root that the generator reads (inputs, when they exist). */
const INPUT_FILES = [
  "RULES.md",
  "SKILL.md",
  "ds.config.json",
  "inventory.md",
  "readme.md",
  "thumbnail.html",
];
/** The patterns the generator scans (each one with a `/`, because the engine matches a pattern without `/` against the
 *  name at any depth): a new file that matches one makes the old declaration stale, like a changed or removed input. */
const INPUT_GLOBS = [
  "docs/decisions.md",
  "docs/decisions/*.md",
  "docs/libraries.md",
  "components/*/*.card.html",
  "components/*/*.css",
  "components/*/*.d.ts",
  "components/*/*.jsx",
  "components/*/*.prompt.md",
  "guidelines/*.html",
  "templates/*/*.dc.html",
  "templates/*/copies.json",
  "tokens/*.css",
  "ui_kits/*/README.md",
  "ui_kits/*/index.html",
  "ui_kits/*/screens/**/*.js",
];
const globRe = (pattern: string): RegExp => new RegExp(`^${globRegex(pattern)}$`);
const INPUT_RES = INPUT_GLOBS.map(globRe);

interface Relation {
  declared_by: string;
  key: string;
  type: string;
  origin: string;
  source: Unit;
  target: Target;
  source_lifecycle: string | null;
  state: string | null;
  applied_by: string | null;
}
interface Artifact {
  id: string;
  path: string;
  kind: string;
  lifecycle: string;
  parts?: string[];
}

const one = (id: string, key: string | null = null): { src: Unit; key: string } => ({
  src: key ? unit(id, key) : unit(id),
  key: key ? `${id}#${key}` : id,
});
const kitAll = (k: Kit): string[] => [...(k.readme ? [k.id] : []), ...k.screens.map((s) => s.id)];
const isDs = (name: string): boolean => name.startsWith("design-system-");

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The text of the design system's `_ds_graph.json` at `root`, as `ds build` writes it. */
// oxlint-disable-next-line eslint/complexity -- 94, predates the rule; revisit when the function changes
function generate(root: string, version: string): string {
  const M = readModel(root);
  const arts: Artifact[] = [];
  const art = (id: string, path: string, kind: string, lifecycle = "active", parts?: string[]) =>
    arts.push({ id, path, kind, lifecycle, ...(parts ? { parts } : {}) });
  if (M.has("readme.md")) art("design_system", "readme.md", "document");
  if (M.has("SKILL.md")) art("ds-skill", "SKILL.md", "document");
  if (M.has("RULES.md")) art("ds-rules", "RULES.md", "document");
  if (M.has(DECISIONS))
    art(
      "ds-decisions",
      DECISIONS,
      "document",
      "active",
      M.decisions.parts.length ? M.decisions.parts : undefined,
    );
  if (M.libraries) art("ds-libraries", LIBRARIES, "document");
  for (const c of M.components) {
    art(c.id, c.jsx, "component", c.row ? lifeOf(c.row["status"]) : "active");
    if (c.dts) art(`${c.id}-contract`, c.dts, "document");
    if (c.notes) art(`${c.id}-notes`, c.notes, "document");
  }
  for (const m of M.modules)
    art(m.id, m.jsx, "component", m.row ? lifeOf(m.row["status"]) : "active");
  for (const c of M.cards) art(c.id, c.path, "document");
  for (const g of M.guidelines) art(g.id, g.path, "document");
  for (const k of M.kits) {
    if (k.readme) art(k.id, k.readme, "document");
    for (const s of k.screens)
      art(s.id, s.file, "code_file", s.row ? lifeOf(s.row["status"]) : "active");
  }
  for (const t of M.templates) art(t.id, t.path, "document");
  for (const t of M.tokens) art(t.id, t.path, "code_file");
  if (M.has("thumbnail.html")) art("ds-thumbnail", "thumbnail.html", "document");
  const ids = new Set(arts.map((a) => a.id));
  const byPath = new Map(arts.map((a) => [a.path, a.id]));

  const rels: Relation[] = [];
  const relation = (
    declaredBy: string,
    key: string,
    type: string,
    origin: string,
    source: Unit,
    tgt: Target,
    extra: {
      source_lifecycle?: string | null;
      state?: string | null;
      applied_by?: string | null;
    } = {},
  ) => {
    if (rels.some((x) => x.declared_by === declaredBy && x.key === key)) return;
    rels.push({
      declared_by: declaredBy,
      key,
      type,
      origin,
      source,
      target: tgt,
      source_lifecycle: extra.source_lifecycle ?? null,
      state: extra.state ?? null,
      applied_by: extra.applied_by ?? null,
    });
  };

  const componentNamed = (n: string) => M.components.find((c) => c.name === n);
  const moduleNamed = (n: string) =>
    M.modules.find((m) => m.name === n || `${m.name}.jsx` === n || m.exports.includes(n));
  const ruleIds = new Set(M.rules.map((r) => r.id));
  const libRows = M.libraries ?? [];
  const screenAt = (kit: string, rest: string) =>
    M.kits
      .find((x) => x.kit === kit)
      ?.screens.find((s) => s.file === `ui_kits/${kit}/${rest}` || s.screen === rest) ?? null;

  // What an `Affects` item names: a rule code, a component or module, `ui_kits/<kit>…`, `LIB-<n>` or the path of an
  // artwork (`tokens/colors.css`, `templates/<t>/`, `thumbnail.html`; a folder or a pattern with `*` names every
  // artwork it holds).
  // oxlint-disable-next-line eslint/complexity -- 24, predates the rule; revisit when the function changes
  const affected = (name: string): { src: Unit; key: string }[] => {
    if (RULE_CODE.test(name)) return ruleIds.has(name) ? [one("ds-rules", name)] : [];
    const c = componentNamed(name);
    if (c) return [one(c.id)];
    const m = moduleNamed(name);
    if (m) return [one(m.id)];
    if (LIB_CODE.test(name))
      return ids.has("ds-libraries") && libRows.some((r) => r.id === name)
        ? [one("ds-libraries", name)]
        : [];
    let k: RegExpMatchArray | null;
    if ((k = name.match(/^ui_kits\/([^/#]+)#([\w-]+)$/))) {
      const sc = screenAt(k[1]!, k[2]!);
      return sc ? [one(sc.id)] : [];
    }
    if ((k = name.match(/^ui_kits\/([^/#]+)\/?$/))) {
      const kit = M.kits.find((x) => x.kit === k![1]);
      return kit?.readme ? [one(kit.id)] : [];
    }
    if ((k = name.match(/^ui_kits\/([^/#*]+)\/([^*]+)$/))) {
      const sc = screenAt(k[1]!, k[2]!);
      if (sc) return [one(sc.id)];
      const kit = M.kits.find((x) => x.kit === k![1]);
      return kit?.readme ? [one(kit.id)] : [];
    }
    if ((k = name.match(/^templates\/([^/*]+)(?:\/.*)?$/)) && ids.has(`ds-template-${k[1]}`))
      return [one(`ds-template-${k[1]}`)];
    const hit = byPath.get(name);
    if (hit) return [one(hit)];
    if (
      /^[\w.-]+(?:\/[\w.*-]*)+$|^[\w-]+\/?$/.test(name) &&
      (name.includes("*") || name.endsWith("/"))
    ) {
      const re = name.includes("*") ? globRe(name) : null;
      const dir = name.replace(/\/?$/, "/");
      return arts
        .filter((a) => (re ? re.test(a.path) : a.path.startsWith(dir)))
        .map((a) => one(a.id));
    }
    return [];
  };

  // Rules: Origin and Applies to.
  const appliesPairs = new Set<string>();
  for (const r of M.rules) {
    const life = r.lifecycle !== "active" ? r.lifecycle : null;
    for (const raw of splitItems(r.origin)) {
      const c = classify(raw);
      if (c.kind === "address")
        relation(
          "ds-rules",
          `origin:${r.id}:${c.value}`,
          "derives_from",
          "declared",
          unit("ds-rules", r.id),
          target(c.value),
          { source_lifecycle: life },
        );
      else if (c.kind === "dsd")
        relation(
          "ds-rules",
          `origin:${r.id}:ds-decisions#${c.value}`,
          "derives_from",
          "declared",
          unit("ds-rules", r.id),
          target(`ds-decisions#${c.value}`),
          { source_lifecycle: life },
        );
    }
    for (const raw of splitItems(r.appliesTo, { commas: true })) {
      const name = raw.replace(/^`|`$/g, "").trim();
      const c = componentNamed(name);
      const m = !c ? moduleNamed(name) : undefined;
      // A component or module by name; the path of another artwork (`tokens/colors.css`, `templates/<t>/`, a
      // folder) by the artwork it holds, the rule itself apart. The key: the name as written for a component
      // or module (`applies:<RULE>:<Name>`); the id of each artwork a path covers (`applies:<RULE>:<artwork id>`).
      const byName: [string, string][] = c ? [[c.id, name]] : m ? [[m.id, name]] : [];
      const byPathItem: [string, string][] =
        !byName.length && PATHISH.test(name)
          ? affected(name)
              .map((a) => a.key)
              .filter((k) => !k.includes("#") && k !== "ds-rules")
              .map((id): [string, string] => [id, id])
          : [];
      for (const [src, keyName] of [...byName, ...byPathItem]) {
        if (appliesPairs.has(`${r.id}|${src}`)) continue; // the same artwork named twice: one relation
        appliesPairs.add(`${r.id}|${src}`);
        relation("ds-rules", `applies:${r.id}:${keyName}`, "derives_from", "declared", unit(src), {
          artifact: { id: "ds-rules" },
          selector: { kind: "anchor", value: r.id },
        });
      }
    }
  }

  // The sources of the inventory, of components and of modules.
  for (const x of [...M.components, ...M.modules]) {
    if (!x.row || x.row["source"] === undefined) continue;
    for (const raw of splitItems(x.row["source"], { commas: true })) {
      const c = classify(raw);
      if (c.kind === "address")
        relation(
          x.id,
          `source:${c.value}`,
          "derives_from",
          "declared",
          unit(x.id),
          target(c.value),
        );
    }
  }

  // The kit screens: the header, the components used, the imports.
  for (const k of M.kits)
    for (const s of k.screens) {
      if (s.header !== null)
        for (const raw of splitItems(s.header)) {
          const c = classify(raw);
          if (c.kind === "address")
            relation(
              s.id,
              `header:${c.value}`,
              "derives_from",
              "declared",
              unit(s.id),
              target(c.value),
            );
        }
      const code = s.text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const c of M.components)
        if (
          new RegExp(
            `<${c.name}\\b|\\bwindow\\.${c.name}\\b|\\bNS\\.${c.name}\\b|[{,]\\s*${c.name}\\s*[,}]`,
          ).test(code)
        )
          relation(s.id, `uses:${c.name}`, "depends_on", "extracted", unit(s.id), {
            artifact: { id: c.id },
            selector: null,
          });
      for (const spec of bareImports(s.text)) {
        const row = packageOf(spec, libRows);
        if (row && LIB_CODE.test(row.id) && PACKAGE.test(row.package))
          relation(
            s.id,
            `import:${row.package}`,
            "depends_on",
            "extracted",
            unit(s.id),
            target(`ds-libraries#${row.id}`),
          );
      }
    }

  // Components: their files, their tokens, their imports.
  const prefix = M.classPrefix;
  const groupCss = new Map<string, Block[]>();
  for (const c of M.components) {
    if (c.dts)
      relation(c.id, "contract", "requires_reading", "extracted", unit(c.id), {
        artifact: { id: `${c.id}-contract` },
        selector: null,
      });
    if (c.notes)
      relation(c.id, "notes", "requires_reading", "extracted", unit(c.id), {
        artifact: { id: `${c.id}-notes` },
        selector: null,
      });
    const used = new Set(varUses(c.text));
    // The component's rules in the group's stylesheet: the blocks whose selector names the class `.<prefix>-<block>`.
    const cssRel = `components/${c.group}/${c.group}.css`;
    if (prefix && M.has(cssRel)) {
      if (!groupCss.has(cssRel)) groupCss.set(cssRel, parseBlocks(read(join(root, cssRel))));
      const block = c.name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
      const cls = new RegExp(`\\.${prefix.replace(/[^\w-]/g, "")}-${block}(?=$|[^\\w-]|--|__)`);
      for (const b of groupCss.get(cssRel)!)
        if (cls.test(b.prelude)) for (const u of varUses(b.body)) used.add(u);
    }
    for (const t of M.tokens)
      if ([...used].some((n) => t.names.has(n)))
        relation(c.id, `tokens:${t.name}`, "depends_on", "extracted", unit(c.id), {
          artifact: { id: t.id },
          selector: null,
        });
    for (const spec of bareImports(c.text)) {
      const row = packageOf(spec, libRows);
      if (row && LIB_CODE.test(row.id) && PACKAGE.test(row.package))
        relation(
          c.id,
          `import:${row.package}`,
          "depends_on",
          "extracted",
          unit(c.id),
          target(`ds-libraries#${row.id}`),
        );
    }
  }
  for (const m of M.modules)
    for (const spec of bareImports(m.text)) {
      const row = packageOf(spec, libRows);
      if (row && LIB_CODE.test(row.id) && PACKAGE.test(row.package))
        relation(
          m.id,
          `import:${row.package}`,
          "depends_on",
          "extracted",
          unit(m.id),
          target(`ds-libraries#${row.id}`),
        );
    }

  // Decisions: Affects, Amends, Back to the sources.
  for (const e of M.decisions.entries) {
    if (!e.code) continue;
    if (e.affects)
      for (const raw of splitItems(e.affects, { commas: true })) {
        const name = raw
          .replace(/^`|`$/g, "")
          .replace(/[.]$/, "")
          .replace(/\s*\([^()]*\)$/, "")
          .replace(/^`|`$/g, "")
          .trim();
        for (const a of affected(name)) {
          // A rule is a unit of `ds-rules`: its lifecycle (a proposed rule is still being written) goes with it.
          const rule =
            a.src.artifact === "ds-rules" && a.src.selector
              ? M.rules.find((x) => x.id === a.src.selector!.value)
              : undefined;
          relation(
            "ds-decisions",
            `affects:${e.code}:${a.key}`,
            "derives_from",
            "declared",
            a.src,
            { artifact: { id: "ds-decisions" }, selector: { kind: "anchor", value: e.code } },
            { source_lifecycle: rule && rule.lifecycle !== "active" ? rule.lifecycle : null },
          );
        }
      }
    for (const am of e.amends) {
      const c = classify(am.address);
      if (c.kind === "address")
        relation(
          "ds-decisions",
          `amends:${e.code}:${c.value}`,
          "amends",
          "declared",
          unit("ds-decisions", e.code),
          target(c.value),
          {
            state: am.applied ? "applied" : "pending",
            applied_by: am.applied && APPLIED_BY.test(am.applied) ? am.applied : null,
          },
        );
    }
  }
  for (const b of M.decisions.back) {
    if (!b.graph || !b.address) continue;
    const c = classify(b.address);
    if (c.kind === "address")
      relation(
        "ds-decisions",
        `amends:${b.code}:${c.value}`,
        "amends",
        "declared",
        unit("ds-decisions", b.code),
        target(c.value),
        { state: "pending" },
      );
  }

  // Libraries: the Stack that authorizes each one.
  for (const r of libRows) {
    if (!LIB_CODE.test(r.id)) continue;
    for (const raw of splitItems(r.stack)) {
      const c = classify(raw);
      if (c.kind === "address")
        relation(
          "ds-libraries",
          `stack:${r.id}:${c.value}`,
          "derives_from",
          "declared",
          unit("ds-libraries", r.id),
          target(c.value),
        );
    }
  }

  // Distant artwork: what each one repeats, as relations of the artwork or of the readme section.
  const ruleCodes = (layer: string) =>
    M.rules.filter((r) => !r.archived && r.id.startsWith(`${layer}-`)).map((r) => r.id);
  const tokenAll = () => M.tokens.map((t) => t.id);
  const inFolder = (dir: string) =>
    arts
      .filter((a) => a.path.startsWith(dir) || (a.parts ?? []).some((p) => p.startsWith(dir)))
      .map((a) => a.id);
  // oxlint-disable-next-line eslint/complexity -- 24, predates the rule; revisit when the function changes
  const depAddresses = (spec: string): string[] => {
    let m: RegExpMatchArray | null;
    if (spec === "tokens" || spec.startsWith("tokens#")) return tokenAll();
    if ((m = spec.match(/^tokens\/([^#/]+)\.css(?:#.*)?$/)))
      return ids.has(`ds-tokens-${m[1]}`) ? [`ds-tokens-${m[1]}`] : [];
    if (spec === "guidelines") return M.guidelines.map((g) => g.id);
    if (spec === "templates") return M.templates.map((t) => t.id);
    if (spec === "ui_kits") return M.kits.filter((k) => k.readme).map((k) => k.id);
    if (spec === "ui_kits/*") return M.kits.flatMap(kitAll);
    if ((m = spec.match(/^ui_kits\/([^/#]+)#([\w-]+)$/))) {
      const s = screenAt(m[1]!, m[2]!);
      return s ? [s.id] : [];
    }
    if ((m = spec.match(/^ui_kits\/([^/#]+)\/?$/))) {
      const k = M.kits.find((x) => x.kit === m![1]);
      return k ? kitAll(k) : [];
    }
    if (spec === "RULES.md" || spec === "RULES.md#ids")
      return ids.has("ds-rules") ? ["ds-rules"] : [];
    if ((m = spec.match(/^RULES\.md#(.+)$/)))
      return /-\d{3}$/.test(m[1]!)
        ? ruleIds.has(m[1]!)
          ? [`ds-rules#${m[1]}`]
          : []
        : ruleCodes(m[1]!).map((c) => `ds-rules#${c}`);
    const relPath = spec.replace(/^\.\//, "");
    const abs = join(root, relPath);
    if (relPath.endsWith("/") || isDir(abs)) return inFolder(relPath.replace(/\/?$/, "/"));
    const owned = byPath.get(relPath);
    if (owned) return [owned];
    return isFile(abs) && !relPath.startsWith("..") ? [`path:${relPath}`] : [];
  };
  const farOwner = (id: string): { by: string; src: Unit; sec: string } | null => {
    let m: RegExpMatchArray | null;
    if ((m = id.match(/^readme\.md#(.+)$/)))
      return ids.has("design_system")
        ? { by: "design_system", src: unit("design_system", m[1]!), sec: m[1]! }
        : null;
    if (id === "SKILL.md")
      return ids.has("ds-skill") ? { by: "ds-skill", src: unit("ds-skill"), sec: "-" } : null;
    if ((m = id.match(/^ui_kits\/([^/]+)\/README\.md$/)))
      return ids.has(`ds-kit-${m[1]}`)
        ? { by: `ds-kit-${m[1]}`, src: unit(`ds-kit-${m[1]}`), sec: "-" }
        : null;
    if ((m = id.match(/^guidelines\/(.+)\.html$/)))
      return ids.has(`ds-guideline-${m[1]}`)
        ? { by: `ds-guideline-${m[1]}`, src: unit(`ds-guideline-${m[1]}`), sec: "-" }
        : null;
    if (id === "thumbnail.html")
      return ids.has("ds-thumbnail")
        ? { by: "ds-thumbnail", src: unit("ds-thumbnail"), sec: "-" }
        : null;
    return null;
  };
  for (const a of farArtifacts(root)) {
    const owner = farOwner(a.id);
    if (!owner) continue;
    for (const addr of [...new Set(a.deps.flatMap(depAddresses))].toSorted()) {
      if (addr === owner.by) continue;
      const tgt: Target = addr.startsWith("path:")
        ? { artifact: { path: addr.slice(5) }, selector: null }
        : target(addr);
      relation(
        owner.by,
        `depicts:${owner.sec}:${addr.replace(/^path:/, "")}`,
        "derives_from",
        "declared",
        owner.src,
        tgt,
      );
    }
  }

  // The inputs: every file the generator reads (those matching its patterns), in path order.
  const inputs = walk(
    root,
    root,
    (rel, name) =>
      /^(node_modules|\.git|_tools|_dev|scratch|uploads)(\/|$)/.test(rel) || name.startsWith("."),
  )
    .filter((rel) => INPUT_FILES.includes(rel) || INPUT_RES.some((re) => re.test(rel)))
    .toSorted()
    .map((rel) => ({ path: rel, sha256: sha256(readFileSync(join(root, rel))) }));
  arts.sort((a, b) => byText(a.id, b.id));
  rels.sort((a, b) => byText(a.declared_by, b.declared_by) || byText(a.key, b.key));
  const data = {
    declarations_format: 1,
    generator: { name: GENERATOR, version },
    inputs,
    inputs_digest: `sha256:${createHash("sha256").update(canonicalJson(inputs), "utf8").digest("hex")}`,
    input_globs: INPUT_GLOBS,
    artifacts: arts,
    relations: rels,
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

export interface DsGraphOptions {
  /** The kit version that goes in `generator.version`; without it, the design system's `_tools/VERSION`, otherwise `KIT_VERSION`. */
  version?: string;
}

/** The text of the design system's `_ds_graph.json` at `<root>/<folder>` (the folder relative to the project root). */
export function generateDsGraph(
  root: string,
  folder: string,
  options: DsGraphOptions = {},
): string {
  const dsRoot = join(root, folder);
  project = root;
  try {
    let version = options.version;
    if (version === undefined) {
      const own = join(dsRoot, "_tools", "VERSION");
      const said = isFile(own) ? read(own).trim() : "";
      version = VERSION.test(said) ? said : KIT_VERSION;
    }
    return generate(dsRoot, version);
  } finally {
    project = "";
  }
}

/**
 * The design systems in the folder, as the profiles recognize them (`design-system-*` at the root and
 * `*-docs/foundation/design-system-*`), those with a `ds.config.json`: paths relative to the root, in order.
 */
export function findDesignSystems(root: string): string[] {
  const dirsOf = (rel: string): string[] => {
    const abs = join(root, rel);
    if (!isDir(abs) || lstatSync(abs).isSymbolicLink()) return [];
    return readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  };
  const found: string[] = [];
  for (const name of dirsOf("")) {
    if (isDs(name)) found.push(name);
    else if (name.endsWith("-docs"))
      for (const sub of dirsOf(`${name}/foundation`))
        if (isDs(sub)) found.push(`${name}/foundation/${sub}`);
  }
  return found.filter((folder) => isFile(join(root, folder, "ds.config.json"))).toSorted();
}

/**
 * Generates the `_ds_graph.json` of each design system in the folder and writes only what differs; returns the written
 * paths. The folder is a path of the project (`.`, the project itself), and nothing is written outside the project.
 */
export function writeDsGraphs(root: string, dossier = ".", options: DsGraphOptions = {}): string[] {
  const written: string[] = [];
  const systems = findDesignSystems(join(root, dossier));
  const own = (folder: string) => posix.join(dossier, folder);
  // each destination before anything is read or written: a file the CLI generates is never a link
  requireInside(
    root,
    systems.map((folder) => join(own(folder), GRAPH_FILE)),
    "refuse",
  );
  for (const folder of systems) {
    const rel = `${folder}/${GRAPH_FILE}`;
    const abs = join(root, own(folder), GRAPH_FILE);
    const text = generateDsGraph(root, own(folder), options);
    if (isFile(abs) && read(abs) === text) continue;
    writeInside(root, join(own(folder), GRAPH_FILE), text);
    written.push(rel);
  }
  return written;
}
