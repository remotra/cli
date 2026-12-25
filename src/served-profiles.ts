// The reading profiles of `graph/profiles/` say what `remotra sync` reads and sends. They are files of the project, and
// anybody who prepares the project can change them, so before it reads a document the CLI asks Remotra whether each one is as
// Remotra gave it. Only the digest of the file goes in the question, never its text. No answer is kept: the folder may have
// been prepared by somebody else, and so may anything written in it.
import { createHash, randomUUID } from "node:crypto";
import type { LoadedProfile } from "./graph/facts.ts";
import { canonicalJson } from "./graph/markdown.ts";
import { CLI_VERSION } from "./version.ts";

/** The stages that have a profile: a file with another name is none of ours. */
const STAGES = new Set(["docs", "design", "dev"]);

/**
 * The digest of what a profile says: the spaces, the line ends and the order of the keys change nothing of it. `null` when it
 * is no profile.
 */
export function profileDigest(raw: LoadedProfile["raw"]): string | null {
  if (raw === null) return null;
  try {
    return createHash("sha256").update(canonicalJson(raw)).digest("hex");
  } catch {
    // nested beyond what can be walked
    return null;
  }
}

export type ProfilesQuestion =
  /** No profile in the folder: nothing to ask. */
  | { readonly kind: "none" }
  /** Files that are not ours, whatever Remotra would say: no profile inside, or a name that is of no stage. */
  | { readonly kind: "not_ours"; readonly names: readonly string[] }
  | { readonly kind: "ask"; readonly names: readonly string[]; readonly body: unknown };

export function profilesQuestion(profiles: readonly LoadedProfile[]): ProfilesQuestion {
  const asked = profiles.map(({ name, raw }) => ({ stage: name, digest: profileDigest(raw) }));
  const wrong = asked.filter(({ stage, digest }) => digest === null || !STAGES.has(stage));
  if (wrong.length) return { kind: "not_ours", names: wrong.map(({ stage }) => stage) };
  if (!asked.length) return { kind: "none" };
  return {
    kind: "ask",
    names: asked.map(({ stage }) => stage),
    body: {
      contract_version: "cli/1",
      cli_version: CLI_VERSION,
      client_request_id: randomUUID(),
      purpose: "remotra sync",
      profiles: asked,
    },
  };
}

/** The names Remotra does not know, among the ones asked; `null` when the answer is not one, and then nothing is known. */
export function unknownIn(
  reply: Readonly<Record<string, unknown>>,
  names: readonly string[],
): string[] | null {
  const { unknown } = reply;
  if (!Array.isArray(unknown)) return null;
  return unknown.every((name): name is string => names.includes(name as string)) ? unknown : null;
}
