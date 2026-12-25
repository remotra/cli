// The API a project's commands talk to. The `init` of an environment that is not production writes `api_origin` in the project's `remotra.json`; the CLI then uses that
// origin for `login`, `sync` and the detached sync of the hooks, and refuses when `REMOTRA_API_URL` or the origin of
// the last login points elsewhere. A production project has no `api_origin`: the CLI behaves as before (the variable,
// the origin of the last login, or production). Only Remotra's own API hosts and this computer are ever accepted, so
// a cloned folder cannot send the CLI, or its facts, to another server.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { storedApiOrigin, withLoginOrigin } from "./login.ts";

type Env = Readonly<Record<string, string | undefined>>;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** `api.remotra.dev` (production) or `api-<environment>.remotra.dev` (staging and the others). */
const REMOTRA_API_HOST = /^api(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\.remotra\.dev$/;

/** The origin, when the value is exactly an acceptable project API origin (no path, no default-port spelling). */
export function projectOriginOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== value) return null;
  if (url.protocol === "https:" && url.port === "" && REMOTRA_API_HOST.test(url.hostname))
    return url.origin;
  if ((url.protocol === "http:" || url.protocol === "https:") && LOOPBACK.has(url.hostname))
    return url.origin;
  return null;
}

export type ProjectApi =
  /** No `api_origin` in the project (or no project): nothing changes. */
  | { readonly kind: "absent" }
  | { readonly kind: "valid"; readonly origin: string }
  | { readonly kind: "invalid"; readonly value: string };

/** The `api_origin` of the `remotra.json` at `root`; an unreadable file is treated as absent (the command says so). */
export function readProjectApi(root: string | null): ProjectApi {
  if (root === null) return { kind: "absent" };
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(root, "remotra.json"), "utf8"));
  } catch {
    return { kind: "absent" };
  }
  if (typeof manifest !== "object" || manifest === null || !("api_origin" in manifest))
    return { kind: "absent" };
  const value = (manifest as { api_origin: unknown }).api_origin;
  const origin = projectOriginOf(value);
  if (origin !== null) return { kind: "valid", origin };
  // a control character in the value never reaches the terminal
  const shown = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  const printable = [...shown].map((c) => (c < " " || (c >= "\u007f" && c <= "\u009f") ? "?" : c));
  return { kind: "invalid", value: printable.join("").slice(0, 200) };
}

const originOf = (value: string): string | null => {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

export type ApiChoice =
  | { readonly kind: "ok"; readonly env: Env }
  /** `api_origin` is not one of the accepted origins. */
  | { readonly kind: "invalid"; readonly value: string }
  /** `REMOTRA_API_URL` names another API than the project's. */
  | { readonly kind: "variable_mismatch"; readonly variable: string; readonly project: string }
  /** The last `remotra login` on this machine was to another API than the project's. */
  | { readonly kind: "login_mismatch"; readonly stored: string; readonly project: string };

/**
 * The environment of a command that talks to the API. `remembers`: the command uses the origin of the last login when
 * nothing else names one (every one but `login`). With a project `api_origin`, the variable may only repeat it, the
 * last login must have been to it, and the run's API becomes it.
 */
export function chooseApi(root: string | null, env: Env, remembers: boolean): ApiChoice {
  const project = readProjectApi(root);
  if (project.kind === "absent") return { kind: "ok", env: remembers ? withLoginOrigin(env) : env };
  if (project.kind === "invalid") return { kind: "invalid", value: project.value };
  const variable = env.REMOTRA_API_URL;
  if (variable && originOf(variable) !== project.origin)
    return { kind: "variable_mismatch", variable: originOf(variable) ?? variable, project: project.origin }; // prettier-ignore
  if (remembers) {
    const stored = storedApiOrigin(env);
    if (stored !== null && stored !== project.origin)
      return { kind: "login_mismatch", stored, project: project.origin };
  }
  return { kind: "ok", env: { ...env, REMOTRA_API_URL: project.origin } };
}
