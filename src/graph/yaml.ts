// The frontmatter read the way the source graph engine reads it: PyYAML 6 with the engine's strict `SafeLoader`. `js-yaml`
// 5.5.0 only does the syntactic parsing (`parseEvents`/`eventsToAst`, with the minimal schema); the resolution of scalars
// and the construction are those of PyYAML's YAML 1.1, with the engine's refusals: alias, repeated key (by Python
// equality: `1`, `1.0` and `true` are the same key), unhashable key, `<<` and `=`.
//
// Known and accepted deviation: PyYAML builds `!!binary`, `!!set`, `!!omap` and `!!pairs`, but the engine then cannot
// write the digest (bytes and set do not become JSON); here they are refused on reading, with the same code.
import { type Node, eventsToAst, FAILSAFE_SCHEMA, parseEvents } from "js-yaml";
import { GraphError, PyFloat, pyStrip } from "./markdown.ts";

const MAX_BYTES = 256 * 1024;
const TAG = "tag:yaml.org,2002:";

const BOOL_RE = /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/;
const NULL_RE = /^(?:~|null|Null|NULL|)$/;
const INT_RE =
  /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;
const FLOAT_RE =
  /^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const TIMESTAMP_RE =
  /^(?:[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]|[0-9][0-9][0-9][0-9]-[0-9][0-9]?-[0-9][0-9]?(?:[Tt]|[ \t]+)[0-9][0-9]?:[0-9][0-9]:[0-9][0-9](?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9][0-9]?(?::[0-9][0-9])?))?)$/;
const TIMESTAMP_PARTS =
  /^([0-9][0-9][0-9][0-9])-([0-9][0-9]?)-([0-9][0-9]?)(?:(?:[Tt]|[ \t]+)([0-9][0-9]?):([0-9][0-9]):([0-9][0-9])(?:\.([0-9]*))?(?:[ \t]*(Z|([-+])([0-9][0-9]?)(?::([0-9][0-9]))?))?)?$/;

/** The YAML date, which the engine writes with `isoformat` and, as a key, with Python's `str`. */
export class PyDate {
  readonly iso: string;
  readonly str: string;
  constructor(iso: string, str: string) {
    this.iso = iso;
    this.str = str;
  }
  toJSON(): string {
    return this.iso;
  }
}

const pad = (value: string | number, width = 2) => String(value).padStart(width, "0");

function timestamp(text: string): PyDate {
  const m = TIMESTAMP_PARTS.exec(text);
  if (!m) throw new GraphError("yaml_invalid", "timestamp");
  const date = `${m[1]}-${pad(m[2]!)}-${pad(m[3]!)}`;
  if (m[4] === undefined) return new PyDate(date, date);
  let time = `${pad(m[4])}:${m[5]}:${m[6]}`;
  const fraction = (m[7] ?? "").slice(0, 6).padEnd(6, "0");
  if (m[7] !== undefined && Number(fraction) !== 0) time += `.${fraction}`;
  let tz = "";
  if (m[8] === "Z") tz = "+00:00";
  else if (m[9]) tz = `${m[9]}${pad(m[10]!)}:${m[11] ?? "00"}`;
  return new PyDate(`${date}T${time}${tz}`, `${date} ${time}${tz}`);
}

function integer(text: string): number | bigint {
  let value = text.replaceAll("_", "");
  let sign = 1n;
  if (value[0] === "-") sign = -1n;
  if ("+-".includes(value[0]!)) value = value.slice(1);
  let result: bigint;
  if (value === "0") result = 0n;
  else if (value.startsWith("0b")) result = BigInt(value);
  else if (value.startsWith("0x")) result = BigInt(value);
  else if (value.startsWith("0")) result = BigInt(`0o${value.slice(1)}`);
  else if (value.includes(":")) {
    result = 0n;
    for (const digit of value.split(":")) result = result * 60n + BigInt(digit);
  } else result = BigInt(value);
  result *= sign;
  return result >= BigInt(Number.MIN_SAFE_INTEGER) && result <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(result)
    : result;
}

function float(text: string): PyFloat {
  let value = text.replaceAll("_", "").toLowerCase();
  let sign = 1;
  if (value[0] === "-") sign = -1;
  if ("+-".includes(value[0]!)) value = value.slice(1);
  if (value === ".inf") return new PyFloat(sign * Infinity);
  if (value === ".nan") return new PyFloat(NaN);
  if (value.includes(":")) {
    let result = 0;
    for (const digit of value.split(":")) result = result * 60 + Number(digit);
    return new PyFloat(sign * result);
  }
  return new PyFloat(sign * Number(value));
}

const boolean = (text: string): boolean => ["yes", "true", "on"].includes(text.toLowerCase());

function resolvePlain(text: string): string {
  const first = text[0] ?? "";
  if (BOOL_RE.test(text)) return "bool";
  if ("-+0123456789.".includes(first) && INT_RE.test(text)) return "int";
  if ("-+0123456789.".includes(first) && FLOAT_RE.test(text)) return "float";
  if ((first === "" || "~nN".includes(first)) && NULL_RE.test(text)) return "null";
  if ("0123456789".includes(first) && TIMESTAMP_RE.test(text)) return "timestamp";
  if (text === "<<") return "merge";
  if (text === "=") return "value";
  return "str";
}

function tagName(tag: string): string {
  if (tag.startsWith("!!")) return tag.slice(2);
  if (tag.startsWith("!<") && tag.endsWith(">")) tag = tag.slice(2, -1);
  return tag.startsWith(TAG) ? tag.slice(TAG.length) : `!${tag}`;
}

type Value =
  string | number | bigint | boolean | null | PyFloat | PyDate | Value[] | Map<string, Value>;

interface Context {
  /** Block scalars that end at the end of the text: without the final newline, like PyYAML without a trailing `\n`. */
  readonly blockAtEnd: Set<Node>;
}

// oxlint-disable-next-line eslint/complexity -- 25, predates the rule; revisit when the function changes
function construct(node: Node, ctx: Context): Value {
  if (node.kind === "alias")
    throw new GraphError("yaml_invalid", "aliases YAML não são permitidos no frontmatter");
  const explicit = node.tagged ? tagName(node.tag) : null;
  if (node.kind === "sequence") {
    if (explicit && explicit !== "seq")
      throw new GraphError("yaml_invalid", `tag ${explicit} não suportada`);
    return node.items.map((item) => construct(item, ctx));
  }
  if (node.kind === "mapping") {
    if (explicit && explicit !== "map")
      throw new GraphError("yaml_invalid", `tag ${explicit} não suportada`);
    const out = new Map<string, Value>();
    const seen = new Set<string>();
    for (const { key, value } of node.items) {
      const k = construct(key, ctx);
      if (k === "<<" && key.kind === "scalar" && !key.tagged && key.style === 1)
        throw new GraphError("yaml_invalid", "merge YAML (<<) não é aceito");
      const identity = hashKey(k);
      if (seen.has(identity)) throw new GraphError("yaml_invalid", "chave YAML duplicada");
      seen.add(identity);
      out.set(pyStr(k), construct(value, ctx));
    }
    return out;
  }
  let text = node.value;
  if (ctx.blockAtEnd.has(node) && text.endsWith("\n")) text = text.slice(0, -1);
  const kind = explicit ?? (node.style === 1 ? resolvePlain(text) : "str");
  switch (kind) {
    case "str":
      return text;
    case "null":
      return null;
    case "bool":
      return boolean(text);
    case "int":
      return integer(text);
    case "float":
      return float(text);
    case "timestamp":
      return timestamp(text);
    default:
      throw new GraphError("yaml_invalid", `could not determine a constructor for the tag ${kind}`);
  }
}

/** Python dictionary key equality: `True == 1 == 1.0`; lists and maps are not hashable. */
function hashKey(value: Value): string {
  if (Array.isArray(value) || value instanceof Map)
    throw new GraphError("yaml_invalid", "chave YAML não hashável");
  if (typeof value === "boolean") return `n:${value ? 1 : 0}`;
  if (typeof value === "number" || typeof value === "bigint") return `n:${value}`;
  if (value instanceof PyFloat)
    return Number.isNaN(value.value)
      ? `nan:${Math.random()}`
      : `n:${Number.isInteger(value.value) ? BigInt(value.value) : value.value}`;
  if (value instanceof PyDate) return `d:${value.str}`;
  if (value === null) return "null";
  return `s:${value}`;
}

/** Python's `str()`, which the engine applies to each key. */
function pyStr(value: Value): string {
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value instanceof PyFloat) return value.toJSON();
  if (value instanceof PyDate) return value.str;
  return String(value);
}

/** To the engine's JSON: a map becomes an object (in text order, like a `dict`), a date becomes `isoformat`. */
function jsonable(value: Value): unknown {
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [k, jsonable(v)]));
  if (Array.isArray(value)) return value.map(jsonable);
  if (value instanceof PyDate) return value.iso;
  return value;
}

/** The frontmatter (the text between the `---`), read as the engine reads it; a refusal is `GraphError` `yaml_invalid`. */
export function loadFrontmatter(raw: string, source: string): unknown {
  if (Buffer.byteLength(raw, "utf8") > MAX_BYTES)
    throw new GraphError("yaml_too_large", `${source}: frontmatter acima de 256 KiB`);
  let documents;
  try {
    const events = parseEvents(raw, { filename: source });
    documents = eventsToAst(events, { source: raw, schema: FAILSAFE_SCHEMA });
    const blockAtEnd = new Set<Node>();
    const tail = pyStrip(raw).length ? raw.trimEnd().length : 0;
    const scalars = events.filter((e) => e.type === 4);
    const nodes: Node[] = [];
    const visit = (node: Node | null) => {
      if (!node) return;
      if (node.kind === "scalar") nodes.push(node);
      else if (node.kind === "sequence") node.items.forEach(visit);
      else if (node.kind === "mapping")
        node.items.forEach(({ key, value }) => (visit(key), visit(value)));
    };
    for (const document of documents) visit(document.contents);
    for (const [index, event] of scalars.entries()) {
      const style = (event as { style: number }).style;
      if (
        (style === 4 || style === 5) &&
        (event as { valueEnd: number }).valueEnd >= tail &&
        nodes[index]
      )
        blockAtEnd.add(nodes[index]);
    }
    if (documents.length > 1) throw new GraphError("yaml_invalid", "mais de um documento YAML");
    const contents = documents[0]?.contents ?? null;
    return contents === null ? null : jsonable(construct(contents, { blockAtEnd }));
  } catch (error) {
    if (error instanceof GraphError)
      throw new GraphError("yaml_invalid", `${source}: YAML inválido: ${error.message}`);
    throw new GraphError("yaml_invalid", `${source}: YAML inválido: ${(error as Error).message}`);
  }
}
