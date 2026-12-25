// The target of a relation as it may leave. A header or a record writes it by hand, and what it writes is of the person: only
// an address goes, in the form the server takes, built here field by field. The relation keeps its identity and its digest,
// which are of what was written.
import { isRecord } from "./markdown.ts";

const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
// oxlint-disable-next-line no-control-regex -- a path with a control character is not one
const PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\u0000-\u001f\u007f\\]{1,1024}$/;
// oxlint-disable-next-line no-control-regex -- an address has no space nor control character
const ADDRESS = /^[^\s\u0000-\u001f\u007f]{1,1200}$/;
const UNIT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const SELECTORS = new Set(["anchor", "criterion", "task", "evidence"]);
const ADDRESSES: Readonly<Record<string, (value: unknown) => boolean>> = {
  id: (value) => typeof value === "string" && DOCUMENT_ID.test(value),
  path: (value) => typeof value === "string" && PATH.test(value),
  external_uri: (value) => typeof value === "string" && ADDRESS.test(value),
  self: (value) => value === true,
};

export interface SentTarget {
  readonly target: Record<string, unknown> | null;
  /** Whether something that was written stays here: another field, or the whole target, when its address is not one. */
  readonly left: boolean;
}

/** One of the four addresses, with a selector or none; any other field stays, and a target whose address is not one goes as none. */
export function sentTarget(raw: Record<string, unknown>): SentTarget {
  const none = { target: null, left: true };
  const { artifact, selector } = raw;
  if (!isRecord(artifact)) return none;
  const named = Object.keys(ADDRESSES).filter((kind) => kind in artifact);
  const kind = named[0];
  if (named.length !== 1 || kind === undefined || !ADDRESSES[kind]!(artifact[kind])) return none;
  const target: Record<string, unknown> = { artifact: { [kind]: artifact[kind] } };
  let left = Object.keys(artifact).length > 1 || Object.keys(raw).some((field) => field !== "artifact" && field !== "selector"); // prettier-ignore
  if (selector !== undefined && selector !== null) {
    if (!isRecord(selector)) return none;
    const { kind: unit, value } = selector;
    // without its selector it would point at the whole document, which nobody wrote
    if (!SELECTORS.has(unit as string) || typeof value !== "string" || !UNIT.test(value)) return none; // prettier-ignore
    target["selector"] = { kind: unit, value };
    left ||= Object.keys(selector).length > 2;
  }
  return { target, left };
}
