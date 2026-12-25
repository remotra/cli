// Checks a record of `graph/records/` against the graph engine's record schema (2.2.0), copied in `schemas/` with the
// payload schema it references; a reference to another schema of the engine is accepted as is (a declared limit). Only
// the keywords both schemas use: an unknown keyword is an error, never a silent pass. The `pre-commit` hook and the
// tests use it.
import payload from "./schemas/payload.schema.json" with { type: "json" };
import records from "./schemas/records.schema.json" with { type: "json" };

type Schema = Record<string, unknown>;
const DOCS: Record<string, Schema> = {
  "remotra:graph/records.schema.json": records as Schema,
  "remotra:graph/payload.schema.json": payload as Schema,
};
const KNOWN = new Set(["type", "additionalProperties", "required", "properties", "const", "$ref", "pattern", "maxItems", "minItems", "items", "minLength", "maxLength", "enum", "oneOf", "anyOf", "allOf", "not", "if", "then", "else", "minimum", "format", "description", "title"]); // prettier-ignore
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function resolveRef(ref: string, doc: string): [Schema, string] {
  const [file, pointer] = ref.split("#") as [string, string];
  const base = file ? file : doc;
  // a schema of the engine not copied here (`graph-metadata`, `project`): accepted as is, a declared limit
  if (!DOCS[base]) return [{}, base];
  let node: unknown = DOCS[base];
  for (const part of pointer.split("/").filter(Boolean)) node = (node as Schema)[part];
  if (!node) throw new Error(`ref desconhecida ${ref}`);
  return [node as Schema, base];
}

const typeOk = (t: string, v: unknown): boolean =>
  t === "object" ? typeof v === "object" && v !== null && !Array.isArray(v)
  : t === "array" ? Array.isArray(v)
  : t === "string" ? typeof v === "string"
  : t === "integer" ? Number.isInteger(v)
  : t === "number" ? typeof v === "number"
  : t === "boolean" ? typeof v === "boolean"
  : t === "null" ? v === null
  : false; // prettier-ignore

/** The errors (path and reason) of the value against the schema; empty when it is valid. */
// oxlint-disable-next-line eslint/complexity -- 49, test or operations script; predates the rule; revisit when the function changes
export function validate(value: unknown, schema: Schema, doc: string, path = "$"): string[] {
  const errors: string[] = [];
  for (const key of Object.keys(schema))
    if (!KNOWN.has(key)) throw new Error(`palavra ${key} sem suporte`);
  if (schema["$ref"]) {
    const [target, base] = resolveRef(schema["$ref"] as string, doc);
    errors.push(...validate(value, target, base, path));
  }
  if (schema["type"] !== undefined) {
    const types = Array.isArray(schema["type"]) ? (schema["type"] as string[]) : [schema["type"] as string]; // prettier-ignore
    if (!types.some((t) => typeOk(t, value))) return [...errors, `${path}: tipo`];
  }
  if ("const" in schema && JSON.stringify(schema["const"]) !== JSON.stringify(value)) errors.push(`${path}: const`); // prettier-ignore
  if (schema["enum"] && !(schema["enum"] as unknown[]).some((e) => JSON.stringify(e) === JSON.stringify(value))) errors.push(`${path}: enum`); // prettier-ignore
  if (typeof value === "string") {
    if (schema["pattern"] && !new RegExp(schema["pattern"] as string, "u").test(value)) errors.push(`${path}: pattern`); // prettier-ignore
    if (schema["minLength"] !== undefined && [...value].length < (schema["minLength"] as number)) errors.push(`${path}: minLength`); // prettier-ignore
    if (schema["maxLength"] !== undefined && [...value].length > (schema["maxLength"] as number)) errors.push(`${path}: maxLength`); // prettier-ignore
    if (schema["format"] === "date-time" && !DATE_TIME.test(value))
      errors.push(`${path}: date-time`);
  }
  if (typeof value === "number" && schema["minimum"] !== undefined && value < (schema["minimum"] as number)) errors.push(`${path}: minimum`); // prettier-ignore
  if (Array.isArray(value)) {
    if (schema["maxItems"] !== undefined && value.length > (schema["maxItems"] as number)) errors.push(`${path}: maxItems`); // prettier-ignore
    if (schema["minItems"] !== undefined && value.length < (schema["minItems"] as number)) errors.push(`${path}: minItems`); // prettier-ignore
    if (schema["items"]) value.forEach((v, n) => errors.push(...validate(v, schema["items"] as Schema, doc, `${path}[${n}]`))); // prettier-ignore
  }
  if (typeOk("object", value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema["properties"] ?? {}) as Record<string, Schema>;
    for (const r of (schema["required"] ?? []) as string[]) if (!(r in obj)) errors.push(`${path}.${r}: required`); // prettier-ignore
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) errors.push(...validate(v, props[k], doc, `${path}.${k}`));
      else if (schema["additionalProperties"] === false)
        errors.push(`${path}.${k}: additionalProperties`);
    }
  }
  if (schema["allOf"]) for (const s of schema["allOf"] as Schema[]) errors.push(...validate(value, s, doc, path)); // prettier-ignore
  if (schema["anyOf"] && !(schema["anyOf"] as Schema[]).some((s) => !validate(value, s, doc, path).length)) errors.push(`${path}: anyOf`); // prettier-ignore
  if (schema["oneOf"] && (schema["oneOf"] as Schema[]).filter((s) => !validate(value, s, doc, path).length).length !== 1) errors.push(`${path}: oneOf`); // prettier-ignore
  if (schema["not"] && !validate(value, schema["not"] as Schema, doc, path).length) errors.push(`${path}: not`); // prettier-ignore
  if (schema["if"]) {
    const branch = !validate(value, schema["if"] as Schema, doc, path).length ? schema["then"] : schema["else"]; // prettier-ignore
    if (branch) errors.push(...validate(value, branch as Schema, doc, path));
  }
  return errors;
}

const RECORDS = "remotra:graph/records.schema.json";
const def = (name: string) => ({ $ref: `${RECORDS}#/$defs/${name}` });

/** The errors of a v3 review record against `#/$defs/reviewV3`. */
export const reviewV3Errors = (record: unknown): string[] =>
  validate(record, def("reviewV3"), RECORDS);

/** The errors of an operation record against `#/$defs/operationRecord`. */
export const operationErrors = (record: unknown): string[] =>
  validate(record, def("operationRecord"), RECORDS);

/** The errors of a record by its folder under `graph/records/`: reviews, operations and attachments; others pass. */
export function recordErrors(folder: string, record: unknown): string[] {
  if (folder === "reviews") return validate(record, def("review"), RECORDS);
  // the folder holds the operation records and the intents of `bindings` and `reconcile`
  if (folder === "operations") return validate(record, { anyOf: [def("operationRecord"), def("operationIntent")] }, RECORDS); // prettier-ignore
  if (folder === "attachments") return validate(record, def("attachment"), RECORDS);
  return [];
}
