// The renewal of the saved authorization. The server spends the old refresh token when it gives the new one, so a machine
// that cannot save must be found out before asking, and the saved login stays good. The login is of the machine, not of a
// folder: two commands of two projects may renew it at the same moment, and none of them may lose it.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"; // prettier-ignore
import { type Server, type ServerResponse, createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { type CredentialStore, type Credentials, credentialsFile } from "../src/credentials.ts";
import {
  type LoginProgress,
  type LoginResult,
  canKeepLogin,
  currentToken,
  defaultSystem,
  openLogin,
  requestLogin,
  renewAfterRefusal,
  saveIn,
} from "../src/login.ts";
import { cli, removeProject, tempProject } from "./helpers.ts";

const EMAIL = "fulano@exemplo.com";
let server: Server;
let url = "";
/** The one refresh token the server takes now, and the access tokens it still knows. */
let valid = "";
let known = new Set<string>();
let renewals: string[] = [];
let count = 0;
/** Who authorizes the next `remotra login`. */
let authorized: Credentials;
/** What the next renewals wait for after the old token was spent and before the answer leaves. */
let answering: () => Promise<void> = async () => {};

function reply(answer: ServerResponse, status: number, value: unknown) {
  answer.writeHead(status, { "content-type": "application/json" });
  answer.end(JSON.stringify(value));
}
beforeAll(async () => {
  server = createServer((asked, answer) => {
    let text = "";
    asked.on("data", (chunk: Buffer) => (text += chunk.toString()));
    asked.on("end", async () => {
      const send = reply.bind(null, answer);
      if (asked.url === "/v1/cli/device")
        return send(200, { device_code: "d", user_code: "BCDF-GHJK", verification_uri_complete: "http://localhost:5173/cli/BCDF-GHJK", interval: 1, expires_in: 600 }); // prettier-ignore
      if (asked.url === "/v1/cli/token") {
        const { grant_type, refresh_token: given } = JSON.parse(text) as Record<string, string>;
        if (grant_type === "device_code") return send(200, { ...authorized, expires_in: 900 });
        renewals.push(given!);
        if (given !== valid) return send(401, { code: "unauthorized" });
        count += 1;
        valid = `refresh-${count}`;
        const access = `access-${count}`;
        known.add(access);
        const body = { access_token: access, refresh_token: valid, expires_in: 900, account: { email: EMAIL, organization_slug: "org-a" } }; // prettier-ignore
        await answering();
        return send(200, body);
      }
      if (asked.url === "/v1/facts" || asked.url === "/v1/cli/profiles") {
        const token = asked.headers.authorization?.replace("Bearer ", "") ?? "";
        if (!known.has(token)) return send(401, { code: "unauthorized" });
        if (asked.url === "/v1/cli/profiles") return send(200, { unknown: [] });
        return send(200, { generation: 1, accepted: 1, conflicts: [], omitted: [], cli_update: null }); // prettier-ignore
      }
      return send(404, {});
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

const roots: string[] = [];
let config = "";
const env = () => ({ REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file", XDG_CONFIG_HOME: config }); // prettier-ignore
const file = () => credentialsFile(env());
const saved = () => (JSON.parse(readFileSync(file(), "utf8")) as Record<string, Credentials>)[url]!;
const lock = () => join(dirname(file()), "renewal.lock");
const project = () => {
  const root = tempProject({ "dossier/a.md": "# A\n" });
  roots.push(root);
  return root;
};
beforeEach(() => {
  config = tempProject({}, false);
  roots.push(config);
  valid = "refresh-0";
  known = new Set();
  renewals = [];
  count = 0;
  answering = async () => {};
  mkdirSync(dirname(file()), { recursive: true });
  save("access-0", 0);
});
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
});
function save(access: string, expires: number) {
  const credentials: Credentials = { access_token: access, refresh_token: valid, expires_at: expires, account: { email: EMAIL, organization_slug: "org-a" } }; // prettier-ignore
  writeFileSync(file(), JSON.stringify({ [url]: credentials }));
}
/** The waits of the CLI, shortened. */
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.min(ms, 20)));
const system = () => ({ ...defaultSystem(env()), sleep });

/** The system's keychain. `refuses`: it is read and cannot be written, as under an agent's sandbox; `locked`: neither. */
function keychain() {
  const own = { refuses: false, locked: false, item: "" };
  /** What is not the login of this API: the login that waits, by its account. */
  const others = new Map<string, string>();
  const itemOf = (account: string) => (account === url ? own.item : (others.get(account) ?? ""));
  const setItem = (account: string, item: string) => {
    if (account === url) own.item = item;
    else others.set(account, item);
  };
  const put = (credentials: Credentials) => {
    own.item = Buffer.from(JSON.stringify(credentials), "utf8").toString("base64url");
  };
  const run = async (_: string, args: readonly string[], input = "") => {
    if (args[0] === "help") return { code: 0, stdout: "" };
    if (own.locked) return { code: 36, stdout: "" };
    const account = args[args.indexOf("-a") + 1]!;
    if (args[0] === "find-generic-password")
      return { code: itemOf(account) ? 0 : 44, stdout: itemOf(account) };
    if (own.refuses) return { code: 1, stdout: "" };
    if (args[0] === "delete-generic-password") {
      const code = itemOf(account) ? 0 : 44;
      setItem(account, "");
      return { code, stdout: "" };
    }
    const added = /add-generic-password .*-a "([^"]+)" -w (\S+)/.exec(input);
    if (added && !added[1]!.includes("trial")) setItem(added[1]!, added[2]!);
    return { code: 0, stdout: "" };
  };
  const inside = () =>
    own.item
      ? (JSON.parse(Buffer.from(own.item, "base64url").toString("utf8")) as Credentials)
      : null;
  return { own, put, inside, system: { platform: "darwin" as const, run, sleep } };
}

const loginUntil = (expires_at: number): Credentials => ({ access_token: "access-0", refresh_token: valid, expires_at, account: { email: EMAIL, organization_slug: "org-a" } }); // prettier-ignore
const syncWith = (root: string, own: ReturnType<typeof keychain>) => cli(root, ["sync", "--no-wait", "--json"], { REMOTRA_API_URL: url, XDG_CONFIG_HOME: config }, undefined, { system: own.system }); // prettier-ignore

describe("a machine that cannot save", () => {
  it.each([
    ["an expired authorization", () => 0],
    ["one the server refuses in the middle of the upload", () => Date.now() + 600_000],
  ])(
    "%s: nothing is asked of the server, and the saved login still works afterwards",
    async (_, expires) => {
      const root = project();
      await cli(root, ["init"], env());
      const own = keychain();
      own.put(loginUntil(expires()));
      own.own.refuses = true;
      const refused = JSON.parse((await syncWith(root, own)).stdout) as Record<string, unknown>;
      expect(refused).toMatchObject({
        ok: false,
        result: "cannot_save",
        exit_code: EXIT.notExecuted,
      });
      expect(renewals).toEqual([]);
      expect(own.inside()?.refresh_token).toBe("refresh-0");
      // outside the sandbox
      own.own.refuses = false;
      expect(JSON.parse((await syncWith(root, own)).stdout)).toMatchObject({ ok: true });
      expect(own.inside()?.refresh_token).toBe(valid);
    },
  );
});

describe("two commands that renew at the same moment", () => {
  it("both go on, and what is saved is what the server takes", async () => {
    const both = await Promise.all([1, 2].map(() => currentToken(project(), env(), system())));
    expect(both.map(({ kind }) => kind)).toEqual(["token", "token"]);
    for (const one of both) expect(known.has(one.kind === "token" ? one.token : "")).toBe(true);
    expect(saved().refresh_token).toBe(valid);
    expect(readdirSync(dirname(file()))).toEqual(["credentials"]);
  });

  it("the second waits for the first, however long the server takes, and spends nothing", async () => {
    // longer than a refused renewal waits, with the waits of these tests
    answering = () => new Promise((done) => setTimeout(done, 1_500));
    const first = currentToken(project(), env(), system());
    await expect.poll(() => renewals.length, { timeout: 20_000 }).toBe(1);
    const both = await Promise.all([first, currentToken(project(), env(), system())]);
    expect(both.map((one) => one.kind === "token" && one.token)).toEqual(["access-1", "access-1"]);
    expect(renewals).toEqual(["refresh-0"]);
    expect(saved().refresh_token).toBe(valid);
    expect(existsSync(lock())).toBe(false);
  });

  it("one that no lock kept apart, refused before the first has saved, waits for it instead of saying it was disconnected", async () => {
    valid = "refresh-9"; // another command has just spent `refresh-0`, and saves in a moment
    let looks = 0;
    const own = { ...system(), sleep: async () => { looks += 1; if (looks === 2) save("access-9", Date.now() + 600_000); } }; // prettier-ignore
    expect(await currentToken(project(), env(), own)).toMatchObject({ token: "access-9" });
    expect(renewals).toEqual(["refresh-0"]);
  });

  it("when the first ends without having renewed, the second renews", async () => {
    writeFileSync(lock(), String(process.pid));
    const second = currentToken(project(), env(), system());
    await sleep(20);
    expect(renewals).toEqual([]);
    rmSync(lock());
    expect(await second).toMatchObject({ kind: "token", token: "access-1" });
    expect(renewals).toEqual(["refresh-0"]);
  });

  it.each([
    ["whose process is gone", () => writeFileSync(lock(), String(spawnSync(process.execPath, ["-e", ""]).pid))], // prettier-ignore
    ["older than a renewal", () => { writeFileSync(lock(), String(process.pid)); utimesSync(lock(), new Date(0), new Date(0)); }], // prettier-ignore
    ["dated tomorrow, by a clock that was changed", () => { writeFileSync(lock(), String(process.pid)); const tomorrow = new Date(Date.now() + 86_400_000); utimesSync(lock(), tomorrow, tomorrow); }], // prettier-ignore
  ])("the lock of a command that was killed, %s, stops nobody", async (_, leave) => {
    leave();
    expect(await currentToken(project(), env(), system())).toMatchObject({ token: "access-1" });
    expect(existsSync(lock())).toBe(false);
  });

  it.each([
    ["a folder", () => mkdirSync(lock()), true],
    // Windows makes the new file where the link leads: the lock is taken, and what goes at the end is the link alone
    ["a link to nowhere", () => symlinkSync(join(config, "nowhere"), lock()), process.platform !== "win32"], // prettier-ignore
  ])(
    "%s with the name of the lock: the login is renewed, and nobody waits for it",
    async (_, put, stays) => {
      put();
      const waits: number[] = [];
      const own = { ...system(), sleep: async (ms: number) => void waits.push(ms) };
      expect(await currentToken(project(), env(), own)).toMatchObject({ token: "access-1" });
      expect(waits).toEqual([]);
      expect(saved().refresh_token).toBe(valid);
      expect(lstatSync(lock(), { throwIfNoEntry: false })?.isFile(), "left there, or gone").toBe(stays ? false : undefined); // prettier-ignore
    },
  );

  // Windows closes no folder to writing with `chmod`, and the root of a container writes everywhere
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a dead lock that cannot be taken out, as in the sandbox of an agent, is not waited for", async () => {
    const chain = keychain();
    chain.put(loginUntil(0));
    writeFileSync(lock(), "1");
    utimesSync(lock(), new Date(0), new Date(0));
    const waits: number[] = [];
    const own = { ...system(), ...chain.system, sleep: async (ms: number) => void waits.push(ms) };
    chmodSync(dirname(lock()), 0o500);
    try {
      await currentToken(project(), withKeychain(), own);
    } finally {
      chmodSync(dirname(lock()), 0o700);
    }
    expect(renewals).toEqual(["refresh-0"]);
    expect(waits).toEqual([]);
    expect(existsSync(lock())).toBe(true);
  }); // prettier-ignore

  it("one that took too long lets go of its own lock only", async () => {
    answering = async () => writeFileSync(lock(), "1"); // another command took its place
    expect(await currentToken(project(), env(), system())).toMatchObject({ token: "access-1" });
    expect(readFileSync(lock(), "utf8")).toBe("1");
  });

  it("a login read before another command renewed it is not spent again", async () => {
    // it was saved between the reading of this command and its turn
    const own = system();
    let reads = 0;
    const now = () => { reads += 1; if (reads === 1) { valid = "refresh-9"; save("access-9", Date.now() + 600_000); } return Date.now(); }; // prettier-ignore
    expect(await currentToken(project(), env(), { ...own, now })).toMatchObject({ token: "access-9" }); // prettier-ignore
    expect(renewals).toEqual([]);
  });

  it("a folder that takes no lock is not waited for", async () => {
    const chain = keychain();
    chain.put(loginUntil(0));
    writeFileSync(join(config, "no folder"), "");
    const own = { REMOTRA_API_URL: url, XDG_CONFIG_HOME: join(config, "no folder") };
    expect(await currentToken(project(), own, { ...system(), ...chain.system })).toMatchObject({ token: "access-1" }); // prettier-ignore
  });

  it("a command whose token the server refuses takes the one another command has just saved, and spends nothing", async () => {
    valid = "refresh-9";
    save("access-9", Date.now() + 600_000);
    const taken = await renewAfterRefusal(project(), env(), system(), "access-0");
    expect(taken).toEqual({ kind: "token", token: "access-9", renewable: false });
    expect(renewals).toEqual([]);
    // and renews when it is still the one that was refused
    expect(await renewAfterRefusal(project(), env(), system(), "access-9")).toMatchObject({ kind: "token" }); // prettier-ignore
    expect(renewals).toEqual(["refresh-9"]);
  });

  it("a CLI that was really disconnected is still told so", async () => {
    valid = "of nobody";
    expect(await currentToken(project(), env(), system())).toEqual({ kind: "disconnected" });
    expect(renewals).toEqual(["refresh-0"]);
  });
});

/** Each login is of an invented account: which one is used is what these tests look at. */
const of = (email: string, minutes: number, refresh_token = `refresh of ${email}`): Credentials => ({ access_token: `access of ${email}`, refresh_token, expires_at: Date.now() + minutes * 60_000, account: { email, organization_slug: "org-a" } }); // prettier-ignore
const inFile = (value: unknown) => writeFileSync(file(), JSON.stringify({ [url]: value }));
const entries = () => JSON.parse(readFileSync(file(), "utf8")) as Record<string, Credentials>;
const withKeychain = () => ({ REMOTRA_API_URL: url, XDG_CONFIG_HOME: config });
const using = (chain: ReturnType<typeof keychain>) => currentToken(project(), withKeychain(), { ...system(), ...chain.system }); // prettier-ignore
/** The two commands of a login, one after the other. */
async function login(...[cwd, ownEnv, own, progress]: [...Parameters<typeof requestLogin>, LoginProgress]): Promise<LoginResult> {
  const asked = await requestLogin(cwd, ownEnv, own);
  return asked.kind === "code" ? openLogin(cwd, ownEnv, own, progress, asked.code) : asked;
} // prettier-ignore

/** The whole `remotra login`, authorized in the browser as `email`. */
function loginAs(email: string, chain: ReturnType<typeof keychain>) {
  authorized = of(email, 15);
  const own = { ...system(), ...chain.system, openBrowser: async () => true };
  return login(project(), withKeychain(), own, { started: () => {} });
}
const NOBODY = { kind: "none" };
const usesOnly = (email: string) => ({ kind: "token", token: `access of ${email}` });

const storeThat = (kind: "system" | "file", canWrite: boolean, isEmpty: boolean) => ({ kind, canWrite: async () => canWrite, isEmpty: async () => isEmpty }) as CredentialStore; // prettier-ignore

/** A Linux whose keyring is reached from the desktop, and not from an SSH session of the same person. */
function linux() {
  const own = { item: "", locked: false, opensOnTrial: false };
  let waiting = "";
  const run = async (_: string, args: readonly string[], input = "") => {
    if (args[0] === "--version") return { code: 0, stdout: "" };
    const trial = args.some((arg) => arg.includes("trial"));
    if (args[0] === "store" && own.opensOnTrial) own.locked = false;
    if (own.locked) return { code: 1, stdout: "" };
    const waits = args.some((arg) => arg.includes("waiting"));
    const item = waits ? waiting : own.item;
    if (args[0] === "lookup") return { code: item ? 0 : 1, stdout: item };
    const next = args[0] === "store" ? input : "";
    if (!trial && waits) waiting = next;
    if (!trial && !waits) own.item = next;
    return { code: 0, stdout: "" };
  };
  const at = (bus: Record<string, string>) => {
    const ownEnv = { ...withKeychain(), ...bus };
    const ownSystem = {
      ...system(),
      platform: "linux" as const,
      run,
      openBrowser: async () => true,
    };
    return {
      use: () => currentToken(project(), ownEnv, ownSystem),
      login: (email: string) => {
        authorized = of(email, 15);
        return login(project(), ownEnv, ownSystem, { started: () => {} });
      },
    };
  };
  return { own, desktop: at({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/x" }), remote: at({}) };
}

describe("one login, in one place", () => {
  it("a login of a session with no keyring at hand is the last one for the desktop of the same machine too", async () => {
    const { own, desktop, remote } = linux();
    await desktop.login("desk@x.com");
    expect(own.item).not.toBe("");
    await remote.login("remote@x.com");
    for (const place of [desktop, remote]) expect(await place.use()).toMatchObject(usesOnly("remote@x.com")); // prettier-ignore
    // and its renewal, from the desktop, leaves it for both
    valid = "refresh of remote@x.com";
    inFile({ ...entries()[url], expires_at: 0 });
    expect(await desktop.use()).toMatchObject({ kind: "token", token: "access-1" });
    expect(await remote.use()).toMatchObject({ kind: "token", token: "access-1" });
    // a new one on the desktop counts there, and the other session is told to log in, not given an old one
    await desktop.login("desk@x.com");
    expect(await desktop.use()).toMatchObject(usesOnly("desk@x.com"));
    expect(await remote.use()).toEqual(NOBODY);
  });

  it("on Linux, a keyring opened by the trial is asked after it: it is not empty", async () => {
    const { own, desktop } = linux();
    await desktop.login("good@x.com");
    inFile(of("old@x.com", 600));
    own.locked = true;
    own.opensOnTrial = true;
    expect(await desktop.use()).toEqual(NOBODY);
    expect(await desktop.use()).toMatchObject(usesOnly("good@x.com"));
  });

  it("the keychain refused it: the file has it, marked, and it is the one used, over an older one in the keychain", async () => {
    const chain = keychain();
    chain.put(of("old@x.com", 600));
    chain.own.refuses = true;
    expect(await loginAs("new@x.com", chain)).toMatchObject({ kind: "done", file: file() });
    expect(await using(chain)).toMatchObject(usesOnly("new@x.com"));
    chain.own.locked = true;
    expect(await using(chain)).toMatchObject(usesOnly("new@x.com"));
  });

  it("a login that went to the keychain erases the one in the file, whatever its date, and only of this API", async () => {
    const chain = keychain();
    const other = of("other@x.com", 15);
    // saved with the clock ahead, when the keychain had refused it
    writeFileSync(file(), JSON.stringify({ [url]: { ...of("old@x.com", 100_000), last_login: true }, "https://api.example": other })); // prettier-ignore
    expect(await using(chain)).toMatchObject(usesOnly("old@x.com"));
    expect(await loginAs("new@x.com", chain)).toEqual({ kind: "done", email: "new@x.com" });
    expect(await using(chain)).toMatchObject(usesOnly("new@x.com"));
    expect(entries()).toEqual({ "https://api.example": other });
  });

  it("the one the file took erases the one in the keychain, when it can", async () => {
    const chain = keychain();
    chain.put(of("old@x.com", 600));
    // it takes the trial of nobody: the keychain refuses only what is added
    const run: typeof chain.system.run = async (command, args, input) => (args[0] === "-i" ? { code: 1, stdout: "" } : chain.system.run(command, args, input)); // prettier-ignore
    await loginAs("new@x.com", { ...chain, system: { ...chain.system, run } });
    expect([chain.inside(), entries()[url]?.account.email]).toEqual([null, "new@x.com"]);
  });

  it("an old one in the file, with no mark, never takes the place of a keychain that was only locked for a while", async () => {
    const chain = keychain();
    inFile(of("old@x.com", 100_000));
    chain.put(of("good@x.com", 600));
    expect(await using(chain)).toMatchObject(usesOnly("good@x.com"));
    chain.own.locked = true;
    expect(await using(chain)).toEqual(NOBODY);
    expect(renewals).toEqual([]);
    chain.own.locked = false;
    expect(await using(chain)).toMatchObject(usesOnly("good@x.com"));
  });

  it("an old one in the file counts when the keychain says that it has none", async () => {
    inFile(of("old@x.com", 600));
    expect(await using(keychain())).toMatchObject(usesOnly("old@x.com"));
  });

  it("a renewal keeps the login where it is, with its mark, and leaves no second one", async () => {
    const chain = keychain();
    chain.put(of("good@x.com", -1, "refresh-0"));
    inFile(of("old@x.com", 600));
    expect(await using(chain)).toMatchObject({ kind: "token", token: "access-1" });
    expect([chain.inside()?.refresh_token, entries()]).toEqual([valid, {}]);
    chain.put(of("old@x.com", 600));
    inFile({ ...of("good@x.com", -1, valid), last_login: true });
    expect(await using(chain)).toMatchObject({ kind: "token", token: "access-2" });
    expect(chain.inside()).toBeNull();
    expect(entries()[url]).toMatchObject({ refresh_token: valid, last_login: true });
  });

  it("an old login in the file that cannot be erased is found out before the browser opens", async () => {
    const chain = storeThat("system", true, true);
    expect(await canKeepLogin([chain, storeThat("file", false, false)])).toBe(false);
    expect(await canKeepLogin([chain, storeThat("file", false, true)])).toBe(true);
    expect(await canKeepLogin([storeThat("system", false, true), storeThat("file", true, false)])).toBe(true); // prettier-ignore
    expect(await canKeepLogin([storeThat("system", false, true), storeThat("file", false, true)])).toBe(false); // prettier-ignore
  });

  it("a new login is not said to be saved while an old one, marked, cannot leave the file: it would win", async () => {
    const written: string[] = [];
    const taking = (kind: "system" | "file", takes: boolean) => ({ ...storeThat(kind, takes, true), read: async () => null, erase: async () => { if (!takes) throw new Error("no"); }, write: async () => { if (!takes) throw new Error("no"); written.push(kind); } }) as CredentialStore; // prettier-ignore
    const fresh = of("new@x.com", 15);
    expect(await saveIn([taking("system", true), taking("file", false)], fresh)).toBeNull();
    expect(written).toEqual([]);
    expect((await saveIn([taking("system", true), taking("file", true)], fresh))?.kind).toBe("system"); // prettier-ignore
  });

  it("a renewal that ends after a new login does not write over it", async () => {
    const chain = keychain();
    chain.put(of("old@x.com", -1, "refresh-0"));
    answering = async () => void chain.put(of("new@x.com", 15));
    expect(await using(chain)).toMatchObject(usesOnly("new@x.com"));
    expect(chain.inside()?.account.email).toBe("new@x.com");
  });

  it.each([
    ["null", null],
    ["a list", []],
    ["a text", "x"],
    ["an entry with no authorization", { [String(0)]: 0 }],
  ])("a file that has %s counts as empty, and the keychain goes on", async (_, value) => {
    const chain = keychain();
    chain.put(of("good@x.com", 600));
    writeFileSync(file(), JSON.stringify(value));
    expect(await using(chain)).toMatchObject(usesOnly("good@x.com"));
    inFile({ expires_at: Date.now() * 2, last_login: true });
    expect(await using(chain)).toMatchObject(usesOnly("good@x.com"));
    expect(await using(keychain())).toEqual(NOBODY);
  });

  it("the second of two commands takes the login that was just saved in the other place", async () => {
    const chain = keychain();
    chain.put(of("old@x.com", -1, "spent"));
    let looks = 0;
    const own = { ...system(), ...chain.system, sleep: async () => { looks += 1; if (looks === 2) inFile({ ...of("new@x.com", 15), last_login: true }); } }; // prettier-ignore
    expect(await currentToken(project(), withKeychain(), own)).toMatchObject(usesOnly("new@x.com"));
  });

  it("a save that fails after the trial is said, with what to do", async () => {
    const chain = keychain();
    const root = project();
    await cli(root, ["init"], env());
    chain.put(of("good@x.com", -1, "refresh-0"));
    const run: typeof chain.system.run = async (command, args, input = "") => (input.includes(`"${url}"`) ? { code: 1, stdout: "" } : chain.system.run(command, args, input)); // prettier-ignore
    const said = await syncWith(root, { ...chain, system: { ...chain.system, run } });
    expect(JSON.parse(said.stdout)).toMatchObject({ ok: false, result: "not_saved" });
  });
});
