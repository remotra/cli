// The declaration files (`_ds_graph.json`; a port of the graph engine's, 2.2.0): the identity and relations of files that
// cannot have frontmatter, and `declaration_stale` when an input changed after generation. Paths are relative to the
// folder of the file and do not leave it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { staysInside } from "../inside.ts";
import { canonicalJson, isRecord, sha256Hex } from "./markdown.ts";
import { PatternSet } from "./profiles.ts";
import type { DeclarationFile } from "./relations.ts";

export interface LoadedDeclarations {
  files: DeclarationFile[];
  diagnostics: {
    code: string;
    severity: "error" | "warning";
    path: string;
    entity: string | null;
  }[];
  /** The SHA-256 of the inputs of each file, for the batch's `declarations[].inputs_digest`. */
  inputsDigest: Map<string, string>;
}

function inside(folder: string, rel: string): string | null {
  const joined = posix.normalize(folder ? posix.join(folder, rel) : rel).replace(/\/+$/, "");
  if (joined.startsWith("../") || joined === ".." || joined === ".") return null;
  if (folder && !(joined === folder || joined.startsWith(`${folder}/`))) return null;
  return joined;
}

function fileSha(root: string, rel: string): string | null {
  const path = join(root, rel);
  try {
    if (!staysInside(root, rel)) return null;
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) return null;
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
}

/** The paths that a declarations file lists (artifact or part), read even if the profile excludes them. */
export function declaredPaths(root: string, declPaths: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const rel of declPaths) {
    const folder = posix.dirname(rel) === "." ? "" : posix.dirname(rel);
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(join(root, rel), "utf8"));
    } catch {
      continue;
    }
    const arts = isRecord(data) && Array.isArray(data["artifacts"]) ? data["artifacts"] : [];
    for (const art of arts) {
      if (!isRecord(art)) continue;
      for (const item of [art["path"], ...(Array.isArray(art["parts"]) ? art["parts"] : [])]) {
        if (typeof item !== "string") continue;
        const joined = inside(folder, item);
        if (joined) out.add(joined);
      }
    }
  }
  return out;
}

const validArtifact = (a: unknown): a is Record<string, string> =>
  isRecord(a) &&
  typeof a["id"] === "string" &&
  typeof a["path"] === "string" &&
  typeof a["kind"] === "string" &&
  typeof a["lifecycle"] === "string";

// oxlint-disable-next-line eslint/complexity -- 40, predates the rule; revisit when the function changes
export function loadDeclarations(root: string, declPaths: readonly string[]): LoadedDeclarations {
  const files: DeclarationFile[] = [];
  const diagnostics: LoadedDeclarations["diagnostics"] = [];
  const inputsDigest = new Map<string, string>();
  for (const rel of [...declPaths].toSorted()) {
    const folder = posix.dirname(rel) === "." ? "" : posix.dirname(rel);
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(join(root, rel), "utf8"));
    } catch {
      diagnostics.push({
        code: "declarations_invalid",
        severity: "error",
        path: rel,
        entity: null,
      });
      continue;
    }
    if (
      !isRecord(data) ||
      data["declarations_format"] !== 1 ||
      !Array.isArray(data["artifacts"]) ||
      !Array.isArray(data["relations"]) ||
      !Array.isArray(data["inputs"]) ||
      typeof data["inputs_digest"] !== "string" ||
      !data["artifacts"].every(validArtifact)
    ) {
      diagnostics.push({
        code: "declarations_invalid",
        severity: "error",
        path: rel,
        entity: null,
      });
      continue;
    }
    const item: DeclarationFile = { path: rel, artifacts: [], relations: [] };
    const ids = new Set<string>();
    for (const art of data["artifacts"] as Record<string, unknown>[]) {
      const id = art["id"] as string;
      const target = inside(folder, art["path"] as string);
      if (target === null) {
        diagnostics.push({
          code: "declaration_path_outside",
          severity: "error",
          path: rel,
          entity: id,
        });
        continue;
      }
      const parts: string[] = [];
      let bad = false;
      for (const part of (art["parts"] as string[] | undefined) ?? []) {
        const p = inside(folder, part);
        if (p === null) {
          diagnostics.push({
            code: "declaration_path_outside",
            severity: "error",
            path: rel,
            entity: id,
          });
          bad = true;
          break;
        }
        parts.push(p);
      }
      if (bad) continue;
      if (ids.has(id)) {
        diagnostics.push({
          code: "declarations_invalid",
          severity: "error",
          path: rel,
          entity: id,
        });
        continue;
      }
      ids.add(id);
      item.artifacts.push({
        id,
        path: target,
        kind: art["kind"] as string,
        lifecycle: art["lifecycle"] as string,
        parts,
      });
    }
    const seen = new Set<string>();
    for (const raw of data["relations"] as unknown[]) {
      const r = raw as Record<string, unknown>;
      const ok =
        isRecord(r) &&
        typeof r["declared_by"] === "string" &&
        typeof r["key"] === "string" &&
        typeof r["type"] === "string" &&
        isRecord(r["target"]) &&
        isRecord(r["source"]) &&
        typeof (r["source"] as Record<string, unknown>)["artifact"] === "string" &&
        isRecord((r["target"] as Record<string, unknown>)["artifact"]) &&
        (r["origin"] === "declared" || r["origin"] === "extracted");
      if (
        !ok ||
        !ids.has(r["declared_by"] as string) ||
        !ids.has((r["source"] as Record<string, string>)["artifact"]!) ||
        seen.has(`${r["declared_by"]}\u0000${r["key"]}`)
      ) {
        diagnostics.push({
          code: "relation_declaration_invalid",
          severity: "error",
          path: rel,
          entity: null,
        });
        continue;
      }
      seen.add(`${r["declared_by"]}\u0000${r["key"]}`);
      const target = r["target"] as Record<string, unknown>;
      let art = { ...(target["artifact"] as Record<string, unknown>) };
      if (typeof art["path"] === "string") {
        const resolved = inside(folder, art["path"]);
        if (resolved === null) {
          diagnostics.push({
            code: "declaration_path_outside",
            severity: "error",
            path: rel,
            entity: r["declared_by"] as string,
          });
          continue;
        }
        art = { path: resolved };
      }
      const declTarget: Record<string, unknown> = { artifact: art };
      if (target["selector"]) declTarget["selector"] = target["selector"];
      const source = r["source"] as Record<string, unknown>;
      item.relations.push({
        key: r["key"] as string, type: r["type"] as string, target: declTarget,
        sourceSelector: (source["selector"] as { kind: string; value: string } | null) ?? null, props: {},
        origin: r["origin"] as string, producer: "declarations", declaredBy: r["declared_by"] as string,
        sourceArtifact: source["artifact"] as string,
        // the engine's `decl_meta`: only the fields present and not null
        sourceLifecycle: typeof r["source_lifecycle"] === "string" ? r["source_lifecycle"] : null,
        amendsState: typeof r["state"] === "string" ? r["state"] : null,
        appliedBy: typeof r["applied_by"] === "string" ? r["applied_by"] : null,
      }); // prettier-ignore
    }
    const stale = staleInputs(root, rel, folder, data);
    if (stale.length)
      diagnostics.push({ code: "declaration_stale", severity: "warning", path: rel, entity: null });
    inputsDigest.set(rel, data["inputs_digest"] as string);
    files.push(item);
  }
  return { files, diagnostics, inputsDigest };
}

function staleInputs(
  root: string,
  rel: string,
  folder: string,
  data: Record<string, unknown>,
): string[] {
  const out: string[] = [];
  if (data["inputs_digest"] !== `sha256:${sha256Hex(canonicalJson(data["inputs"]))}`)
    out.push("inputs_digest");
  const listed = new Set<string>();
  for (const entry of data["inputs"] as { path: string; sha256: string }[]) {
    const target = inside(folder, entry.path);
    if (target === null) {
      out.push(entry.path);
      continue;
    }
    listed.add(target);
    if (fileSha(root, target) !== entry.sha256) out.push(entry.path);
  }
  const globs = (data["input_globs"] as string[] | undefined) ?? [];
  if (globs.length) {
    const patterns = new PatternSet(globs);
    const base = folder ? join(root, folder) : root;
    const walk = (dirAbs: string, prefix: string) => {
      if (!existsSync(dirAbs)) return;
      for (const child of readdirSync(dirAbs, { withFileTypes: true }).toSorted((a, b) =>
        a.name < b.name ? -1 : 1,
      )) {
        const inner = prefix ? `${prefix}/${child.name}` : child.name;
        if (child.isDirectory()) {
          if (!child.name.startsWith(".") && child.name !== "node_modules")
            walk(join(dirAbs, child.name), inner);
          continue;
        }
        const target = folder ? `${folder}/${inner}` : inner;
        if (target === rel || listed.has(target) || !patterns.match(inner)) continue;
        out.push(`${inner} (novo)`);
      }
    };
    walk(base, "");
  }
  return out;
}
