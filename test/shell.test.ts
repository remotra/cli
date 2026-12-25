// `remotra shell`: the local server gives the documents of this copy to the panel, and to nobody else. Each control has
// the request that must be refused: another host, another page, no pass or another's, a method that is no reading, and
// every way out of the list or of the folder. Two copies side by side never read nor stop each other's server.
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { createServer as createHttpServer, request } from "node:http";
import { type AddressInfo, connect, createServer as createTcpServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/cli.ts";
import {
  OPENING_FILE,
  type ShellContext,
  openShell,
  serve,
  stopShell,
} from "../src/shell/command.ts";
import { FolderError, listFolder, readFile } from "../src/shell/folder.ts";
import { openPrivately } from "../src/shell/opening.ts";
import {
  SHELL_FILE,
  type ShellRecord,
  checkServer,
  claimRecord,
  newSecret,
  readRecord,
} from "../src/shell/registry.ts";
import { type ShellServer, passOf, proofOf, startShellServer } from "../src/shell/server.ts";
import { PROJECT_ID } from "./helpers.ts";

const APP = "https://app.remotra.dev";
const DOCUMENT = "dossier/meu app-docs/foundation/ação.md";
const windows = process.platform === "win32";

const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
});

const write = (root: string, path: string, text = path) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
let refs = 0;
/** A working copy in a path with a space and an accent, with secrets around the documents. */
function copy(projectId = PROJECT_ID): { root: string; context: ShellContext } {
  // the whole name of the folder, as the CLI has it: the one of the temporary folder of Windows may be the short one
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "remotra-shell-")));
  // Windows holds a folder a moment longer than the process that ran in it
  ends.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const root = join(base, "meu app ção");
  refs += 1;
  const checkout_ref = `b3000000-0000-4000-8000-${String(refs).padStart(12, "0")}`;
  write(root, "remotra.json", JSON.stringify({ project_id: projectId }));
  write(root, "graph/project.json", "{}");
  write(root, "graph/.local/remotra-cli/state.json", JSON.stringify({ project_id: projectId, checkout_ref, root, facts_ref: null, files: {} })); // prettier-ignore
  write(root, DOCUMENT, "# Ação\n");
  for (const planted of [
    "secrets.md",
    "codebase/README.md",
    "dossier/.hidden/a.md",
    "dossier/a.txt",
    "dossier/node_modules/a.md",
    "graph/.local/remotra-cli/hooks-marks.json",
    "graph/records/a.md",
  ])
    // prettier-ignore
    write(root, planted, "planted");
  write(base, "outside.md", "planted");
  return { root, context: { identity: { kind: "shell", project_id: projectId, checkout_ref, root }, appOrigin: APP } }; // prettier-ignore
}

async function served(own = copy()) {
  const secret = newSecret();
  const server = await startShellServer({ ...own.context, secret });
  ends.push(() => server.close());
  return { ...own, secret, pass: passOf(secret), server };
}

interface Asked {
  readonly status: number;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly text: string;
}
type Headers = Readonly<Record<string, string | string[]>>;
/** One request exactly as written: a browser or a library would tidy it. */
function ask(
  server: Pick<ShellServer, "port">,
  path: string,
  given: Headers = {},
  method = "GET",
  body?: string,
): Promise<Asked> {
  return new Promise((resolve, reject) => {
    const headers =
      body === undefined ? given : { ...given, "content-length": String(body.length) };
    const sent = request(
      { host: "127.0.0.1", port: server.port, path, method, headers, agent: false },
      (got) => {
        let text = "";
        got.setEncoding("utf8");
        got.on("data", (chunk: string) => (text += chunk));
        got.on("end", () => resolve({ status: got.statusCode!, headers: got.headers, text }));
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });
}
/** The cases that were not answered with `status`: none, when the control holds. */
async function others<T>(status: number, cases: readonly T[], asked: (one: T) => Promise<Asked>) {
  const all = await Promise.all(
    cases.map(async (one) => ({ one, got: (await asked(one)).status })),
  );
  return all.filter(({ got }) => got !== status);
}
const file = (path: string) => `/file?path=${encodeURIComponent(path)}`;

describe("who is answered", () => {
  it("the panel, with the secret: the document, whole, with its size and date, and nothing to keep", async () => {
    const { server, pass, root } = await served();
    const got = await ask(server, file(DOCUMENT), { origin: APP, "x-remotra-launch": pass });
    expect([got.status, got.text]).toEqual([200, "# Ação\n"]);
    const stats = statSync(join(root, DOCUMENT));
    expect(got.headers).toMatchObject({
      "access-control-allow-origin": APP,
      "access-control-expose-headers": "x-remotra-size, x-remotra-modified",
      "cache-control": "no-store",
      "content-type": "application/octet-stream",
      "cross-origin-resource-policy": "same-origin",
      vary: "Origin",
      "x-content-type-options": "nosniff",
      "x-remotra-size": String(stats.size),
      "x-remotra-modified": String(Math.trunc(stats.mtimeMs)),
    });
    expect(got.headers).not.toHaveProperty("set-cookie");
    expect(got.headers).not.toHaveProperty("access-control-allow-credentials");
  });

  it("another host is refused, with or without the secret (DNS rebinding)", async () => {
    const { server, pass } = await served();
    const { port } = server;
    const strangers = ["evil.example", `evil.example:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`, `[::1]:${port}`, `127.0.0.1:${port}.evil.example`]; // prettier-ignore
    const all = strangers.flatMap((host): Headers[] => [{ host }, { host, origin: APP, "x-remotra-launch": pass }]); // prettier-ignore
    expect(await others(421, all, (headers) => ask(server, "/identity", headers))).toEqual([]);
    const own = [`127.0.0.1:${port}`, `localhost:${port}`];
    expect(await others(200, own, (host) => ask(server, "/identity", { host, "x-remotra-launch": pass }))).toEqual([]); // prettier-ignore
    // none at all, and two of them, as no library sends
    for (const lines of ["", `Host: 127.0.0.1:${port}\r\nHost: evil.example\r\n`]) {
      const raw = await new Promise<string>((resolve) => {
        let text = "";
        const socket = connect({ host: "127.0.0.1", port }, () => socket.write(`GET /identity HTTP/1.1\r\n${lines}Origin: ${APP}\r\n\r\n`)); // prettier-ignore
        socket.on("data", (data) => (text += data.toString()));
        socket.on("close", () => resolve(text));
      });
      expect(raw).not.toContain("200 OK");
      expect(raw).not.toContain("project_id");
    }
  });

  it("another page is refused, with or without the secret, and never named as allowed", async () => {
    const { server, pass } = await served();
    const origins = ["https://evil.example", "https://app.remotra.dev.evil.example", "http://app.remotra.dev", "https://app-staging.remotra.dev", "null", `http://127.0.0.1:${server.port}`, `${APP}/`]; // prettier-ignore
    for (const origin of origins)
      for (const path of ["/identity", "/tree", file(DOCUMENT)])
        for (const known of [{}, { "x-remotra-launch": pass }] as Headers[]) {
          const got = await ask(server, path, { origin, ...known });
          expect([got.status, got.headers["access-control-allow-origin"]]).toEqual([403, undefined]); // prettier-ignore
          expect(got.text).toBe('{"code":"forbidden"}');
        }
    // two origins, one of them the panel's
    const both = await ask(server, "/identity", { origin: [APP, "https://evil.example"] });
    expect(both.status).toBe(403);
  });

  it("without the secret of this run nothing is read, and no page can ask who this is but the panel", async () => {
    const { server, secret, pass } = await served();
    const wrong = [
      undefined,
      "",
      secret,
      newSecret(),
      pass.slice(1),
      `${pass}x`,
      pass.toLowerCase(),
    ];
    for (const value of wrong)
      for (const path of ["/tree", file(DOCUMENT), `/changes?path=remotra.json`]) {
        const given: Record<string, string> = value === undefined ? {} : { "x-remotra-launch": value }; // prettier-ignore
        expect((await ask(server, path, { origin: APP, ...given })).status).toBe(401);
        expect((await ask(server, path, given)).status).toBe(401);
      }
    // two of them, one right: refused, not chosen from
    expect((await ask(server, "/tree", { "x-remotra-launch": [pass, "x"] })).status).toBe(401);
    // an image or a script of any page sends no origin
    expect((await ask(server, "/identity")).status).toBe(401);
    // the panel, before the pass: only the proof, and nothing of the project; it is worked out here by the contract alone
    const key = createHmac("sha256", secret).update("remotra-shell proof").digest();
    const challenge = "c".repeat(43);
    const proof = await ask(server, `/identity?challenge=${challenge}`, { origin: APP });
    expect(JSON.parse(proof.text)).toEqual({
      kind: "shell",
      proof: hmac(key, challenge),
    });
    const noProof = ["/identity", "/identity?challenge=", `/identity?challenge=${challenge}x`, `/identity?challenge=${challenge}&x=1`]; // prettier-ignore
    expect(await others(401, noProof, (path) => ask(server, path, { origin: APP }))).toEqual([]);
    expect((await ask(server, `/identity?challenge=${challenge}`)).status).toBe(401);
  });

  it("the browser's question before the request: yes only to the panel, for GET and that one header", async () => {
    const { server } = await served();
    const good = {
      origin: APP,
      "access-control-request-method": "GET",
      "access-control-request-headers": "x-remotra-launch",
    };
    const got = await ask(server, "/tree", good, "OPTIONS");
    expect(got.status).toBe(204);
    expect(got.headers).toMatchObject({
      "access-control-allow-origin": APP,
      "access-control-allow-methods": "GET",
      "access-control-allow-headers": "x-remotra-launch",
    });
    for (const bad of [
      { ...good, origin: "https://evil.example" },
      { ...good, "access-control-request-method": "POST" },
      { ...good, "access-control-request-headers": "x-remotra-launch, x-other" },
      { ...good, "access-control-request-headers": "content-type" },
      { "access-control-request-method": "GET", "access-control-request-headers": "x-remotra-launch" }, // prettier-ignore
    ]) {
      const no = await ask(server, "/tree", bad as Record<string, string>, "OPTIONS");
      expect(no.status).toBe(403);
      expect(no.headers).not.toHaveProperty("access-control-allow-headers");
    }
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "HEAD", "TRACE", "PROPFIND"])(
    "%s is refused, and nothing changes",
    async (method) => {
      const { server, pass, root } = await served();
      const got = await ask(server, file(DOCUMENT), { origin: APP, "x-remotra-launch": pass }, method, method === "HEAD" || method === "TRACE" ? undefined : "x"); // prettier-ignore
      expect(got.status).toBe(405);
      expect(readFileSync(join(root, DOCUMENT), "utf8")).toBe("# Ação\n");
    },
  );

  it("a request with a body, and one written by hand to a full address, are refused", async () => {
    const { server, pass } = await served();
    const headers = { origin: APP, "x-remotra-launch": pass };
    expect((await ask(server, "/tree", headers, "GET", "x")).status).toBe(400); // prettier-ignore
    expect((await ask(server, `http://127.0.0.1:${server.port}/tree`, headers)).status).toBe(404);
  });

  it("answers on 127.0.0.1 and on no other address of the machine", async () => {
    const { server } = await served();
    const elsewhere = Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((one) => one.address !== "127.0.0.1" && !one.address.startsWith("fe80")).map((one) => one.address)); // prettier-ignore
    expect(elsewhere.length).toBeGreaterThan(0);
    for (const host of elsewhere) {
      const answered = await new Promise((resolve) => {
        const socket = connect({ host, port: server.port, timeout: 1_000 });
        socket.on("connect", () => resolve(true)).on("error", () => resolve(false)).on("timeout", () => resolve(false)); // prettier-ignore
        socket.on("connect", () => socket.destroy()).on("timeout", () => socket.destroy());
      });
      expect([host, answered]).toEqual([host, false]);
    }
  });
});

/** Where the kept copy of this text is. */
const keptAt = (text: string) => `graph/records/snapshots/cd1-${createHash("sha256").update(text).digest("hex")}.txt`; // prettier-ignore
/** The kept copy of a passage whose digest is one letter, repeated. */
const named = (one: string) => `graph/records/snapshots/cd1-${one.repeat(64)}.txt`;
describe("what is given", () => {
  it("the listing has the documents, and nothing planted around them", async () => {
    const { server, pass } = await served();
    const got = await ask(server, "/tree", { "x-remotra-launch": pass });
    expect(JSON.parse(got.text)).toEqual({ files: [DOCUMENT], partial: false });
  });

  it("only the four things of the list open, and what is outside it is as if it did not exist", async () => {
    const { server, pass, root } = await served();
    const headers = { "x-remotra-launch": pass };
    expect(await others(200, ["remotra.json", "graph/.local/remotra-cli/state.json", DOCUMENT], (path) => ask(server, file(path), headers))).toEqual([]); // prettier-ignore
    const refused = [
      "secrets.md", "codebase/README.md", "dossier/.hidden/a.md", "dossier/a.txt", "dossier/node_modules/a.md", SHELL_FILE, "graph/.local/remotra-cli/hooks-marks.json", "graph/records/a.md",
      "../outside.md", "dossier/../secrets.md", "dossier/../../outside.md", "dossier/./a.md", "dossier//a.md", "/etc/hosts", "dossier", "dossier/", "", ".", "..",
      join(root, "secrets.md"), "dossier\\..\\secrets.md", "dossier/%2e%2e/secrets.md", "dossier/..%2f..%2foutside.md", "dossier/a.md\0.txt", "file:///etc/hosts",
    ]; // prettier-ignore
    for (const path of refused)
      for (const route of ["/file", "/changes"]) {
        const got = await ask(server, `${route}?path=${encodeURIComponent(path)}`, headers);
        expect([path, got.status, got.text]).toEqual([path, 404, '{"code":"missing"}']);
      }
    // written encoded in the address, and twice encoded
    expect(await others(404, ["dossier/%2e%2e/secrets.md","dossier%2f..%2fsecrets.md","%2e%2e%2foutside.md","dossier/%252e%252e/secrets.md",], (raw) => ask(server, `/file?path=${raw}`, headers))).toEqual([]); // prettier-ignore
  });

  it("an image of the dossier opens; one that is something else inside, past its limit, a link or in another place does not", async () => {
    const { server, pass, root } = await served();
    const get = (path: string, route = "/file") => ask(server, `${route}?path=${encodeURIComponent(path)}`, { origin: APP, "x-remotra-launch": pass }); // prettier-ignore
    const put = (path: string, bytes: string) => write(root, path, bytes);
    const GIF = "GIF89a and the rest";
    put("dossier/x-docs/Foto da loja.GIF", GIF);
    const whole = await get("dossier/x-docs/Foto da loja.GIF");
    expect([whole.status, whole.text]).toEqual([200, GIF]);
    // the panel follows its size and date without the bytes
    const seen = await get("dossier/x-docs/Foto da loja.GIF", "/changes");
    expect([seen.status, JSON.parse(seen.text)]).toEqual([200, expect.objectContaining({ size: GIF.length })]); // prettier-ignore
    expect(seen.text).not.toContain("GIF89a");
    put("dossier/planted.png", "the words of the person");
    const planted = await get("dossier/planted.png");
    expect([planted.status, planted.text.includes("words")]).toEqual([403, false]);
    put("dossier/large.gif", GIF);
    truncateSync(join(root, "dossier/large.gif"), 5 * 1024 * 1024 + 1);
    expect((await get("dossier/large.gif")).status).toBe(413);
    put("dossier/a.svg", "<svg/>");
    put("codebase/a.gif", GIF);
    put("dossier/.hidden/a.gif", GIF);
    if (!windows) symlinkSync(join(root, "codebase/a.gif"), join(root, "dossier/linked.gif"));
    for (const path of [
      "dossier/a.svg",
      "codebase/a.gif",
      "dossier/.hidden/a.gif",
      "dossier/linked.gif",
    ])
      // prettier-ignore
      expect([path, (await get(path)).status]).toEqual([path, 404]);
    // the listing is of documents alone
    expect((await ask(server, "/tree", { origin: APP, "x-remotra-launch": pass })).text).not.toMatch(/gif|png/i); // prettier-ignore
  });

  it("the kept copy of a passage opens by its digest; a link, another name and one past its limit do not", async () => {
    const { server, pass, root } = await served();
    const get = (path: string) => ask(server, file(path), { origin: APP, "x-remotra-launch": pass }); // prettier-ignore
    const kept = keptAt("the text of before");
    write(root, kept, "the text of before");
    write(root, named("b"), "");
    truncateSync(join(root, named("b")), 1024 * 1024 + 1);
    write(root, "graph/records/snapshots/notes.txt", "planted");
    write(root, `graph/records/cd1-${"c".repeat(64)}.txt`, "planted");
    if (!windows) symlinkSync(join(root, "secrets.md"), join(root, named("d")));
    const whole = await get(kept);
    expect([whole.status, whole.text]).toEqual([200, "the text of before"]);
    expect((await get(named("b"))).status).toBe(413);
    for (const path of [
      named("d"),
      named("e"),
      "graph/records/snapshots/notes.txt",
      "graph/records/snapshots",
      `graph/records/cd1-${"c".repeat(64)}.txt`,
    ])
      // prettier-ignore
      expect([path, (await get(path)).status]).toEqual([path, 404]);
    // it is never in the listing
    const listed = await ask(server, "/tree", { origin: APP, "x-remotra-launch": pass });
    expect(listed.text).not.toContain("snapshots");
    if (windows) return;
    // nor through a folder that is a link
    renameSync(join(root, "graph/records/snapshots"), join(root, "graph/records/real"));
    symlinkSync(join(root, "graph/records/real"), join(root, "graph/records/snapshots"));
    expect((await get(kept)).status).toBe(404);
  });

  it("a kept copy with another text than its name says cannot be read, and its text is not given", async () => {
    const { server, pass, root } = await served();
    const get = (path: string) => ask(server, file(path), { origin: APP, "x-remotra-launch": pass }); // prettier-ignore
    const kept = keptAt("the text of before");
    write(root, kept, "another text!!!!!!");
    const swapped = await get(kept);
    expect([swapped.status, swapped.text.includes("another text")]).toEqual([403, false]);
    write(root, kept, "the text of before");
    const right = await get(kept);
    expect([right.status, right.text]).toEqual([200, "the text of before"]);
  });

  it("the name of a kept copy on a folder, or on a pipe, gives nothing, and nothing waits for it", async () => {
    const { root } = copy();
    mkdirSync(join(root, named("a")), { recursive: true });
    if (!windows) execFileSync("mkfifo", [join(root, named("b"))]);
    for (const path of [named("a"), named("b")])
      await expect(readFile(root, path)).rejects.toMatchObject({ fault: "missing" });
  });

  it("of the graph, only that it exists, and its size and date; never its content", async () => {
    const { server, pass } = await served();
    const headers = { "x-remotra-launch": pass };
    expect((await ask(server, "/changes?path=graph%2Fproject.json", headers)).status).toBe(200);
    expect((await ask(server, file("graph/project.json"), headers)).status).toBe(404);
  });

  it("a file past the limit, and an address past its own, are refused", async () => {
    const { server, pass, root } = await served();
    const headers = { "x-remotra-launch": pass };
    writeFileSync(join(root, "dossier/big.md"), "");
    truncateSync(join(root, "dossier/big.md"), 32 * 1024 * 1024 + 1);
    expect((await ask(server, file("dossier/big.md"), headers)).status).toBe(413);
    expect((await ask(server, file(`dossier/${"a/".repeat(2_100)}a.md`), headers)).status).toBe(400); // prettier-ignore
  });

  it("connections that ask nothing do not keep the panel out, nor make the server be taken for one that ended", async () => {
    const { server, pass, secret, context } = await served();
    const idle = Array.from({ length: 300 }, () => connect({ host: "127.0.0.1", port: server.port }).on("error", () => {})); // prettier-ignore
    ends.push(() => {
      for (const one of idle) one.destroy();
    });
    await Promise.all(idle.map((one) => new Promise((done) => one.once("connect", done).once("close", done)))); // prettier-ignore
    // at the first try, with all the places taken
    const record: ShellRecord = { ...context.identity, port: server.port, pid: 1, started_at: "", launch_secret: secret }; // prettier-ignore
    expect(await checkServer(record, context.identity, APP)).toBe("mine");
    expect((await ask(server, "/tree", { "x-remotra-launch": pass })).status).toBe(200);
  });

  it("a connection opened long before its request is still answered: the browser may be asking the person", async () => {
    const { server } = await served();
    const early = connect({ host: "127.0.0.1", port: server.port });
    ends.push(() => early.destroy());
    let got = "";
    early.setEncoding("utf8").on("data", (text: string) => (got += text));
    // past every limit Node has of its own
    await new Promise((done) => setTimeout(done, 7_000));
    early.write(`GET /tree HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n\r\n`);
    await expect.poll(() => got.split("\r\n")[0]).toBe("HTTP/1.1 401 Unauthorized");
  }, 15_000);

  it("an address that is not exactly one of the four is refused", async () => {
    const { server, pass } = await served();
    const headers = { "x-remotra-launch": pass };
    expect(await others(404, ["/","/tree/","/tree?x=1","/Tree","/a/../tree","/%74ree","/files?path=remotra.json","/identity?x",], (path) => ask(server, path, headers))).toEqual([]); // prettier-ignore
    expect(await others(400, ["","?","?path=remotra.json&path=secrets.md","?file=remotra.json","?path=remotra.json&x=1",], (query) => ask(server, `/file${query}`, headers))).toEqual([]); // prettier-ignore
  });

  it.skipIf(windows)(
    "the listing is not whole only for a link that hides a document or a folder",
    async () => {
      const { root } = copy();
      write(root, "dossier/real/photo.png", "");
      write(root, "dossier/empty/.keep", "");
      const link = (path: string, target: string) => symlinkSync(join(root, target), join(root, path)); // prettier-ignore
      link("dossier/photo.png", "dossier/real/photo.png");
      link("dossier/notes.txt", "dossier/a.txt");
      link("dossier/no extension", "dossier/a.txt");
      link("dossier/broken.md", "dossier/none.md");
      link("dossier/node_modules/x.md", DOCUMENT);
      link("dossier/.dot.md", DOCUMENT);
      // outside the project nothing is touched, and the name says
      link("dossier/outside.png", "../none.png");
      // an emptied folder is no link either
      expect(await listFolder(root)).toEqual({ files: [DOCUMENT], partial: false, links: [] });
      link("dossier/other.md", DOCUMENT);
      link("dossier/linked", "codebase");
      link("dossier/v1.2", "../none");
      link("dossier/away.md", "../none.md");
      link("dossier/twice", "dossier/linked");
      const { links, partial } = await listFolder(root);
      expect([partial, links.toSorted()]).toEqual([
        true,
        ["dossier/away.md", "dossier/linked", "dossier/other.md", "dossier/twice", "dossier/v1.2"],
      ]);
    },
  );

  it.skipIf(windows)("no link is followed, wherever it is and wherever it leads", async () => {
    const { server, pass, root } = await served();
    const links: [string, string][] = [
      ["dossier/out.md", join(root, "..", "outside.md")],
      ["dossier/inside.md", join(root, "secrets.md")],
      ["dossier/same.md", join(root, DOCUMENT)],
      ["dossier/folder", join(root, "..")],
      ["dossier/state.json", join(root, SHELL_FILE)],
    ];
    for (const [path, target] of links) symlinkSync(target, join(root, path));
    const headers = { "x-remotra-launch": pass };
    expect(await others(404, ["dossier/out.md","dossier/inside.md","dossier/same.md","dossier/folder/outside.md","dossier/state.json",], (path) => ask(server, file(path), headers))).toEqual([]); // prettier-ignore
    // the listing leaves them out, and says that it is not the whole
    expect(JSON.parse((await ask(server, "/tree", headers)).text)).toEqual({ files: [DOCUMENT], partial: true }); // prettier-ignore
    // the whole `dossier/` as a link
    renameSync(join(root, "dossier"), join(root, "..", "real"));
    symlinkSync(join(root, "..", "real"), join(root, "dossier"));
    expect(JSON.parse((await ask(server, "/tree", headers)).text)).toEqual({
      files: [],
      partial: true,
    });
    expect((await ask(server, file(DOCUMENT), headers)).status).toBe(404);
  });

  it.skipIf(windows)(
    "a pipe with the name of a document is no document, and nothing waits for it",
    async () => {
      const { root } = copy();
      execFileSync("mkfifo", [join(root, "dossier/pipe.md")]);
      await expect(readFile(root, "dossier/pipe.md")).rejects.toMatchObject({ fault: "missing" });
      expect((await listFolder(root)).files).toEqual([DOCUMENT]);
    },
  );

  it("a file swapped by a link while it is asked for is never given", async () => {
    const { root } = copy();
    const path = "dossier/swap.md";
    const target = join(root, path);
    const until = Date.now() + 400;
    let given = 0;
    const answers = new Set<string>();
    while (Date.now() < until) {
      rmSync(target, { force: true });
      writeFileSync(target, "mine");
      const reading = readFile(root, path).then(({ bytes }) => bytes.toString(), (error: unknown) => error); // prettier-ignore
      if (given % 2 === 0) await Promise.resolve();
      rmSync(target, { force: true });
      if (!windows) symlinkSync(join(root, "secrets.md"), target);
      const got = await reading;
      answers.add(got === "mine" ? got : got instanceof FolderError ? "refused" : "another");
      given += 1;
    }
    expect(answers.has("another")).toBe(false);
    expect(given).toBeGreaterThan(10);
  });

  it("another project moved into the same place is not read by this run", async () => {
    const { server, pass, root } = await served();
    const other = copy("c3000000-0000-4000-8000-0000000000c3");
    renameSync(root, `${root} before`);
    renameSync(other.root, root);
    const headers = { "x-remotra-launch": pass };
    expect(await others(410, ["/tree", file("remotra.json"), `/changes?path=remotra.json`], (path) => ask(server, path, headers))).toEqual([]); // prettier-ignore
  });
});

/** The server in this process, as `remotra shell serve` runs it. */
async function serving(own = copy(), idle?: number) {
  const ended = serve(own.context, idle);
  ends.push(() => {
    rmSync(join(own.root, SHELL_FILE), { force: true });
    return ended;
  });
  await expect.poll(() => readRecord(own.root)).not.toBeNull();
  return { ...own, ended, record: readRecord(own.root)! };
}

/** Another program at the port of a run that ended: it answers whatever `says` and keeps what it was sent. */
async function impostor(
  own: { root: string; context: ShellContext },
  says: (path: string) => unknown,
) {
  // prettier-ignore
  const seen: string[] = [];
  const server = createHttpServer((asked, answer) => {
    seen.push(`${asked.url} ${JSON.stringify(asked.rawHeaders)}`);
    answer.end(JSON.stringify(says(asked.url ?? "")));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  ends.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  const record: ShellRecord = { ...own.context.identity, port, pid: 1, started_at: "", launch_secret: newSecret() }; // prettier-ignore
  return { record, seen: () => seen.join("\n") };
}

/**
 * A run that ends at the request number `ends`, and another program that takes its port at once. It answers as the run
 * would, and proves with `forges`, from what it was sent and nothing else.
 */
async function takenOver(ends_at: number, forges: (sent: string, challenge: string) => string) {
  const own = await served();
  const seen: string[] = [];
  let pass = "";
  let count = 0;
  let earlier = "";
  const front = createHttpServer(async (asked, answer) => {
    count += 1;
    const path = asked.url ?? "";
    const given = asked.headers["x-remotra-launch"];
    seen.push(`${path} ${JSON.stringify(asked.rawHeaders)}`);
    if (typeof given === "string") pass = given;
    if (count < ends_at) {
      const headers = { host: `127.0.0.1:${own.server.port}`, ...(given ? { "x-remotra-launch": given } : { origin: APP }) }; // prettier-ignore
      const { status, text } = await ask(own.server, path, headers);
      earlier = (JSON.parse(text) as { proof?: string }).proof ?? earlier;
      return void answer.writeHead(status).end(text);
    }
    const challenge = /challenge=([\w-]+)/.exec(path)?.[1];
    const says = challenge === undefined ? own.context.identity : { kind: "shell", proof: forges(pass, challenge) || earlier }; // prettier-ignore
    return void answer.end(JSON.stringify(says));
  });
  await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
  ends.push(() => front.close());
  const { port } = front.address() as AddressInfo;
  const record: ShellRecord = { ...own.context.identity, port, pid: 1, started_at: "", launch_secret: own.secret }; // prettier-ignore
  return { ...own, record, seen: () => seen.join("\n") };
}
const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest("base64url"); // prettier-ignore

/** Another program at the port of the record, that listens and says nothing. */
async function mute(pid: number) {
  const own = copy();
  const server = createTcpServer((socket) => socket.destroy());
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  ends.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  const record: ShellRecord = { ...own.context.identity, port, pid, started_at: "", launch_secret: newSecret() }; // prettier-ignore
  claimRecord(own.root, record);
  expect(await checkServer(record, own.context.identity, APP)).toBe("silent");
  // a file that does not exist: a start ends at once, after the record gave its place
  const open = () => openShell(own.context, { cliPath: join(own.root, "none.mjs"), env: {}, openBrowser: async () => true }); // prettier-ignore
  return { ...own, record, open };
}

describe("two copies side by side", () => {
  it("each has its port and its secret, and says who it is; neither reads the other's", async () => {
    const a = await serving();
    const b = await serving();
    expect(a.record.port).not.toBe(b.record.port);
    expect(a.record.launch_secret).not.toBe(b.record.launch_secret);
    expect(await checkServer(a.record, a.context.identity, APP)).toBe("mine");
    // the neighbour's port, with the own secret and with the neighbour's
    expect(await checkServer({ ...a.record, port: b.record.port }, a.context.identity, APP)).toBe("other"); // prettier-ignore
    expect(await checkServer(b.record, a.context.identity, APP)).toBe("other");
    const crossed = await ask(b.record, "/tree", {
      "x-remotra-launch": passOf(a.record.launch_secret),
    });
    expect(crossed.status).toBe(401);
    // the same project and the same copy, in another folder: the root tells them apart
    expect(await checkServer(a.record, { ...a.context.identity, root: b.root }, APP)).toBe("other");
  });

  it.each(["project_id", "checkout_ref", "root"] as const)(
    "the %s alone tells two servers apart",
    async (key) => {
      const { record, context } = await serving();
      expect(await checkServer(record, { ...context.identity, [key]: "another" }, APP)).toBe(
        "other",
      );
    },
  );

  it("a server of this copy that does not know the secret of the record is not this run", async () => {
    const { record, context } = await serving();
    const wrong = { ...record, launch_secret: newSecret() };
    expect(await checkServer(wrong, context.identity, APP)).toBe("other");
  });

  it("a server whose record is another run's ends by itself", async () => {
    const own = await serving();
    const other = JSON.stringify({ ...own.record, launch_secret: newSecret() });
    writeFileSync(join(own.root, SHELL_FILE), other);
    expect(await own.ended).toBe("ended");
    // and leaves the other's record where it is
    expect(readFileSync(join(own.root, SHELL_FILE), "utf8")).toBe(other);
  });

  it("another program at the port of a run that ended never gets its secret nor its pass, whatever it repeats of it", async () => {
    const own = copy();
    // what the real one once answered, with a proof of an earlier value
    const old = createHmac("sha256", "x").update("x").digest("base64url");
    const { record, seen } = await impostor(own, () => ({ ...own.context.identity, proof: old }));
    expect(await checkServer(record, own.context.identity, APP)).toBe("other");
    expect(seen()).toContain("/identity?challenge=");
    expect(seen()).not.toContain(record.launch_secret);
    expect(seen()).not.toContain(passOf(record.launch_secret));
    // nor a proof of a value that is not the one just made
    const replay = await impostor(own, () => ({ kind: "shell", proof: proofOf(replay.record.launch_secret, "earlier").toString("base64url") })); // prettier-ignore
    expect(await checkServer(replay.record, own.context.identity, APP)).toBe("other");
    expect(replay.seen()).not.toContain(replay.record.launch_secret);
    expect(replay.seen()).not.toContain(passOf(replay.record.launch_secret));
  });

  const forgeries: [string, (sent: string, challenge: string) => string][] = [
    ["what it got, as the secret", (got, value) => proofOf(got, value).toString("base64url")],
    ["what it got, as the key of the proof", (got, value) => hmac(got, value)],
    ["its bytes, as that key", (got, value) => hmac(Buffer.from(got, "base64url"), value)],
    ["the last proof it saw", () => ""],
  ];

  it.each(forgeries)(
    "the run ends right after its proof, and who takes the port tries %s: it is not this run, and it never saw the secret",
    async (_, forges) => {
      const { record, context, seen, pass, secret } = await takenOver(2, forges);
      expect(await checkServer(record, context.identity, APP)).toBe("other");
      expect(seen()).toContain(pass);
      expect(seen()).not.toContain(secret);
    },
  );

  it.each(forgeries)(
    "the run ends while stop waits for it, and who takes the port tries %s: it ended all the same",
    async (_, forges) => {
      const { record, root, context, seen, secret } = await takenOver(4, forges);
      expect(claimRecord(root, record)).toBe(true);
      expect(await stopShell(context)).toBe("stopped");
      expect(seen().split("\n").length).toBeGreaterThan(3);
      expect(seen()).not.toContain(secret);
    },
    15_000,
  );

  it("what is sent is neither the secret nor what proves it, and the secret itself opens nothing", async () => {
    const { server, secret, pass } = await served();
    expect(new Set([secret, pass, hmac(secret, "remotra-shell proof")]).size).toBe(3);
    expect(await others(401, ["/tree", "/identity", file(DOCUMENT)], (path) => ask(server, path, { "x-remotra-launch": secret }))).toEqual([]); // prettier-ignore
    expect((await ask(server, "/tree", { "x-remotra-launch": pass })).status).toBe(200);
  });

  it("an answer that is no HTTP is another program's", async () => {
    const own = copy();
    const other = createTcpServer((socket) => socket.on("error", () => {}).end("SSH-2.0-other\r\n")); // prettier-ignore
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    ends.push(() => other.close());
    const { port } = other.address() as AddressInfo;
    const record: ShellRecord = { ...own.context.identity, port, pid: process.pid, started_at: "", launch_secret: newSecret() }; // prettier-ignore
    expect(await checkServer(record, own.context.identity, APP)).toBe("other");
  });

  it("each question is a new one", async () => {
    const own = copy();
    const { record, seen } = await impostor(own, () => ({}));
    await checkServer(record, own.context.identity, APP);
    await checkServer(record, own.context.identity, APP);
    expect(new Set(seen().match(/challenge=[\w-]{43}/g)).size).toBe(2);
  });

  it("stop ends only the own server, also with the neighbour's record in the place of the own", async () => {
    const a = await serving();
    const b = await serving();
    writeFileSync(join(a.root, SHELL_FILE), readFileSync(join(b.root, SHELL_FILE)));
    expect(await stopShell(a.context)).toBe("not_running");
    expect(await checkServer(b.record, b.context.identity, APP)).toBe("mine");
    // the own one, whose record was replaced, ended by itself
    expect(await a.ended).toBe("ended");
    expect(await stopShell(b.context)).toBe("stopped");
    expect(await b.ended).toBe("ended");
    expect(await checkServer(b.record, b.context.identity, APP)).toBe("gone");
    expect(await stopShell(b.context)).toBe("not_running");
  });

  it("a server that does not answer and whose process lives is not one that ended: its record stays, and no other starts; stop lets it go", async () => {
    const own = await mute(process.pid);
    expect(await own.open()).toEqual({ kind: "not_answering" });
    expect(readRecord(own.root)).toEqual(own.record);
    expect(await stopShell(own.context)).toBe("not_stopped");
    expect(readRecord(own.root)).toBeNull();
  }, 20_000);

  it("a record left by a crash, with a program that says nothing at the old port, gives its place", async () => {
    const ended = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await new Promise((done) => ended.once("exit", done));
    const own = await mute(ended.pid!);
    // it went on to start, which here fails for want of the file
    expect(await own.open()).toEqual({ kind: "not_started" });
    expect(readRecord(own.root)).toBeNull();
    claimRecord(own.root, own.record);
    expect(await stopShell(own.context)).toBe("not_running");
  }, 20_000);

  it("a process of another program with the recorded number is never touched", async () => {
    const own = copy();
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }); // prettier-ignore
    ends.push(() => other.kill());
    const record: ShellRecord = { ...own.context.identity, port: 9, pid: other.pid!, started_at: "", launch_secret: newSecret() }; // prettier-ignore
    expect(claimRecord(own.root, record)).toBe(true);
    expect(await stopShell(own.context)).toBe("not_running");
    expect(existsSync(join(own.root, SHELL_FILE))).toBe(false);
    // long enough for a signal to arrive
    await new Promise((done) => setTimeout(done, 500));
    expect([other.exitCode, other.signalCode]).toEqual([null, null]);
  });
});

describe("one run of it", () => {
  it("the record is out of Git and only the user reads it; a second server gives way to the first", async () => {
    const own = await serving();
    const mode = statSync(join(own.root, SHELL_FILE)).mode & 0o777;
    expect(windows ? 0o600 : mode).toBe(0o600);
    expect(readFileSync(join(own.root, dirname(SHELL_FILE), ".gitignore"), "utf8")).toBe("*\n");
    expect(await serve(own.context)).toBe("taken");
    expect(readRecord(own.root)).toEqual(own.record);
    expect(await checkServer(own.record, own.context.identity, APP)).toBe("mine");
  });

  it("the page of an opening is erased after its minute, and one that is still new is not", async () => {
    const own = await serving();
    const page = join(own.root, OPENING_FILE);
    writeFileSync(page, "");
    await new Promise((done) => setTimeout(done, 800));
    expect(existsSync(page)).toBe(true);
    const past = new Date(Date.now() - 61_000);
    utimesSync(page, past, past);
    await expect.poll(() => existsSync(page)).toBe(false);
  });

  it("a record that is no record is erased, and one that is still being written is not", async () => {
    const { root, context } = copy();
    const path = join(root, SHELL_FILE);
    writeFileSync(path, "{");
    expect(await stopShell(context)).toBe("not_running");
    expect(existsSync(path)).toBe(true);
    const past = new Date(Date.now() - 10_000);
    utimesSync(path, past, past);
    expect(await stopShell(context)).toBe("not_running");
    expect(existsSync(path)).toBe(false);
  });

  it("the page of an opening is erased with the server, and when no browser opened it; its address is written as text", async () => {
    const own = await serving(copy(), 700);
    const page = join(own.root, OPENING_FILE);
    writeFileSync(page, "");
    expect(await own.ended).toBe("ended");
    expect(existsSync(page)).toBe(false);
    let written = "";
    const opened = await openPrivately(own.root, OPENING_FILE, 'https://x.example/#"><script>&', async () => { written = readFileSync(page, "utf8"); return false; }); // prettier-ignore
    expect([opened, existsSync(page)]).toEqual([false, false]);
    expect(written).toContain('content="0;url=https://x.example/#&quot;>&lt;script>&amp;"');
    expect(written).not.toContain("<script");
  });

  it.skipIf(windows)(
    "a local state that leads outside the project is not used, for the record or for the page",
    async () => {
      const own = copy();
      const outside = join(own.root, "..", "elsewhere");
      renameSync(join(own.root, "graph/.local"), outside);
      symlinkSync(outside, join(own.root, "graph/.local"));
      const before = readdirSync(outside, { recursive: true, encoding: "utf8" }).toSorted();
      await expect(serve(own.context)).rejects.toThrow("outside_project");
      expect(readdirSync(outside, { recursive: true, encoding: "utf8" }).toSorted()).toEqual(
        before,
      );
      writeFileSync(join(outside, "remotra-cli", "shell.json"), JSON.stringify({ ...own.context.identity, port: 9, pid: 1, started_at: "", launch_secret: newSecret() })); // prettier-ignore
      expect(readRecord(own.root)).toBeNull();
    },
  );

  it("ends by itself without use, and only the secret counts as use", async () => {
    const own = await serving(copy(), 2_500);
    const until = Date.now() + 3_500;
    while (Date.now() < until) {
      expect((await ask(own.record, "/identity", { "x-remotra-launch": passOf(own.record.launch_secret) })).status).toBe(200); // prettier-ignore
      await new Promise((done) => setTimeout(done, 100));
    }
    const strangers = setInterval(() => void ask(own.record, "/tree").catch(() => {}), 100);
    expect(await own.ended).toBe("ended");
    clearInterval(strangers);
    expect(existsSync(join(own.root, SHELL_FILE))).toBe(false);
  });

  it("changes nothing in the folder but its own record", async () => {
    const own = copy();
    const all = () => readdirSync(own.root, { recursive: true, encoding: "utf8" }).toSorted().map((path) => { const s = statSync(join(own.root, path)); return s.isFile() ? `${path} ${s.size} ${s.mtimeMs}` : path; }); // prettier-ignore
    write(own.root, join(dirname(SHELL_FILE), ".gitignore"), "*\n");
    const before = all();
    const { record, ended } = await serving(own);
    const headers = { "x-remotra-launch": passOf(record.launch_secret) };
    for (const path of ["/tree", file(DOCUMENT), file("dossier/none.md"), "/identity"])
      await ask(record, path, headers);
    expect(await stopShell(own.context)).toBe("stopped");
    await ended;
    expect(all()).toEqual(before);
  });
});

/** The address the opening page sends the browser to. */
const addressIn = (root: string) =>
  /url=([^"]*)"/.exec(readFileSync(join(root, OPENING_FILE), "utf8"))![1]!.replaceAll("&amp;", "&");

describe("the command", () => {
  // the built file, as the person has it: the server is this CLI run again
  let bundle = "";
  let built = "";
  beforeAll(() => {
    const cliRoot = join(import.meta.dirname, "..");
    built = mkdtempSync(join(tmpdir(), "remotra-shell-build-"));
    execFileSync(process.execPath, [join(cliRoot, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", built, "--logLevel", "warn"], { cwd: cliRoot, stdio: "pipe" }); // prettier-ignore
    bundle = join(built, "remotra.mjs");
  }, 60_000);
  afterAll(() => rmSync(built, { recursive: true, force: true }));

  const env = { LANG: "en_US.UTF-8", PATH: process.env.PATH, HOME: "/nonexistent", REMOTRA_API_URL: "https://api-staging.remotra.dev" }; // prettier-ignore
  const command = (root: string, args: string[], opened: string[], browser = true, cliPath = bundle) => run(args, { cwd: root, env, nodeVersion: process.versions.node, cliPath, system: { openBrowser: async (url) => { opened.push(url); return browser; } } }); // prettier-ignore

  it("opens the panel with the port, the secret and the copy after the `#`, says nothing of them, and opens it again with the same server", async () => {
    const { root, context } = copy();
    ends.push(() => rmSync(join(root, SHELL_FILE), { force: true }));
    const opened: string[] = [];
    const first = await command(root, ["shell"], opened);
    expect([first.exitCode, first.stderr]).toEqual([EXIT.ok, undefined]);
    const record = readRecord(root)!;
    // what the browser's program gets is the path of a page that only the user reads, and nothing of the secret
    expect(opened[0]).toBe(pathToFileURL(join(root, OPENING_FILE)).href);
    expect(opened[0]).not.toContain(record.launch_secret);
    const mode = statSync(join(root, OPENING_FILE)).mode & 0o777;
    expect(windows ? 0o600 : mode).toBe(0o600);
    const url = new URL(addressIn(root));
    expect([url.origin, url.pathname, url.search]).toEqual(["https://app-staging.remotra.dev", `/open/${PROJECT_ID}/docs`, ""]); // prettier-ignore
    expect(url.hash).toBe(`#shell=${record.port}.${record.launch_secret}&checkout=${context.identity.checkout_ref}`); // prettier-ignore
    const again = await command(root, ["shell", "--json"], opened);
    expect(JSON.parse(again.stdout)).toMatchObject({ ok: true, result: "opened", started: false });
    expect(opened[1]).toBe(opened[0]);
    for (const { stdout } of [first, again]) {
      expect(stdout).not.toContain(record.launch_secret);
      expect(stdout).not.toContain("#shell");
    }
    expect(readFileSync(join(root, OPENING_FILE), "utf8")).toContain(
      '<meta name="referrer" content="no-referrer">',
    );
    const headers = { origin: "https://app-staging.remotra.dev", "x-remotra-launch": passOf(record.launch_secret) }; // prettier-ignore
    expect((await ask(record, file(DOCUMENT), headers)).text).toBe("# Ação\n");
    const stopped = await command(root, ["shell", "stop"], opened);
    expect(stopped).toMatchObject({ exitCode: EXIT.ok, stdout: "Local reading ended. The panel open in the browser no longer reads this folder.\n" }); // prettier-ignore
    expect(existsSync(join(root, OPENING_FILE))).toBe(false);
    await expect(ask(record, "/identity")).rejects.toThrow("ECONNREFUSED");
    expect((await command(root, ["shell", "stop"], opened)).stdout).toBe("No local reading of this folder is running.\n"); // prettier-ignore
  });

  it("two at the same time share one server; one left by a crash does not hold the next", async () => {
    const { root, context } = copy();
    ends.push(() => rmSync(join(root, SHELL_FILE), { force: true }));
    claimRecord(root, { ...context.identity, port: 9, pid: 1, started_at: "", launch_secret: newSecret() }); // prettier-ignore
    const opened: string[] = [];
    const both = await Promise.all([command(root, ["shell"], opened), command(root, ["shell"], opened)]); // prettier-ignore
    expect(both.map(({ exitCode }) => exitCode)).toEqual([EXIT.ok, EXIT.ok]);
    expect(readRecord(root)!.launch_secret).toBe(/#shell=\d+\.([\w-]+)&/.exec(addressIn(root))![1]);
    expect((await command(root, ["shell", "stop"], opened)).exitCode).toBe(EXIT.ok);
  });

  it("without a browser it leaves no server behind; when it cannot start, it says so", async () => {
    const { root } = copy();
    const none = await command(root, ["shell"], [], false);
    expect(none).toMatchObject({ exitCode: EXIT.notExecuted, stdout: "No browser here, and the panel only reads the folder on the computer where it is. Open the project at app-staging.remotra.dev, in Chrome or Edge on that computer.\n" }); // prettier-ignore
    expect([SHELL_FILE, OPENING_FILE].some((one) => existsSync(join(root, one)))).toBe(false);
    const failed = await command(root, ["shell"], [], true, join(root, "none.mjs"));
    expect(failed).toMatchObject({ exitCode: EXIT.notExecuted, stdout: "The local reading of this folder did not start. An agent's sandbox usually prevents it: ask the agent to run remotra shell outside the sandbox.\n" }); // prettier-ignore
  });

  it("a start that takes too long is ended, so what was said to not have started does not start later", async () => {
    const { root } = copy();
    const slow = join(root, "..", "slow.mjs");
    const mark = join(root, "..", "mark");
    writeFileSync(slow, `import { writeFileSync } from "node:fs"; setTimeout(() => writeFileSync(${JSON.stringify(mark)}, ""), 1500);`); // prettier-ignore
    const context: ShellContext = { identity: { kind: "shell", project_id: PROJECT_ID, checkout_ref: "x", root }, appOrigin: APP }; // prettier-ignore
    expect(await openShell(context, { cliPath: slow, env: { PATH: process.env.PATH }, openBrowser: async () => true, startMs: 300 })).toEqual({ kind: "not_started" }); // prettier-ignore
    await new Promise((done) => setTimeout(done, 1_800));
    expect(existsSync(mark)).toBe(false);
  });

  it("outside a project, before `remotra init`, and with a word it does not know, it starts nothing", async () => {
    const { root } = copy();
    const opened: string[] = [];
    expect((await command(root, ["shell", "status"], opened)).stdout).toBe("Usage: remotra shell | remotra shell stop\n"); // prettier-ignore
    rmSync(join(root, "graph/.local"), { recursive: true });
    expect(JSON.parse((await command(root, ["shell", "--json"], opened)).stdout).result).toBe("not_initialized"); // prettier-ignore
    expect(JSON.parse((await command(join(root, ".."), ["shell", "--json"], opened, true, "")).stdout).result).toBe("no_manifest"); // prettier-ignore
    expect(opened).toEqual([]);
  });

  it.skipIf(windows)(
    "a local state that leads outside the project stops the command, and says which path",
    async () => {
      const { root } = copy();
      const outside = join(root, "..", "elsewhere");
      renameSync(join(root, "graph/.local"), outside);
      symlinkSync(outside, join(root, "graph/.local"));
      const opened: string[] = [];
      for (const args of [["shell", "--json"], ["shell", "stop", "--json"]])
      expect(JSON.parse((await command(root, args, opened)).stdout)).toMatchObject({ result: "outside_project", path: "graph/.local" }); // prettier-ignore
      expect([opened, readdirSync(join(outside, "remotra-cli")).toSorted()]).toEqual([[], ["hooks-marks.json", "state.json"]]); // prettier-ignore
    },
  );

  it("a copied folder, with the record inside, neither uses nor stops the server of the original", async () => {
    const own = await serving();
    const twin = `${own.root} copy`;
    cpSync(own.root, twin, { recursive: true });
    const stopped = await run(["shell", "stop", "--json"], { cwd: twin, env: { ...env, REMOTRA_API_URL: undefined }, nodeVersion: process.versions.node }); // prettier-ignore
    expect(JSON.parse(stopped.stdout)).toMatchObject({ result: "not_running", checkout_copied: true }); // prettier-ignore
    expect(await checkServer(own.record, own.context.identity, APP)).toBe("mine");
  });
});

it("one server in the whole CLI, on a port the system chooses", () => {
  const src = join(import.meta.dirname, "..", "src");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts")); // prettier-ignore
  const code = (name: string) =>
    readFileSync(join(src, name), "utf8").replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  expect(files.filter((name) => /\.listen\(|createServer/.test(code(name)))).toEqual([join("shell", "server.ts")]); // prettier-ignore
  expect(code(join("shell", "server.ts"))).toContain("port: 0,");
  const fixed = files.filter((name) => /\bport\s*[:=]\s*[1-9]\d*|(?:127\.0\.0\.1|localhost):\d/.test(code(name))); // prettier-ignore
  expect(fixed).toEqual([]);
});

it("a run that cannot listen ends without a record", async () => {
  const { context } = copy();
  await expect(openShell(context, { cliPath: "/nonexistent.ts", env: {}, openBrowser: async () => true })).resolves.toEqual({ kind: "not_started" }); // prettier-ignore
});
