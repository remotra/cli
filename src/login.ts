// `remotra login`: the device flow driven by the web app, in two commands. The first
// requests the code, shows it and ends, so that the agent says it to the person. `remotra login --open <code>` opens the
// browser on the "Authorize the remotra CLI" page with the code filled in (without a browser, it prints the address); it
// waits for the person to decide, at the interval the app gave, and stores the token outside the project folder. It also
// renews the token, which `remotra sync` uses.
import { randomUUID } from "node:crypto";
import {
  type CredentialStore,
  type Credentials,
  type StoreOptions,
  type ToolRunner,
  chooseStore,
  fallbackStore,
  isConfigInsideProject,
  toolRunner,
} from "./credentials.ts";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { credentialsFile } from "./credentials.ts";
import { startProgram } from "./program.ts";
import { renewAlone } from "./renewal-lock.ts";
import { CLI_VERSION } from "./version.ts";
import {
  WAITING,
  type WaitingLogin,
  type WaitingPlace,
  dropWaiting,
  isUserCode,
  keepWaiting,
  openedLogins,
  overdueApis,
  waitingLogin,
} from "./waiting-login.ts";

/** The address of the CLI's API; the default is the production one. */
export const DEFAULT_API_URL = "https://api.remotra.dev";

export interface System {
  readonly platform: NodeJS.Platform;
  readonly run: ToolRunner;
  /** Opens the address in the browser; `false` when there is no browser on this machine. */
  readonly openBrowser: (url: string) => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The system's program that opens an address, and what goes before the address. */
export function openerFor(platform: NodeJS.Platform): readonly [string, readonly string[]] {
  if (platform === "darwin") return ["open", []];
  if (platform === "win32") return ["rundll32.exe", ["url.dll,FileProtocolHandler"]];
  return ["xdg-open", []];
}

/** No browser: a remote session (SSH), a Linux without a display; otherwise, the system command that opens the address. */
export function defaultOpenBrowser(env: Env, platform: NodeJS.Platform, cwd = process.cwd()) {
  return (url: string): Promise<boolean> => {
    if (env.SSH_CONNECTION || env.SSH_TTY) return Promise.resolve(false);
    if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return Promise.resolve(false);
    const [command, args] = openerFor(platform);
    return new Promise((resolvePromise) => {
      try {
        const child = startProgram(command, [...args, url], {
          cwd,
          env,
          stdio: "ignore",
          detached: true,
        });
        if (child === null) return resolvePromise(false);
        child.on("error", () => resolvePromise(false));
        child.on("spawn", () => {
          child.unref();
          resolvePromise(true);
        });
      } catch {
        resolvePromise(false);
      }
    });
  };
}

export function defaultSystem(env: Env, cwd = process.cwd()): System {
  return {
    platform: process.platform,
    run: toolRunner(env, cwd),
    openBrowser: defaultOpenBrowser(env, process.platform, cwd),
    sleep: (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)),
    now: () => Date.now(),
  };
}

/** The API of this run; `REMOTRA_API_URL` only outside production (development, test, staging). */
export const apiUrl = (env: Env): string => env.REMOTRA_API_URL || DEFAULT_API_URL;
/** Outside the production API: the environment token and the forced file apply (tests and smoke runs). */
export const isNonProduction = (env: Env): boolean =>
  Boolean(env.REMOTRA_API_URL) &&
  new URL(env.REMOTRA_API_URL as string).origin !== new URL(DEFAULT_API_URL).origin;

/** The file, next to the credentials file in the user's configuration folder (never in a project), where `remotra
 * login` keeps the API origin it logged in to. */
export const loginFile = (env: Env): string => join(dirname(credentialsFile(env)), "login.json");

/** Only an `https:` origin, or `http:` on this computer (development and tests), is ever stored or used. */
function acceptableOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)))
      return url.origin;
  } catch {
    // not an address
  }
  return null;
}

/** The API origin of the last `remotra login` on this machine, or null. */
export function storedApiOrigin(env: Env): string | null {
  try {
    return acceptableOrigin((JSON.parse(readFileSync(loginFile(env), "utf8")) as { api_origin?: unknown }).api_origin); // prettier-ignore
  } catch {
    return null;
  }
}

/** Keeps the API origin of a login that ended well; losing it only means the next command needs REMOTRA_API_URL. */
function rememberApiOrigin(env: Env): void {
  const origin = acceptableOrigin(apiUrl(env));
  if (!origin) return;
  try {
    const path = loginFile(env);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ api_origin: origin })}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  } catch {
    // the configuration folder refused the write: nothing else depends on it
  }
}

/** The run's environment with the API of the last login when REMOTRA_API_URL is absent (the variable still wins). */
export function withLoginOrigin(env: Env): Env {
  if (env.REMOTRA_API_URL) return env;
  const stored = storedApiOrigin(env);
  return stored ? { ...env, REMOTRA_API_URL: stored } : env;
}

/** The email of the account this CLI is logged in to, from the stored authorization, or null. */
export async function loggedInEmail(cwd: string, env: Env, system: System): Promise<string | null> {
  try {
    if (isConfigInsideProject(env, cwd)) return null;
    return (await savedLogin(cwd, env, system))?.credentials.account.email ?? null;
  } catch {
    return null;
  }
}

const storeOptions = (cwd: string, env: Env, system: System): StoreOptions => ({
  apiUrl: apiUrl(env),
  cwd,
  env,
  platform: system.platform,
  run: system.run,
  forceFile: isNonProduction(env) && env.REMOTRA_CREDENTIAL_STORE === "file",
});

export async function storeFor(cwd: string, env: Env, system: System): Promise<CredentialStore> {
  return chooseStore(storeOptions(cwd, env, system));
}

export const envelope = (purpose: string) => ({
  contract_version: "cli/1",
  cli_version: CLI_VERSION,
  client_request_id: randomUUID(),
  purpose,
});

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

async function post(env: Env, path: string, body: Record<string, unknown>): Promise<Reply | null> {
  try {
    const response = await fetch(new URL(path, apiUrl(env)), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const parsed = (await response.json().catch(() => ({}))) as unknown;
    return {
      status: response.status,
      body:
        typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {},
    };
  } catch {
    return null;
  }
}

function credentialsFrom(body: Record<string, unknown>, now: number): Credentials | null {
  const account = body.account as Credentials["account"] | undefined;
  if (
    typeof body.access_token !== "string" ||
    typeof body.refresh_token !== "string" ||
    typeof body.expires_in !== "number" ||
    typeof account?.email !== "string" ||
    typeof account.organization_slug !== "string"
  ) {
    return null;
  }
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expires_at: now + body.expires_in * 1000,
    account: { email: account.email, organization_slug: account.organization_slug },
  };
}

export type LoginResult =
  | { readonly kind: "done"; readonly email: string; readonly file?: string }
  | { readonly kind: "failed" }
  | { readonly kind: "offline" }
  | {
      readonly kind: "outdated";
      readonly minimum: string;
      readonly update: { version: string; integrity: string } | null;
    }
  | { readonly kind: "unsafe_address"; readonly code: string; readonly origin: string }
  | { readonly kind: "config_inside_project" }
  /** No login waits on this machine with that code, or its time is over. */
  | { readonly kind: "not_waiting" }
  /** This machine refuses the save. `after`: the person had authorized by then, and that authorization is lost. */
  | { readonly kind: "cannot_save"; readonly path: string; readonly after: boolean };

/** The stores of this machine, in the order they are tried: the system one, when there is one, and the file. */
async function storesFor(cwd: string, env: Env, system: System): Promise<CredentialStore[]> {
  const first = await storeFor(cwd, env, system);
  // the system store may refuse (a locked keychain in a remote session, the sandbox of an agent): the file then
  return first.kind === "file" ? [first] : [first, fallbackStore({ apiUrl: apiUrl(env), env })];
}

interface Saved {
  readonly store: CredentialStore;
  readonly credentials: Credentials;
}
/**
 * The login of this machine and where it is. The file wins only by the mark a login left in it, when the system store
 * refused it or was not at hand (a remote session), never by a date. One without the mark is of an earlier version: it counts only when the system store answers
 * that it has none, and not when it could not be asked.
 */
async function savedLogin(cwd: string, env: Env, system: System): Promise<Saved | null> {
  const [first, file] = await storesFor(cwd, env, system);
  const inFirst = async (): Promise<Saved | null> => {
    const credentials = await first!.read();
    return credentials && { store: first!, credentials };
  };
  if (!file) return inFirst();
  const kept = await file.read();
  if (kept?.last_login === true) return { store: file, credentials: kept };
  const own = await inFirst();
  if (own || !kept) return own;
  return (await first!.isEmpty()) ? { store: file, credentials: kept } : null;
}

/** The login is in one place: takes the one of this API out of the other. A system store that cannot be read is let be, and
 * then the mark in the file says which one counts. */
async function eraseOthers(stores: readonly CredentialStore[], store: CredentialStore) {
  for (const other of stores)
    if (other.kind !== store.kind && (other.kind === "file" || (await other.read())))
      await other.erase().catch(() => {});
}

/** Saves a new login in the first store that takes it, and leaves it in no other; `null` when none does. */
export async function saveIn(stores: readonly CredentialStore[], credentials: Credentials) {
  const [first, file] = stores;
  for (const store of stores) {
    try {
      // the one in the file goes first: marked, it would win over the new one
      if (store === first && file) await file.erase();
      await store.write(store.kind === "file" ? { ...credentials, last_login: true } : credentials);
      await eraseOthers(stores, store);
      return store;
    } catch {
      // the next one
    }
  }
  return null;
}

/** Whether a login would be saved now: in the file, or in the system store with nothing in the file that has to go. */
export async function canKeepLogin(stores: readonly CredentialStore[]): Promise<boolean> {
  const [first, file] = stores;
  if (!file) return first!.canWrite();
  return (await file.canWrite()) || ((await file.isEmpty()) && (await first!.canWrite()));
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The origin of the web app that matches the API of this run: `https://api.<domain>` -> `https://app.<domain>`,
 * `https://api-<environment>.<domain>` -> `https://app-<environment>.<domain>`. With the API on the same computer
 * (development and tests), the page is there too: `null`, and any `localhost` port is accepted. An API that does not
 * follow the form has no trustworthy app.
 */
export function trustedAppOrigin(api: string): string | null | undefined {
  let parsed: URL;
  try {
    parsed = new URL(api);
  } catch {
    return undefined;
  }
  if (LOOPBACK.has(parsed.hostname)) return null;
  const match = /^api(-[a-z0-9-]+)?\.(.+)$/.exec(parsed.hostname);
  if (parsed.protocol !== "https:" || !match) return undefined;
  return `https://app${match[1] ?? ""}.${match[2]}`;
}

/** The app that goes with the API of this run: with the API on this computer, the app is served by it too. */
export function appOriginOf(env: Env): string | null {
  const api = apiUrl(env);
  const trusted = trustedAppOrigin(api);
  return trusted === undefined ? null : (trusted ?? new URL(api).origin);
}

/** The authorization address only opens if it is `https:` from the API's app origin, or from the computer with the local API. */
export function isSafeVerificationUrl(url: string, api: string): boolean {
  const trusted = trustedAppOrigin(api);
  if (trusted === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (trusted === null)
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") && LOOPBACK.has(parsed.hostname)
    );
  return parsed.protocol === "https:" && parsed.origin === trusted;
}

/**
 * The version to install and the integrity digest that the `cli_version_unsupported` refusal carries: only in the right
 * form (an x.y.z version and a sha512 digest), otherwise `null`, so the agent does not install something the server did
 * not state.
 */
export function refusalUpdate(value: unknown): { version: string; integrity: string } | null {
  const update = value as { version?: unknown; integrity?: unknown } | null | undefined;
  return typeof update?.version === "string" &&
    /^\d+\.\d+\.\d+$/.test(update.version) &&
    typeof update.integrity === "string" &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(update.integrity)
    ? { version: update.version, integrity: update.integrity }
    : null;
}

export interface LoginProgress {
  /** The code and the address, before waiting: the browser opened, or there is no browser. */
  started(code: string, url: string, browserOpened: boolean): void;
}

/** Where the logins that wait for the person are kept: the same places as the login itself, in the same order. */
async function waitingPlace(cwd: string, env: Env, system: System): Promise<WaitingPlace> {
  const options = storeOptions(cwd, env, system);
  const first = await chooseStore(options, WAITING);
  const stores = first.kind === "file" ? [first] : [first, fallbackStore(options, WAITING)];
  return { env, api: apiUrl(env), stores, clock: system };
}

/** Erases the logins that nobody ended, once their time is over. Never stops the command that calls it. */
export async function clearOverdueLogins(cwd: string, env: Env, system: System): Promise<void> {
  try {
    if (isConfigInsideProject(env, cwd)) return;
    for (const api of overdueApis(env, system.now()))
      await dropWaiting(await waitingPlace(cwd, { ...env, REMOTRA_API_URL: api }, system), null);
  } catch {
    // the next command tries again
  }
}

type LoginRefusal = Exclude<LoginResult, { kind: "done" }>;

/**
 * `remotra login`: asks for the code and keeps what ends the login, and nothing else. No browser opens here: an agent
 * says nothing while a command waits, and the person would authorize without having seen the code.
 */
export async function requestLogin(
  cwd: string,
  env: Env,
  system: System,
): Promise<{ readonly kind: "code"; readonly code: string } | LoginResult> {
  // Before requesting the code: if refused after the authorization, the token already issued would be lost.
  if (isConfigInsideProject(env, cwd)) return { kind: "config_inside_project" };
  const refused = { kind: "cannot_save", path: credentialsFile(env), after: false } as const;
  const stores = await storesFor(cwd, env, system);
  if (!(await canKeepLogin(stores))) return refused;
  const place = await waitingPlace(cwd, env, system);
  const before = await endedMeanwhile(place, { cwd, env, system, stores });
  if (before) return before;
  const started = await post(env, "/v1/cli/device", envelope("remotra login"));
  if (!started) return { kind: "offline" };
  if (
    started.body.code === "cli_version_unsupported" &&
    typeof started.body.minimum_version === "string"
  ) {
    return { kind: "outdated", minimum: started.body.minimum_version, update: refusalUpdate(started.body.update) }; // prettier-ignore
  }
  const { device_code, user_code, verification_uri_complete, expires_in, interval } = started.body;
  if (
    started.status !== 200 ||
    typeof device_code !== "string" ||
    !isUserCode(user_code) ||
    typeof verification_uri_complete !== "string" ||
    typeof expires_in !== "number"
  ) {
    return { kind: "failed" };
  }
  // the address the server sends only opens if it belongs to the API's app: on Windows, `FileProtocolHandler` opens
  // schemes and paths
  if (!isSafeVerificationUrl(verification_uri_complete, apiUrl(env))) return unsafe(env, user_code);
  const kept = await keepWaiting(place, {
    code: user_code,
    device_code,
    // the browser gets the address as parsed, never the server's raw string
    address: new URL(verification_uri_complete).href,
    interval: typeof interval === "number" ? interval : 5,
    expires_at: system.now() + expires_in * 1000,
  });
  return kept ? { kind: "code", code: user_code } : refused;
}

const unsafe = (env: Env, code: string): LoginRefusal => ({
  kind: "unsafe_address",
  code,
  origin: trustedAppOrigin(apiUrl(env)) ?? new URL(apiUrl(env)).origin,
});

const stillWaits = ({ status, body }: Reply): boolean =>
  status !== 200 && (body.code === "authorization_pending" || body.code === "rate_limited");

/** One question to the server about a login that waits. */
const askFor = (env: Env, device_code: string) =>
  post(env, "/v1/cli/token", {
    ...envelope("remotra login"),
    grant_type: "device_code",
    device_code,
  });

/**
 * The question of a wait that is taken up again. The server looks at the pace before it looks at the person's answer: too
 * soon after the last question of the wait of before, it says nothing about it, and a second one is needed.
 */
async function askAgain(env: Env, system: System, waiting: WaitingLogin): Promise<Reply | null> {
  const reply = await askFor(env, waiting.device_code);
  if (!reply || reply.status === 200 || reply.body.code !== "rate_limited") return reply;
  await system.sleep(waiting.interval * 1000);
  return askFor(env, waiting.device_code);
}

/**
 * `remotra login --open <code>`: opens the browser and waits for the person. Only the code of a login that waits on this
 * machine counts. An agent may cut the wait short: the same command takes it up again, until the time of the code ends.
 */
// oxlint-disable-next-line eslint/complexity -- the ends of a login, one by one
export async function openLogin(
  cwd: string,
  env: Env,
  system: System,
  progress: LoginProgress,
  code: string | null,
): Promise<LoginResult> {
  if (isConfigInsideProject(env, cwd)) return { kind: "config_inside_project" };
  const place = await waitingPlace(cwd, env, system);
  const waiting = code === null ? null : await waitingLogin(place, code);
  if (!waiting) return { kind: "not_waiting" };
  const stores = await storesFor(cwd, env, system);
  // the first command may have run outside the sandbox of the agent, and this one inside
  if (!(await canKeepLogin(stores)))
    return { kind: "cannot_save", path: credentialsFile(env), after: false };
  if (!isSafeVerificationUrl(waiting.address, apiUrl(env))) return unsafe(env, waiting.code);
  const before = (await savedLogin(cwd, env, system))?.credentials.refresh_token;
  let { interval } = waiting;
  // taken up again: the person may have authorized meanwhile, and then no second page opens
  let reply = waiting.opened ? await askAgain(env, system, waiting) : null;
  if (!reply || stillWaits(reply)) {
    const opened = await system.openBrowser(waiting.address);
    if (!waiting.opened) await keepWaiting(place, { ...waiting, opened: true });
    progress.started(waiting.code, waiting.address, opened);
    reply = null;
  }
  while (reply || system.now() < waiting.expires_at) {
    if (!reply) {
      await system.sleep(interval * 1000);
      reply = await askFor(env, waiting.device_code);
      if (!reply) continue; // the network dropped: try again until the deadline
    }
    const answer = reply;
    reply = null;
    if (stillWaits(answer)) {
      if (answer.body.code === "rate_limited") interval += 5;
      continue;
    }
    const result = await ended(answer, { cwd, env, system, stores, before });
    await dropWaiting(place, waiting.code);
    return result;
  }
  await dropWaiting(place, waiting.code);
  return { kind: "failed" };
}

/** The login of a page already opened, when the person authorized it after the agent had cut the wait: no second code. */
async function endedMeanwhile(place: WaitingPlace, on: On): Promise<LoginResult | null> {
  for (const waiting of await openedLogins(place)) {
    const reply = await askAgain(on.env, on.system, waiting);
    if (reply?.status !== 200) continue;
    const result = await ended(reply, { ...on, before: undefined });
    await dropWaiting(place, waiting.code);
    return result;
  }
  return null;
}

/** The machine a login ends on. */
interface On {
  readonly cwd: string;
  readonly env: Env;
  readonly system: System;
  readonly stores: readonly CredentialStore[];
}

/** What the last answer of the server makes of the login. */
async function ended(
  { status, body }: Reply,
  { cwd, env, system, stores, before }: On & { readonly before: string | undefined },
): Promise<LoginResult> {
  if (status === 200) {
    const credentials = credentialsFrom(body, system.now());
    if (!credentials) return { kind: "failed" };
    const store = await saveIn(stores, credentials);
    if (!store) return { kind: "cannot_save", path: credentialsFile(env), after: true };
    rememberApiOrigin(env);
    return done(store, credentials);
  }
  // the code is good once: when the wait of before is still running, it may be ending the login right now
  if (body.code === "unauthorized")
    for (let look = 0; look < LOGIN_LOOKS; look += 1) {
      const saved = await savedLogin(cwd, env, system);
      if (saved && saved.credentials.refresh_token !== before) return done(saved.store, saved.credentials); // prettier-ignore
      await system.sleep(ANOTHER_LOOK_MS);
    }
  return { kind: "failed" };
}

const done = (store: CredentialStore, { account }: Credentials): LoginResult => ({
  kind: "done",
  email: account.email,
  ...(store.kind === "file" && store.location ? { file: store.location } : {}),
});

export type TokenResult =
  | { readonly kind: "token"; readonly token: string; readonly renewable: boolean }
  | { readonly kind: "none" }
  | { readonly kind: "disconnected" }
  | { readonly kind: "offline" }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "outdated";
      readonly minimum: string;
      readonly update: { version: string; integrity: string } | null;
    }
  | { readonly kind: "config_inside_project" }
  /** This machine refuses the save, so the renewal was not asked for: the saved login stays good. */
  | { readonly kind: "cannot_save" }
  /** Renewed, and then the save failed, although its trial had passed: the login that is saved is spent. */
  | { readonly kind: "not_saved" };

/** How long a refused renewal waits for the one another command may be saving at this moment, when no lock kept them apart. */
const ANOTHER_LOOKS = 12;
const ANOTHER_LOOK_MS = 250;
/** The same for the code of a login waited for twice, which no lock keeps apart: the other may still wait for the answer of
 * the server, 15 s at most, and then save. */
const LOGIN_LOOKS = 72;

/**
 * The login is of the machine, and the lock of a sync is of its folder: two commands of two projects may renew at once,
 * and the server takes the old token only once. The one it refuses takes what the other saves, a moment later.
 */
async function renewedByAnother(
  cwd: string,
  env: Env,
  system: System,
  spent: Credentials,
): Promise<TokenResult | null> {
  for (let look = 0; look < ANOTHER_LOOKS; look += 1) {
    if (look > 0) await system.sleep(ANOTHER_LOOK_MS);
    // wherever it is now: it may also be a new `remotra login`
    const saved = (await savedLogin(cwd, env, system))?.credentials;
    if (saved && saved.refresh_token !== spent.refresh_token)
      return { kind: "token", token: saved.access_token, renewable: false };
  }
  return null;
}

/** Renews the stored token, unless another command was renewing it: what that one saved is the one to use. */
const refresh = (cwd: string, env: Env, system: System, saved: Saved): Promise<TokenResult> =>
  renewAlone(env, system.sleep, async () => {
    const now = await savedLogin(cwd, env, system);
    if (!now) return { kind: "none" };
    const { credentials } = now;
    return credentials.refresh_token === saved.credentials.refresh_token
      ? renew(cwd, env, system, now)
      : { kind: "token", token: credentials.access_token, renewable: false };
  });

/**
 * Renews the stored token. The server spends the old one when it gives the new one, so whether the new one can be saved is
 * tried first: when it cannot, nothing is asked, and the saved login stays good. A 401, or a 400 (the server refused the
 * request itself), with no other command having renewed it, proves that the CLI was disconnected on the account: any
 * other non-200 response (a 429, a 5xx) is a transient failure, `unavailable`, and the stored token stays. The `cli_version_unsupported` refusal (426, a CLI below the minimum) is neither: it carries the
 * version to install, and the stored token stays.
 */
async function renew(
  cwd: string,
  env: Env,
  system: System,
  { store, credentials }: Saved,
): Promise<TokenResult> {
  if (!(await store.canWrite())) return { kind: "cannot_save" };
  const reply = await post(env, "/v1/cli/token", {
    ...envelope("remotra sync"),
    grant_type: "refresh_token",
    refresh_token: credentials.refresh_token,
  });
  if (!reply) return { kind: "offline" };
  if (
    reply.body.code === "cli_version_unsupported" &&
    typeof reply.body.minimum_version === "string"
  ) {
    return { kind: "outdated", minimum: reply.body.minimum_version, update: refusalUpdate(reply.body.update) }; // prettier-ignore
  }
  if (reply.status === 401 || reply.status === 400)
    return (await renewedByAnother(cwd, env, system, credentials)) ?? { kind: "disconnected" };
  if (reply.status !== 200) return { kind: "unavailable" };
  const renewed = credentialsFrom(reply.body, system.now());
  if (!renewed) return { kind: "disconnected" };
  // a `remotra login` that ended meanwhile is the one that counts, and is not written over
  const now = (await savedLogin(cwd, env, system))?.credentials;
  if (now && now.refresh_token !== credentials.refresh_token)
    return { kind: "token", token: now.access_token, renewable: false };
  try {
    await store.write({
      ...renewed,
      ...(credentials.last_login ? { last_login: true } : {}),
    });
  } catch {
    return { kind: "not_saved" };
  }
  await eraseOthers(await storesFor(cwd, env, system), store);
  return { kind: "token", token: renewed.access_token, renewable: false };
}

/** The token for `remotra sync`: the environment one (only outside production) or the stored one, renewed when it expires. */
export async function currentToken(cwd: string, env: Env, system: System): Promise<TokenResult> {
  if (env.REMOTRA_CLI_TOKEN && isNonProduction(env)) {
    return { kind: "token", token: env.REMOTRA_CLI_TOKEN, renewable: false };
  }
  if (isConfigInsideProject(env, cwd)) return { kind: "config_inside_project" };
  const saved = await savedLogin(cwd, env, system);
  if (!saved) return { kind: "none" };
  const { credentials } = saved;
  if (credentials.expires_at - 60_000 <= system.now()) return refresh(cwd, env, system, saved);
  return { kind: "token", token: credentials.access_token, renewable: true };
}

/** The app refused `refused`, the stored token: renew once (it may have expired on the way), unless another command has
 * renewed it since. */
export async function renewAfterRefusal(
  cwd: string,
  env: Env,
  system: System,
  refused: string,
): Promise<TokenResult> {
  if (isConfigInsideProject(env, cwd)) return { kind: "config_inside_project" };
  const saved = await savedLogin(cwd, env, system);
  if (!saved) return { kind: "none" };
  const { credentials } = saved;
  if (credentials.access_token !== refused)
    return { kind: "token", token: credentials.access_token, renewable: false };
  return refresh(cwd, env, system, saved);
}
