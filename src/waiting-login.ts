// The logins of this machine that wait for the person: `remotra login` asks for the code and ends, so that the agent can
// say it, and `remotra login --open <code>` opens the browser and waits. Between the two, what the server gave to end the
// login (the `device_code`) is kept where the login itself is kept, in an entry of its own, never printed and never in the
// command line. It leaves this machine when the login ends, when it is refused and when its time is over.
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type Kept, type SecretStore, accountKey, credentialsFile } from "./credentials.ts";

export interface WaitingLogin {
  readonly code: string;
  readonly device_code: string;
  /** The page of the authorization, already checked against the API. */
  readonly address: string;
  readonly interval: number;
  /** When the server stops taking the code, in milliseconds. */
  readonly expires_at: number;
  /** The browser was already opened for it. */
  readonly opened?: true;
}
type Waiting = Readonly<Record<string, WaitingLogin>>;
export type WaitingStore = SecretStore<Waiting>;

/** The form of the code: it goes into a command that the agent runs. */
export const isUserCode = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(value);

function isWaitingLogin(value: unknown): value is WaitingLogin {
  const one = value as Partial<WaitingLogin> | null | undefined;
  return (
    isUserCode(one?.code) &&
    typeof one?.device_code === "string" &&
    typeof one.address === "string" &&
    Number.isFinite(one.interval) &&
    Number.isFinite(one.expires_at)
  );
}

export const WAITING: Kept<Waiting> = {
  entry: " (waiting login)",
  file: "waiting-login",
  passing: true,
  whole(value) {
    if (typeof value !== "object" || value === null) return null;
    return Object.fromEntries(Object.entries(value).filter(([code, one]) => isWaitingLogin(one) && one.code === code)); // prettier-ignore
  },
};

/** More than a person has open at once; the keychain of macOS takes a short line. */
const MOST = 8;

type Env = Readonly<Record<string, string | undefined>>;
interface Clock {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** Until when each API has something kept here: no secret, only so that a later command knows there is something to erase. */
const untilFile = (env: Env): string => join(dirname(credentialsFile(env)), "waiting-login.json");

function untilOf(env: Env): Record<string, number> {
  try {
    const all = JSON.parse(readFileSync(untilFile(env), "utf8")) as unknown;
    if (typeof all !== "object" || all === null) return {};
    return Object.fromEntries(Object.entries(all).filter(([, until]) => Number.isFinite(until)));
  } catch {
    return {};
  }
}

function setUntil(env: Env, api: string, until: number | null): void {
  const path = untilFile(env);
  const { [accountKey(api)]: _, ...others } = untilOf(env);
  const all = until === null ? others : { ...others, [accountKey(api)]: until };
  try {
    if (Object.keys(all).length === 0) return rmSync(path, { force: true });
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(all)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  } catch {
    // the folder refused the write: the next `remotra login` erases what is over
  }
}

const LOCK_LOOKS = 60;
const LOCK_LOOK_MS = 50;
const LOCK_OLD_MS = 15_000;

/** One command at a time changes what waits: two folders may start a login at the same moment. */
async function alone<R>(env: Env, clock: Clock, change: () => Promise<R>): Promise<R> {
  const lock = `${untilFile(env)}.lock`;
  let mine = false;
  for (let look = 0; look < LOCK_LOOKS && !mine; look += 1) {
    try {
      mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
      mkdirSync(lock);
      mine = true;
    } catch (error) {
      // a folder that refuses the write has no lock to wait for
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") break;
      try {
        // the lock of a command that was killed
        if (Date.now() - statSync(lock).mtimeMs > LOCK_OLD_MS) rmdirSync(lock);
      } catch {
        // it was let go meanwhile
      }
      await clock.sleep(LOCK_LOOK_MS);
    }
  }
  try {
    return await change();
  } finally {
    if (mine) rmSync(lock, { recursive: true, force: true });
  }
}

/** What waits in a store, or `null` when it did not answer, as a locked keychain: that is not the same as nothing. */
async function answered(store: WaitingStore): Promise<Waiting | null> {
  return (await store.read()) ?? ((await store.isEmpty()) ? {} : null);
}

/** What is still good at this moment. */
const live = (all: Waiting, now: number): Record<string, WaitingLogin> =>
  Object.fromEntries(Object.entries(all).filter(([, one]) => one.expires_at > now));

/** Writes what is left, and erases the entry when nothing is. */
async function put(store: WaitingStore, all: Waiting): Promise<void> {
  if (Object.keys(all).length === 0) await store.erase();
  else await store.write(all);
}

/** What the places of this machine and the clock are, for one API. */
export interface WaitingPlace {
  readonly env: Env;
  readonly api: string;
  readonly stores: readonly WaitingStore[];
  readonly clock: Clock;
}

/** Notes until when there is something to erase, from what the stores have now; one that did not answer keeps its note. */
async function note({ env, api, stores, clock }: WaitingPlace): Promise<void> {
  const until: number[] = [];
  for (const store of stores) {
    const all = await answered(store);
    if (all) until.push(...Object.values(live(all, clock.now())).map((one) => one.expires_at));
    else until.push(...[untilOf(env)[accountKey(api)]].filter((one) => one !== undefined));
  }
  setUntil(env, api, until.length === 0 ? null : Math.max(...until));
}

/** Keeps a login that starts to wait, in the first store that takes it; `false` when none does. */
export function keepWaiting(place: WaitingPlace, login: WaitingLogin): Promise<boolean> {
  return alone(place.env, place.clock, async () => {
    for (const store of place.stores) {
      try {
        const all = await answered(store);
        // what it has would be written over
        if (!all) continue;
        const { [login.code]: _, ...others } = live(all, place.clock.now());
        const newest = Object.entries(others).toSorted(([, a], [, b]) => b.expires_at - a.expires_at).slice(0, MOST - 1); // prettier-ignore
        await store.write({ ...Object.fromEntries(newest), [login.code]: login });
        await note(place);
        return true;
      } catch {
        // the next one
      }
    }
    return false;
  });
}

/** The login that waits on this machine with this code, or `null`: another code, or one whose time is over. */
export async function waitingLogin(
  place: WaitingPlace,
  code: string,
): Promise<WaitingLogin | null> {
  for (const store of place.stores) {
    const all = live((await store.read()) ?? {}, place.clock.now());
    if (Object.hasOwn(all, code)) return all[code]!;
  }
  return null;
}

/** The logins whose page was already opened, and that nobody ended. */
export async function openedLogins(place: WaitingPlace): Promise<readonly WaitingLogin[]> {
  const all: WaitingLogin[] = [];
  for (const store of place.stores)
    all.push(...Object.values(live((await store.read()) ?? {}, place.clock.now())));
  return all.filter((one) => one.opened);
}

/** Takes a login that ended off this machine, and every one whose time is over with it. */
export function dropWaiting(place: WaitingPlace, code: string | null): Promise<void> {
  return alone(place.env, place.clock, async () => {
    for (const store of place.stores) {
      try {
        const before = await store.read();
        if (before === null) continue;
        const left = live(before, place.clock.now());
        if (code !== null) delete left[code];
        if (Object.keys(left).length !== Object.keys(before).length || Object.keys(left).length === 0) await put(store, left); // prettier-ignore
      } catch {
        // a store that refuses: what is left there is good for nothing after its time
      }
    }
    await note(place);
  });
}

/** The APIs with a login that nobody ended and whose time is over. */
export const overdueApis = (env: Env, now: number): string[] =>
  Object.entries(untilOf(env)).flatMap(([api, until]) => (until <= now ? [api] : []));
