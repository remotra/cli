// The extraction profiles (`graph/profiles/<stage>.json`): the project receives them from the server's `init`, for its
// method version, and the CLI package carries none. They hold the classes, the keys that become relations, the
// aliases, the anchor marks, the series prefixes and the exclusions, as in graph engine 2.2.0. The profile's regular
// expressions are Python's; those that JS does not read the same refuse the profile.
import { aliasCode, foldKey, KEY_RE } from "./markdown.ts";
import { canonicalJson } from "./markdown.ts";
import { type HeaderBlock, headerBlocks } from "./header-blocks.ts";

export function globRegex(pattern: string): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 3;
      continue;
    }
    if (pattern.startsWith("**", i)) {
      out += ".*";
      i += 2;
      continue;
    }
    const ch = pattern[i]!;
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
    i++;
  }
  return out;
}

const anchored = (p: string) => new RegExp(`^${globRegex(p)}$`);

export function globMatch(path: string, rawPattern: string): boolean {
  const pattern = rawPattern.replace(/\/+$/, "");
  const re = anchored;
  if (!pattern.includes("/"))
    return re(pattern).test(path.split("/").at(-1)!) || re(pattern).test(path);
  return re(pattern).test(path) || re(`${pattern}/**`).test(path);
}

export class PatternSet {
  private readonly name: RegExp | null;
  private readonly path: RegExp | null;
  constructor(patterns: readonly string[]) {
    const nameParts: string[] = [];
    const pathParts: string[] = [];
    for (const raw of patterns) {
      const pattern = raw.replace(/\/+$/, "");
      const body = globRegex(pattern);
      if (!pattern.includes("/")) {
        nameParts.push(body);
        pathParts.push(body);
      } else {
        pathParts.push(body, globRegex(`${pattern}/**`));
      }
    }
    this.name = nameParts.length ? new RegExp(`^(?:${nameParts.join("|")})$`) : null;
    this.path = pathParts.length ? new RegExp(`^(?:${pathParts.join("|")})$`) : null;
  }
  match(path: string): boolean {
    if (this.name && this.name.test(path.split("/").at(-1)!)) return true;
    return Boolean(this.path && this.path.test(path));
  }
}

export interface ProfileClass {
  name: string;
  match: Record<string, unknown>[];
  kind: string | null;
  idRequired: boolean;
  idPattern: RegExp | null;
  idPatternSource: string | null;
  idEqualsKey: string | null;
  anchorsRequired: boolean;
  anchorPattern: RegExp | null;
  strictUnits: boolean;
  lifecycle: { key: string; values: Record<string, string> } | null;
  authority: { key: string; values: Record<string, string> } | null;
  baselineWhen: { key: string; values: unknown[] } | null;
  stateKeys: string[];
}

export interface ProfileRelation {
  key: string;
  type: string;
  direction: string;
  shape: string;
  origin: string;
  absentMarker: string[];
  whenClass: string[] | null;
  context: boolean;
}

export interface Profile {
  name: string;
  stage: string;
  version: string;
  raw: Record<string, unknown>;
  appliesTo: PatternSet;
  exclude: PatternSet | null;
  declarationFiles: PatternSet | null;
  markers: [PatternSet, RegExp][];
  serial: Set<string>;
  classes: ProfileClass[];
  props: Record<string, string>;
  relations: ProfileRelation[];
  documents: Record<string, string>;
  codePrefixes: [string, string][];
  lookups: [RegExp, string, string, string | null][];
  relationKeys: Set<string>;
  /** The blocks of the header that may go, by their key. */
  headerBlocks: ReadonlyMap<string, HeaderBlock>;
}

export class ProfileError extends Error {
  readonly code = "profile_invalid";
}

/** A Python expression in JS: the syntax common to both; `(?P<name>` becomes `(?<name>`. */
export function pyRegex(pattern: string, where: string): RegExp {
  try {
    return new RegExp(pattern.replaceAll("(?P<", "(?<"), "u");
  } catch {
    try {
      return new RegExp(pattern.replaceAll("(?P<", "(?<"));
    } catch {
      throw new ProfileError(`${where}: expressão regular inválida ${JSON.stringify(pattern)}`);
    }
  }
}

const markersOf = (raw: unknown): string[] =>
  !raw ? [] : typeof raw === "string" ? [raw] : (raw as string[]);

// oxlint-disable-next-line eslint/complexity -- 26, predates the rule; revisit when the function changes
export function compileProfile(raw: Record<string, unknown>, name: string): Profile {
  if (
    !raw ||
    typeof raw !== "object" ||
    typeof raw["stage"] !== "string" ||
    !Array.isArray(raw["applies_to"])
  )
    throw new ProfileError(`${name}: perfil fora da forma`);
  const classes: ProfileClass[] = ((raw["classes"] as Record<string, unknown>[] | undefined) ?? []).map((item, idx) => ({
    name: item["name"] as string,
    match: item["match"] as Record<string, unknown>[],
    kind: (item["kind"] as string | undefined) ?? null,
    idRequired: Boolean(item["id_required"]),
    idPattern: item["id_pattern"] ? pyRegex(item["id_pattern"] as string, `classes[${idx}].id_pattern`) : null,
    idPatternSource: (item["id_pattern"] as string | undefined) ?? null,
    idEqualsKey: (item["id_equals_key"] as string | undefined) ?? null,
    anchorsRequired: Boolean(item["anchors_required"]),
    anchorPattern: item["anchor_pattern"] ? pyRegex(item["anchor_pattern"] as string, `classes[${idx}].anchor_pattern`) : null,
    strictUnits: Boolean(item["strict_units"]),
    lifecycle: (item["lifecycle"] as ProfileClass["lifecycle"]) ?? null,
    authority: (item["authority"] as ProfileClass["authority"]) ?? null,
    baselineWhen: (item["baseline_when"] as ProfileClass["baselineWhen"]) ?? null,
    stateKeys: (item["state_keys"] as string[] | undefined) ?? [],
  })); // prettier-ignore
  const names = classes.map((c) => c.name);
  if (new Set(names).size !== names.length) throw new ProfileError(`${name}: classe repetida`);
  const markers = (
    (raw["anchor_markers"] as { paths: string[]; pattern: string }[] | undefined) ?? []
  ).map(
    (item, idx) =>
      [new PatternSet(item.paths), pyRegex(item.pattern, `anchor_markers[${idx}].pattern`)] as [
        PatternSet,
        RegExp,
      ],
  );
  const aliases = (raw["aliases"] as Record<string, unknown> | undefined) ?? {};
  const lookups = ((aliases["lookups"] as Record<string, string>[] | undefined) ?? []).map(
    (item, idx) => {
      if (!names.includes(item["class"]!))
        throw new ProfileError(`${name}: aliases.lookups[${idx}] cita classe ausente`);
      return [
        pyRegex(item["pattern"]!, `aliases.lookups[${idx}]`),
        item["class"]!,
        item["by"]!,
        item["template"] ?? null,
      ] as [RegExp, string, string, string | null];
    },
  );
  const relations: ProfileRelation[] = [];
  const seen = new Set<string>();
  for (const rel of (raw["relations"] as Record<string, unknown>[] | undefined) ?? []) {
    const key = rel["key"] as string;
    if (seen.has(key)) throw new ProfileError(`${name}: relação ${key} repetida`);
    seen.add(key);
    relations.push({
      key, type: rel["type"] as string, direction: (rel["direction"] as string) ?? "forward",
      shape: (rel["shape"] as string) ?? "list", origin: (rel["origin"] as string) ?? "declared",
      absentMarker: markersOf(rel["absent_marker"]), whenClass: (rel["when_class"] as string[] | undefined) ?? null,
      context: (rel["context"] as boolean | undefined) ?? true,
    }); // prettier-ignore
  }
  return {
    name, stage: raw["stage"] as string, version: raw["profile_version"] as string, raw,
    appliesTo: new PatternSet(raw["applies_to"] as string[]),
    exclude: (raw["exclude"] as string[] | undefined)?.length ? new PatternSet(raw["exclude"] as string[]) : null,
    declarationFiles: (raw["declaration_files"] as string[] | undefined)?.length ? new PatternSet(raw["declaration_files"] as string[]) : null,
    markers, serial: new Set((raw["serial_prefixes"] as string[] | undefined) ?? []), classes,
    props: (raw["props"] as Record<string, string> | undefined) ?? {}, relations,
    documents: (aliases["documents"] as Record<string, string> | undefined) ?? {},
    codePrefixes: ((aliases["code_prefixes"] as { from: string; to: string }[] | undefined) ?? []).map((i) => [i.from, i.to]),
    lookups, relationKeys: seen, headerBlocks: headerBlocks(raw["header_blocks"]),
  }; // prettier-ignore
}

function scalar(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return canonicalJson(value);
  return String(value);
}

function frontmatterMatches(fm: Record<string, unknown>, cond: Record<string, unknown>): boolean {
  for (const [key, rule] of Object.entries(cond)) {
    if (!(key in fm)) return false;
    const value = scalar(fm[key]);
    if (Array.isArray(rule)) {
      if (!rule.map(scalar).includes(value)) return false;
    } else if (!pyRegex(rule as string, key).test(value)) return false;
  }
  return true;
}

export function matchClass(
  profile: Profile,
  frontmatter: unknown,
  rel: string,
): ProfileClass | null {
  const fm =
    frontmatter && typeof frontmatter === "object" && !Array.isArray(frontmatter)
      ? (frontmatter as Record<string, unknown>)
      : {};
  for (const cls of profile.classes)
    for (const cond of cls.match) {
      if ("path" in cond && globMatch(rel, cond["path"] as string)) return cls;
      if (
        "frontmatter" in cond &&
        frontmatterMatches(fm, cond["frontmatter"] as Record<string, unknown>)
      )
        return cls;
    }
  return null;
}

export const markersFor = (profile: Profile, rel: string): RegExp[] =>
  profile.markers.filter(([paths]) => paths.match(rel)).map(([, regex]) => regex);

export class ProfileSet {
  readonly profiles: Profile[];
  readonly globBase: string;
  readonly overlaps = new Map<string, string[]>();
  private readonly cache = new Map<string, Profile | null>();
  constructor(profiles: Profile[], globBase: string) {
    this.profiles = profiles.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    this.globBase = globBase.replace(/^\/+|\/+$/g, "");
  }
  rel(path: string): string | null {
    if (!this.globBase) return path;
    const prefix = `${this.globBase}/`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : null;
  }
  private reads(profile: Profile, rel: string): boolean {
    return profile.appliesTo.match(rel) && !(profile.exclude && profile.exclude.match(rel));
  }
  reading(path: string): Profile | null {
    if (this.cache.has(path)) return this.cache.get(path)!;
    const rel = this.rel(path);
    const found = rel === null ? [] : this.profiles.filter((p) => this.reads(p, rel));
    if (found.length > 1) {
      const key = `${found[0]!.name}\u0000${found[1]!.name}`;
      this.overlaps.set(key, [...(this.overlaps.get(key) ?? []), path]);
    }
    const result = found[0] ?? null;
    this.cache.set(path, result);
    return result;
  }
  excluded(path: string): boolean {
    const rel = this.rel(path);
    if (rel === null) return false;
    if (!this.profiles.some((p) => p.exclude && p.exclude.match(rel))) return false;
    return this.reading(path) === null;
  }
  declarationProfile(path: string): Profile | null {
    const rel = this.rel(path);
    if (rel === null) return null;
    return this.profiles.find((p) => p.declarationFiles && p.declarationFiles.match(rel)) ?? null;
  }
}

/** The key after `#`, canonical: the old prefix replaced by the final one and, outside ASCII, the folded form. */
export function canonicalKey(profile: Profile | null, input: string): string {
  const key = profile ? aliasCode(input, profile.codePrefixes) : input;
  // oxlint-disable-next-line no-control-regex -- the whole ASCII range, on purpose
  if (!/^[\x00-\x7f]*$/.test(key) || !KEY_RE.test(key)) {
    const folded = foldKey(key);
    if (folded) return folded;
  }
  return key;
}

export function splitValue(value: string): [string, string | null] {
  const at = value.indexOf("#");
  return at < 0 ? [value.trim(), null] : [value.slice(0, at).trim(), value.slice(at + 1).trim()];
}
