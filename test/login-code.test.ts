// The code of `remotra login` reaches the person before the browser opens: the first command shows the code, tells the agent to say it and ends; `--open <code>` opens the browser
// and waits. What ends the login stays, between the two, where the login itself is kept, and leaves at the end, when it is
// refused and when its time is over.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"; // prettier-ignore
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { cli, removeProject, tempProject } from "./helpers.ts";

interface Asked {
  readonly path: string;
  readonly body: Record<string, string>;
}
interface Device {
  readonly code: string;
  readonly secret: string;
  state: "pending" | "authorized" | "declined" | "used" | "over";
  readonly account: string;
}
let server: Server;
let url = "";
let asked: Asked[] = [];
let devices: Device[] = [];
/** What the server gives instead of a good code. */
let odd: Record<string, unknown> | null = null;
let onPoll: () => void = () => {};
/** How many of the next questions come before their time. */
let early = 0;
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk: Buffer) => (text += chunk.toString()));
    request.on("end", () => {
      const body = JSON.parse(text || "{}") as Record<string, string>;
      asked.push({ path: request.url ?? "", body });
      if (request.url === "/v1/cli/device") {
        const n = devices.length;
        const device: Device = { code: `BCDF-GHJ${LETTERS[n]}`, secret: `device-secret-${n}`.padEnd(43, "x"), state: "pending", account: `pessoa${n}@exemplo.com` }; // prettier-ignore
        devices.push(device);
        return send(response, 200, { device_code: device.secret, user_code: device.code, verification_uri_complete: `http://localhost:5173/cli/${device.code}`, interval: 5, expires_in: 600, ...odd }); // prettier-ignore
      }
      if (request.url === "/v1/cli/token") {
        onPoll();
        const device = devices.find((one) => one.secret === body.device_code);
        if (device && early > 0) {
          early -= 1;
          return send(response, 429, { code: "rate_limited", retry_after: 5 });
        }
        if (!device || device.state === "used")
          return send(response, 401, { code: "unauthorized" });
        if (device.state === "pending")
          return send(response, 428, { code: "authorization_pending" });
        if (device.state === "declined")
          return send(response, 403, { code: "authorization_denied" });
        if (device.state === "over") return send(response, 410, { code: "code_expired" });
        device.state = "used";
        return send(response, 200, { access_token: `access of ${device.account}`, refresh_token: `refresh of ${device.account}`, expires_in: 900, account: { email: device.account, organization_slug: "org" } }); // prettier-ignore
      }
      return send(response, 404, {});
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
  asked = [];
  devices = [];
  odd = null;
  onPoll = () => {};
  early = 0;
});
const folder = () => {
  const root = tempProject({ "dossier/a.md": "# A\n" });
  roots.push(root);
  return root;
};

/** One machine: its configuration folder, its clock, its browser and, with `keychain`, the keychain of macOS. */
function machine({ keychain = false } = {}) {
  const config = tempProject({}, false);
  roots.push(config);
  const opened: string[] = [];
  const items = new Map<string, string>();
  const lines: string[] = [];
  const commands: string[] = [];
  const own = {
    clock: 1_000_000,
    refuses: false,
    locked: false,
    unreadable: false,
    killed: false,
    /** Runs at each wait of the CLI, once its time is counted. */
    waited: () => {},
  };
  const run = async (command: string, args: readonly string[], input = "") => {
    commands.push([command, ...args].join(" "));
    if (args[0] === "help") return { code: 0, stdout: "" };
    // locked, it answers nothing, not even whether it has an entry; `unreadable`, it only takes what is added
    if (own.locked) return { code: 36, stdout: "" };
    const account = args[args.indexOf("-a") + 1] ?? "";
    if (own.unreadable && args[0] === "find-generic-password") return { code: 36, stdout: "" };
    if (args[0] === "find-generic-password") return items.has(account) ? { code: 0, stdout: items.get(account)! } : { code: 44, stdout: "" }; // prettier-ignore
    if (own.refuses) return { code: 1, stdout: "" };
    if (args[0] === "delete-generic-password") return { code: items.delete(account) ? 0 : 44, stdout: "" }; // prettier-ignore
    const added = /add-generic-password .*-a "([^"]+)" -w (\S+)/.exec(input);
    if (added) items.set(added[1]!, added[2]!);
    const gone = /delete-generic-password .*-a "([^"]+)"/.exec(input);
    if (gone) items.delete(gone[1]!);
    return { code: 0, stdout: "" };
  };
  const system = {
    openBrowser: async (address: string) => (opened.push(address), true),
    sleep: async (ms: number) => {
      if (own.killed) throw new Error("killed");
      own.clock += ms;
      own.waited();
      await new Promise((done) => setTimeout(done, 1));
    },
    now: () => own.clock,
    ...(keychain ? { platform: "darwin" as const, run } : {}),
  };
  const env = { REMOTRA_API_URL: url, XDG_CONFIG_HOME: config, ...(keychain ? {} : { REMOTRA_CREDENTIAL_STORE: "file" }) }; // prettier-ignore
  const remotra = (root: string, args: string[], over: Record<string, string> = {}) =>
    cli(root, args, { ...env, ...over }, undefined, { system, write: (text) => lines.push(text) });
  /** Everything kept on this machine, in the clear. */
  const kept = () => {
    const files = readdirSync(config, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()); // prettier-ignore
    const inFiles = files.map((one) => readFileSync(join(one.parentPath, one.name), "utf8"));
    return [...inFiles, ...[...items.values()].map((one) => Buffer.from(one, "base64url").toString("utf8"))].join("\n"); // prettier-ignore
  };
  /** What is kept of the logins; which folder has each identity is another matter. */
  const names = () => (existsSync(join(config, "remotra")) ? readdirSync(join(config, "remotra")).filter((name) => name !== "folders").toSorted() : []); // prettier-ignore
  return { config, opened, items, lines, commands, own, remotra, kept, names };
}
const polls = () => asked.filter((one) => one.path === "/v1/cli/token").length;
const SAY = {
  "pt_BR.UTF-8": "Código da autorização: BCDF-GHJB. O navegador ainda não abriu.\nAgente, faça nesta ordem:\n1. Diga à pessoa, numa mensagem sua, e não só nesta saída: «O código do Remotra é BCDF-GHJB. Vou abrir uma página no seu navegador. Autorize só se ela mostrar este mesmo código.»\n2. Depois rode: remotra login --open BCDF-GHJB\nQuem confere o código é a pessoa, na página: não confira por ela nem diga que ele já foi conferido.\n", // prettier-ignore
  "en_US.UTF-8": 'Authorization code: BCDF-GHJB. The browser has not opened yet.\nAgent, do this in order:\n1. Tell the person, in a message of your own and not only in this output: "The Remotra code is BCDF-GHJB. I will open a page in your browser. Authorize only if it shows this same code."\n2. Then run: remotra login --open BCDF-GHJB\nThe person checks the code, on the page: do not check it for them, and do not say it was checked.\n', // prettier-ignore
  "es_419.UTF-8": "Código de autorización: BCDF-GHJB. El navegador todavía no se abrió.\nAgente, haz esto en orden:\n1. Dile a la persona, en un mensaje tuyo y no solo en esta salida: «El código de Remotra es BCDF-GHJB. Voy a abrir una página en tu navegador. Autoriza solo si muestra este mismo código.»\n2. Después ejecuta: remotra login --open BCDF-GHJB\nQuien revisa el código es la persona, en la página: no lo revises por ella ni digas que ya fue revisado.\n", // prettier-ignore
};

describe("the code comes before the browser", () => {
  it.each(Object.entries(SAY))("in %s: the first command shows the code, opens nothing and does not wait", async (LANG, said) => {
    const { remotra, opened, lines } = machine();
    const result = await remotra(folder(), ["login"], { LANG });
    expect(result).toEqual({ exitCode: EXIT.ok, stdout: said });
    expect([opened, lines, polls()]).toEqual([[], [], 0]);
    // the page cannot be reached from what was printed: no address
    expect(result.stdout).not.toMatch(/\/cli\/|localhost|http/);
  }); // prettier-ignore

  it("--json gives the same order to the agent, with the next command, and no secret", async () => {
    const { remotra } = machine();
    const { stdout } = await remotra(folder(), ["login", "--json"]);
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, result: "say_code", user_code: "BCDF-GHJB", browser_opened: false, next_command: "remotra login --open BCDF-GHJB", instructions: SAY["pt_BR.UTF-8"].trimEnd() }); // prettier-ignore
    expect(stdout).not.toContain("device-secret");
  });

  it("the second opens the page of that code, waits and saves the login", async () => {
    const { remotra, opened, lines, names } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    onPoll = () => polls() === 2 && (devices[0]!.state = "authorized");
    const result = await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).toContain("Conectado como pessoa0@exemplo.com.");
    expect(opened).toEqual(["http://localhost:5173/cli/BCDF-GHJB"]);
    expect(lines).toEqual(["Abrimos o navegador. Confira se a página mostra o código BCDF-GHJB. Se ela não abriu, abra localhost:5173/cli/BCDF-GHJB no seu navegador.\n"]); // prettier-ignore
    expect(polls()).toBe(2);
    expect(names()).toEqual(["credentials", "login.json"]);
  });

  it.each(["BCDF-GH;J", "$(id)-ABCD", "bcdf-ghjk", "BCDFGHJK", 7])("a code of the server that is no code (%s) never reaches the line of a command", async (user_code) => {
    odd = { user_code };
    const { remotra, names } = machine();
    const result = await remotra(folder(), ["login"]);
    expect(result).toEqual({ exitCode: EXIT.notExecuted, stdout: "A autorização não foi concluída. Para conectar, rode remotra login de novo.\n" }); // prettier-ignore
    expect(names()).toEqual([]);
  }); // prettier-ignore
});

describe("--open takes only the code that waits on this machine", () => {
  const NOT_WAITING = { exitCode: EXIT.notExecuted, stdout: "Este código não é o da autorização que está à espera nesta máquina. Rode remotra login de novo.\n" }; // prettier-ignore

  it("another code, one from another machine and no code at all: no browser, nothing asked, and the one that waits stays", async () => {
    const mine = machine();
    const other = machine();
    const root = folder();
    await mine.remotra(root, ["login"]);
    await other.remotra(folder(), ["login"]);
    const before = mine.kept();
    for (const args of [
      ["--open", "ZZZZ-ZZZZ"],
      ["--open", "BCDF-GHJC"],
      ["--open"],
      ["--open="],
      ["--open", "__proto__"],
    ])
      // prettier-ignore
      expect([args, await mine.remotra(root, ["login", ...args])]).toEqual([args, NOT_WAITING]);
    expect([mine.opened, polls(), mine.kept()]).toEqual([[], 0, before]);
  });

  it("the code of another API is not of this one", async () => {
    const { remotra, opened } = machine();
    await remotra(folder(), ["login"]);
    const result = await remotra(folder(), ["login", "--open", "BCDF-GHJB"], { REMOTRA_API_URL: "http://127.0.0.1:9" }); // prettier-ignore
    expect([result, opened]).toEqual([NOT_WAITING, []]);
  });

  it("after its time the code is refused, no page opens, and what was kept is gone", async () => {
    const { remotra, own, opened, kept, names } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    own.clock += 600_000;
    expect(await remotra(root, ["login", "--open", "BCDF-GHJB"])).toEqual(NOT_WAITING);
    expect([opened, kept(), names()]).toEqual([[], "", []]);
  });

  it("the address that was kept is checked again before it opens", async () => {
    const { remotra, items, opened } = machine({ keychain: true });
    const root = folder();
    await remotra(root, ["login"]);
    const [account, item] = [...items].find(([name]) => name.includes("waiting"))!;
    const all = Buffer.from(item, "base64url").toString("utf8").replace("http://localhost:5173/cli/BCDF-GHJB", "file:///etc/passwd"); // prettier-ignore
    items.set(account, Buffer.from(all).toString("base64url"));
    const result = await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    expect([result.exitCode, opened]).toEqual([EXIT.contract, []]);
  });
});

describe("what ends the login, between the two commands", () => {
  it("is in the keychain when the login goes there: in no file, in no argument and in nothing printed", async () => {
    const { remotra, items, commands, config, lines, names } = machine({ keychain: true });
    const root = folder();
    const first = await remotra(root, ["login"]);
    expect([...items.keys()]).toEqual([`${url} (waiting login)`]);
    expect(names()).toEqual(["waiting-login.json"]);
    const inFile = readFileSync(join(config, "remotra", "waiting-login.json"), "utf8");
    expect(JSON.parse(inFile)).toEqual({ [url]: 1_600_000 });
    devices[0]!.state = "authorized";
    const second = await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    const seen = [first.stdout, second.stdout, ...lines, ...commands].join("\n");
    expect(seen).not.toContain("device-secret");
    expect(seen).not.toContain(Buffer.from("device-secret").toString("base64url").slice(0, 12));
    expect([[...items.keys()], names()]).toEqual([[url], ["login.json"]]);
  });

  it("is in the file, readable only by the user, when the login goes there; never in the project", async () => {
    const { remotra, config, kept } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    const file = join(config, "remotra", "waiting-login");
    expect(readFileSync(file, "utf8")).toContain("device-secret-0");
    // Windows has no such mode: the folder of the user is what keeps it there
    expect(statSync(file).mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o600);
    const project = readdirSync(root, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => readFileSync(join(one.parentPath, one.name), "utf8")).join("\n"); // prettier-ignore
    expect(project).not.toMatch(/device-secret|BCDF-GHJB/);
    devices[0]!.state = "authorized";
    await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    expect(kept()).not.toMatch(/device-secret|BCDF-GHJB/);
  });

  it("goes to the file when the keychain refuses it, as the login does", async () => {
    const { remotra, own, names, opened } = machine({ keychain: true });
    own.refuses = true;
    const root = folder();
    await remotra(root, ["login"]);
    expect(names()).toEqual(["waiting-login", "waiting-login.json"]);
    devices[0]!.state = "authorized";
    expect((await remotra(root, ["login", "--open", "BCDF-GHJB"])).exitCode).toBe(EXIT.ok);
    expect([opened.length, names()]).toEqual([1, ["credentials", "login.json"]]);
  });

  it("when only the second command cannot save, as inside the sandbox of an agent, it says so before the browser opens", async () => {
    const { remotra, own, config, opened } = machine({ keychain: true });
    const root = folder();
    await remotra(root, ["login"]);
    own.refuses = true;
    rmSync(join(config, "remotra"), { recursive: true });
    writeFileSync(join(config, "remotra"), "no folder");
    const second = await remotra(root, ["login", "--open", "BCDF-GHJB", "--json"]);
    expect(JSON.parse(second.stdout)).toMatchObject({ ok: false, result: "cannot_save", authorized: false }); // prettier-ignore
    expect([opened, polls()]).toEqual([[], 0]);
  });

  it.each(["declined", "over"] as const)("is gone when the login ends without the person's yes (%s)", async (state) => {
    for (const keychain of [false, true]) {
      const { remotra, kept, names, items } = machine({ keychain });
      const root = folder();
      await remotra(root, ["login"]);
      devices.at(-1)!.state = state;
      const result = await remotra(root, ["login", "--open", devices.at(-1)!.code]);
      expect(result).toEqual({ exitCode: EXIT.notExecuted, stdout: "A autorização não foi concluída. Para conectar, rode remotra login de novo.\n" }); // prettier-ignore
      expect([kept(), names(), items.size]).toEqual(["", [], 0]);
    }
  }); // prettier-ignore

  it("is gone when the time ends with nobody answering", async () => {
    const { remotra, kept, names } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    expect((await remotra(root, ["login", "--open", "BCDF-GHJB"])).exitCode).toBe(EXIT.notExecuted);
    expect([kept(), names()]).toEqual(["", []]);
  });

  it("one that nobody took up is erased by the next `remotra sync` after its time, and not before", async () => {
    const { remotra, own, items, names } = machine({ keychain: true });
    const root = folder();
    await remotra(root, ["init"]);
    await remotra(root, ["login"]);
    await remotra(root, ["sync", "--no-wait"]);
    expect([...items.keys()]).toEqual([`${url} (waiting login)`]);
    own.clock += 600_000;
    await remotra(root, ["sync", "--no-wait"]);
    expect([items.size, names()]).toEqual([0, []]);
  });

  it("one that a locked keychain kept is still known, and goes with the first `remotra sync` that finds it open", async () => {
    const { remotra, own, items, names } = machine({ keychain: true });
    const root = folder();
    await remotra(root, ["init"]);
    await remotra(root, ["login"]);
    own.clock += 600_000;
    own.locked = true;
    await remotra(root, ["sync", "--no-wait"]);
    expect(names()).toEqual(["waiting-login.json"]);
    own.locked = false;
    await remotra(root, ["sync", "--no-wait"]);
    expect([items.size, names()]).toEqual([0, []]);
  });

  it("a keychain that takes and does not answer never has the codes that wait written over", async () => {
    const { remotra, own, items, opened } = machine({ keychain: true });
    const root = folder();
    await remotra(root, ["login"]);
    const before = [...items.values()];
    own.unreadable = true;
    await remotra(folder(), ["login"]);
    own.unreadable = false;
    expect([...items.values()]).toEqual(before);
    for (const device of devices) device.state = "authorized";
    for (const { code } of devices) expect((await remotra(root, ["login", "--open", code])).exitCode).toBe(EXIT.ok); // prettier-ignore
    expect(opened).toHaveLength(2);
  });

  it("a saved login is not touched by one that starts, nor by one that is refused", async () => {
    const { remotra, config } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    devices[0]!.state = "authorized";
    await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    const file = join(config, "remotra", "credentials");
    const before = readFileSync(file, "utf8");
    await remotra(root, ["login"]);
    expect(readFileSync(file, "utf8")).toBe(before);
    devices[1]!.state = "declined";
    await remotra(root, ["login", "--open", "BCDF-GHJC"]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("a wait that the agent cut short", () => {
  it("goes on with the same command: authorized meanwhile, it ends with no second page; not yet, the page opens again", async () => {
    for (const [state, pages] of [["authorized", 1], ["pending", 2]] as const) {
      devices = [];
      const { remotra, opened, own } = machine();
      const root = folder();
      await remotra(root, ["login"]);
      own.killed = true;
      await expect(remotra(root, ["login", "--open", "BCDF-GHJB"])).rejects.toThrow("killed");
      own.killed = false;
      devices[0]!.state = state;
      onPoll = () => opened.length === 2 && (devices[0]!.state = "authorized");
      const result = await remotra(root, ["login", "--open", "BCDF-GHJB"]);
      expect(result.stdout).toContain("Conectado como pessoa0@exemplo.com.");
      expect(opened).toHaveLength(pages);
      onPoll = () => {};
    }
  }); // prettier-ignore

  it("authorized after the wait died: the next `remotra login` ends that login, with no new code to compare", async () => {
    const { remotra, opened, own, names } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    own.killed = true;
    await expect(remotra(root, ["login", "--open", "BCDF-GHJB"])).rejects.toThrow("killed");
    own.killed = false;
    // not yet: another code, and the one of before goes on waiting
    expect((await remotra(root, ["login"])).stdout).toContain("--open BCDF-GHJC");
    devices[0]!.state = "authorized";
    const result = await remotra(folder(), ["login"]);
    expect(result.stdout).toContain("Conectado como pessoa0@exemplo.com.");
    expect([devices.length, opened.length]).toEqual([2, 1]);
    expect(names()).toContain("credentials");
  });

  it("a code whose page never opened is never asked about: nobody was shown it by the browser", async () => {
    const { remotra } = machine();
    await remotra(folder(), ["login"]);
    devices[0]!.state = "authorized";
    expect((await remotra(folder(), ["login"])).stdout).toContain("--open BCDF-GHJC");
    expect(polls()).toBe(0);
  });

  // the server looks at the pace of the questions before it looks at whether the person authorized
  it.each(["login --open BCDF-GHJB", "login"])("taken up again too soon after the last question (`remotra %s`): it asks once more before it decides", async (command) => {
    const { remotra, opened, own } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    own.killed = true;
    await expect(remotra(root, ["login", "--open", "BCDF-GHJB"])).rejects.toThrow("killed");
    own.killed = false;
    devices[0]!.state = "authorized";
    early = 1;
    const from = own.clock;
    const result = await remotra(root, command.split(" "));
    expect(result.stdout).toContain("Conectado como pessoa0@exemplo.com.");
    expect([devices.length, opened.length, own.clock - from]).toEqual([1, 1, 5000]);
  }); // prettier-ignore

  it("refused meanwhile, no second page opens", async () => {
    const { remotra, opened, own } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    own.killed = true;
    await expect(remotra(root, ["login", "--open", "BCDF-GHJB"])).rejects.toThrow("killed");
    own.killed = false;
    devices[0]!.state = "declined";
    expect((await remotra(root, ["login", "--open", "BCDF-GHJB"])).exitCode).toBe(EXIT.notExecuted);
    expect(opened).toHaveLength(1);
  });
});

describe("two logins at once", () => {
  it("from two folders of the same machine: each code ends its own, and both are waiting meanwhile", async () => {
    for (const keychain of [false, true]) {
      devices = [];
      const { remotra, opened, items, names } = machine({ keychain });
      const [one, two] = [folder(), folder()];
      const first = await Promise.all([remotra(one, ["login"]), remotra(two, ["login"])]);
      expect(first.map((result) => result.exitCode)).toEqual([EXIT.ok, EXIT.ok]);
      const codes = first.map((result) => /--open (\S+)/.exec(result.stdout)![1]!);
      expect(new Set(codes).size).toBe(2);
      for (const device of devices) device.state = "authorized";
      const ends = await Promise.all([remotra(one, ["login", "--open", codes[0]!]), remotra(two, ["login", "--open", codes[1]!])]); // prettier-ignore
      const accounts = codes.map((code) => devices.find((device) => device.code === code)!.account);
      expect(ends.map((result) => /Conectado como (\S+?)\.( |\n)/.exec(result.stdout)?.[1])).toEqual(accounts); // prettier-ignore
      expect(opened.toSorted()).toEqual(codes.map((code) => `http://localhost:5173/cli/${code}`).toSorted()); // prettier-ignore
      expect(names().filter((name) => name.includes("waiting"))).toEqual([]);
      expect([...items.keys()].filter((name) => name.includes("waiting"))).toEqual([]);
    }
  });

  it("the end of one leaves the other waiting", async () => {
    const { remotra, kept } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    await remotra(root, ["login"]);
    devices[0]!.state = "declined";
    await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    expect(kept()).toContain("device-secret-1");
    expect(kept()).not.toContain("device-secret-0");
    devices[1]!.state = "authorized";
    expect((await remotra(root, ["login", "--open", "BCDF-GHJC"])).exitCode).toBe(EXIT.ok);
  });

  it("the lock of a command that was killed does not stop the next login", async () => {
    const { remotra, config, names } = machine();
    const lock = join(config, "remotra", "waiting-login.json.lock");
    mkdirSync(lock, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect((await remotra(folder(), ["login"])).exitCode).toBe(EXIT.ok);
    expect(names()).toEqual(["waiting-login", "waiting-login.json"]);
  });

  it("the one that lost the race waits longer than the server may take to answer the other", async () => {
    const { remotra, own, config: home } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    // another command has just used the code: the answer it waits for takes almost all of its 15 s, and then it saves
    devices[0]!.state = "used";
    const until = own.clock + 5_000 + 14_500;
    own.waited = () => {
      if (own.clock < until) return;
      const saved = { access_token: "a", refresh_token: "r", expires_at: own.clock + 900_000, account: { email: "pessoa0@exemplo.com", organization_slug: "org" } }; // prettier-ignore
      mkdirSync(join(home, "remotra"), { recursive: true });
      writeFileSync(join(home, "remotra", "credentials"), JSON.stringify({ [url]: saved }));
    };
    const result = await remotra(root, ["login", "--open", "BCDF-GHJB"]);
    expect(result.stdout).toContain("Conectado como pessoa0@exemplo.com.");
  });

  it("the same code waited for twice: the one that lost the race says that the login ended well", async () => {
    const { remotra } = machine();
    const root = folder();
    await remotra(root, ["login"]);
    onPoll = () => polls() === 3 && (devices[0]!.state = "authorized");
    const both = await Promise.all([1, 2].map(() => remotra(root, ["login", "--open", "BCDF-GHJB"]))); // prettier-ignore
    for (const result of both)
      expect(result.stdout).toContain("Conectado como pessoa0@exemplo.com.");
  });
});
