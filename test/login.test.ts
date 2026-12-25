// `remotra login` against a test server for the device flow, and `remotra sync` with the stored token. Controls: the
// terminal shows the same code as the page; with no browser, the line with the address; the token is never in the
// project folder nor printed; without the system store, a user-only file, and the terminal says where; with it, the
// secret goes through standard input, never on the command line; when disconnected, the standard disconnected message.
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { ConfigInsideProject, chooseStore, dpapiScripts } from "../src/credentials.ts";
import { defaultSystem, refusalUpdate, storeFor } from "../src/login.ts";
import { cli, signIn, removeProject, tempProject } from "./helpers.ts";
import { CLI_VERSION } from "../src/version.ts";

const ACCESS = "eyJhbGciOiJFZERTQSJ9.acesso-secreto.sig";
const REFRESH = "R".repeat(43);
const USER_CODE = "BCDF-GHJK";

interface Script {
  /** The responses of `/v1/cli/token`, in order; the last one repeats. */
  token: { status: number; body: Record<string, unknown> }[];
  facts?: { status: number; body: Record<string, unknown> }[];
}

function send(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

let server: Server;
let url = "";
let script: Script = { token: [] };
const received: { path: string; body: Record<string, unknown>; authorization?: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    // oxlint-disable-next-line eslint/complexity -- 17, test or operations script; predates the rule; revisit when the function changes
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
        string,
        unknown
      >;
      // every sync asks first about the reading profiles: here, all of them are known
      if (request.url === "/v1/cli/profiles") return send(response, 200, { unknown: [] });
      received.push({
        path: request.url ?? "",
        body,
        authorization: request.headers.authorization,
      });
      if (request.url === "/v1/cli/device") {
        return send(response, 200, {
          device_code: "D".repeat(43),
          user_code: USER_CODE,
          verification_uri: "http://localhost:5173/cli",
          verification_uri_complete: `http://localhost:5173/cli/${USER_CODE}`,
          expires_in: 600,
          interval: 5,
        });
      }
      if (request.url === "/v1/cli/token") {
        const next = script.token.length > 1 ? script.token.shift() : script.token[0];
        return send(response, next?.status ?? 500, next?.body ?? {});
      }
      if (request.url === "/v1/facts") {
        const queue = script.facts ?? [];
        const next = queue.length > 1 ? queue.shift() : queue[0];
        return send(response, next?.status ?? 500, next?.body ?? {});
      }
      return send(response, 404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
  received.length = 0;
});

const granted = (overrides: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    access_token: ACCESS,
    token_type: "Bearer",
    expires_in: 900,
    refresh_token: REFRESH,
    account: { email: "fulano@exemplo.com", organization_slug: "org-abc123" },
    ...overrides,
  },
});
const pending = { status: 428, body: { code: "authorization_pending", retry_after: 5 } };

function project() {
  const root = tempProject({ "dossier/a.md": "# A\n" });
  roots.push(root);
  return root;
}

/** The test server's address (it only exists after `beforeAll`) and the file as storage. */
const fileEnv = () => ({ REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });

/** 600 files: two batches. */
const many = () => {
  const root = tempProject(
    Object.fromEntries(
      Array.from({ length: 600 }, (_, i) => [`dossier/docs/${i}.md`, `# Doc ${i}\n`]),
    ),
  );
  roots.push(root);
  return root;
};
const accepted = (index: number, last: boolean) => ({
  status: 200,
  body: {
    generation: last ? 1 : 0,
    part: { upload_id: "u", index, published: last },
    accepted: 1,
    omitted: [],
    conflicts: [],
    cli_update: null,
  },
});
const sentFacts = () => received.filter((r) => r.path === "/v1/facts");
const stateOf = (root: string) =>
  JSON.parse(readFileSync(join(root, "graph/.local/remotra-cli/state.json"), "utf8")) as {
    upload: { accepted_index: number; upload_id: string } | null;
    facts_ref: unknown;
  };

const configOf = (root: string) => join(root, "..", `${root.split(/[\\/]/).pop()}-config`);

/** A system keychain that exists and responds, with no stored item. */
const keychainWithoutItem = async () => ({ code: 0, stdout: "" });

/** Every file in the project folder, to check that the token is in none of them. */
function everyFile(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(readFileSync(join(entry.parentPath, entry.name), "utf8"));
  }
  return out;
}

describe("remotra login", () => {
  it("abre o navegador na página do código, mostra o mesmo código, espera e guarda fora da pasta", async () => {
    script = { token: [pending, granted()] };
    const root = project();
    const lines: string[] = [];
    const opened: string[] = [];
    const sleeps: number[] = [];
    const result = await signIn(
      root,
      ["login"],
      { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" },
      undefined,
      {
        system: {
          openBrowser: async (address: string) => {
            opened.push(address);
            return true;
          },
          sleep: async (ms: number) => {
            sleeps.push(ms);
          },
        },
        write: (text) => lines.push(text),
      },
    );
    expect(opened).toEqual([`http://localhost:5173/cli/${USER_CODE}`]);
    expect(lines).toEqual([
      `Abrimos o navegador. Confira se a página mostra o código ${USER_CODE}. Se ela não abriu, abra localhost:5173/cli/${USER_CODE} no seu navegador.\n`,
    ]);
    expect(sleeps).toEqual([5000, 5000]);
    const file = join(configOf(root), "remotra", "credentials");
    expect(result).toEqual({
      exitCode: EXIT.ok,
      stdout: `Conectado como fulano@exemplo.com. A autorização ficou em ${file}, que só o seu usuário lê.\n`,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(configOf(root), "remotra")).mode & 0o777).toBe(0o700);
    expect(readFileSync(file, "utf8")).toContain(ACCESS);
    for (const content of everyFile(root)) {
      expect(content).not.toContain(ACCESS);
      expect(content).not.toContain(REFRESH);
    }
    expect(result.stdout).not.toContain(ACCESS);
    expect(received[0]?.body).toMatchObject({
      contract_version: "cli/1",
      cli_version: CLI_VERSION,
    });
  });

  it("sem navegador: a linha do Front-end com o endereço, e o código nele", async () => {
    script = { token: [granted()] };
    const root = project();
    const lines: string[] = [];
    await signIn(
      root,
      ["login"],
      { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file", LANG: "pt_BR.UTF-8" },
      undefined,
      {
        write: (text) => lines.push(text),
      },
    );
    expect(lines).toEqual([
      `Sem navegador aqui. Abra localhost:5173/cli/${USER_CODE} no seu navegador e confira o código.\n`,
    ]);
  });

  // The system command that opens the browser can start without any page opening (an
  // agent's sandbox); the checked link always goes with the code, in the three languages.
  it("o navegador «abriu»: o link conferido vai junto com o código, nos três idiomas", async () => {
    const expected = {
      "pt_BR.UTF-8": `Abrimos o navegador. Confira se a página mostra o código ${USER_CODE}. Se ela não abriu, abra localhost:5173/cli/${USER_CODE} no seu navegador.\n`,
      "en_US.UTF-8": `We opened your browser. Check that the page shows the code ${USER_CODE}. If it did not open, open localhost:5173/cli/${USER_CODE} in your browser.\n`,
      "es_419.UTF-8": `Abrimos el navegador. Revisa que la página muestre el código ${USER_CODE}. Si no se abrió, abre localhost:5173/cli/${USER_CODE} en tu navegador.\n`,
    };
    for (const [lang, line] of Object.entries(expected)) {
      script = { token: [granted()] };
      const lines: string[] = [];
      await signIn(
        project(),
        ["login"],
        { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file", LANG: lang },
        undefined,
        {
          system: { openBrowser: async () => true, sleep: async () => {} },
          write: (text) => lines.push(text),
        },
      );
      expect({ lang, lines }).toEqual({ lang, lines: [line] });
    }
  });

  it("recusado no navegador ou com o código vencido: «A autorização não foi concluída»", async () => {
    for (const refusal of [{ code: "authorization_denied" }, { code: "code_expired" }]) {
      script = { token: [{ status: 403, body: refusal }] };
      const result = await signIn(project(), ["login"], {
        REMOTRA_API_URL: url,
        REMOTRA_CREDENTIAL_STORE: "file",
      });
      expect(result).toEqual({
        exitCode: EXIT.notExecuted,
        stdout: "A autorização não foi concluída. Para conectar, rode remotra login de novo.\n",
      });
    }
  });

  it("perguntar rápido demais aumenta o intervalo; o prazo do código acaba a espera", async () => {
    script = { token: [{ status: 429, body: { code: "rate_limited", retry_after: 5 } }, pending] };
    const sleeps: number[] = [];
    let clock = 0;
    const result = await signIn(
      project(),
      ["login"],
      { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" },
      undefined,
      {
        system: {
          sleep: async (ms: number) => {
            sleeps.push(ms);
            clock += ms;
          },
          now: () => clock,
        },
      },
    );
    expect(sleeps.slice(0, 3)).toEqual([5000, 10000, 10000]);
    expect(result.exitCode).toBe(EXIT.notExecuted);
  });

  it("nos três idiomas: en e es-419", async () => {
    script = { token: [granted()] };
    const en = await signIn(project(), ["login"], {
      REMOTRA_API_URL: url,
      REMOTRA_CREDENTIAL_STORE: "file",
      LANG: "en_US.UTF-8",
    });
    expect(en.stdout).toMatch(
      /^Connected as fulano@exemplo\.com\. The authorization was saved in .*credentials, which only your user can read\.\n$/,
    );
    const es = await signIn(project(), ["login"], {
      REMOTRA_API_URL: url,
      REMOTRA_CREDENTIAL_STORE: "file",
      LANG: "es_MX.UTF-8",
    });
    expect(es.stdout).toMatch(
      /^Conectado como fulano@exemplo\.com\. La autorización quedó en .*credentials, que solo tu usuario puede leer\.\n$/,
    );
  });
});

const refusingKeychain = async (_: string, args: readonly string[]) => ({
  code: args[0] === "-i" ? 1 : 0,
  stdout: "",
});

describe("o armazenamento do sistema", () => {
  it("no macOS, o chaveiro pelo `security`: o segredo só pela entrada padrão, nunca na linha de comando", async () => {
    script = { token: [granted()] };
    const calls: { command: string; args: readonly string[]; input?: string }[] = [];
    let stored = "";
    const run = async (command: string, args: readonly string[], input?: string) => {
      calls.push({ command, args, ...(input ? { input } : {}) });
      if (args[0] === "-i") stored = /-w (\S+)/.exec(input ?? "")?.[1] ?? "";
      if (args[0] === "find-generic-password") return { code: stored ? 0 : 44, stdout: stored };
      return { code: 0, stdout: "" };
    };
    const root = project();
    const result = await signIn(root, ["login"], { REMOTRA_API_URL: url }, undefined, {
      system: { platform: "darwin", run },
    });
    expect(result.stdout).toBe("Conectado como fulano@exemplo.com.\n");
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(ACCESS);
      expect(call.args.join(" ")).not.toContain(
        Buffer.from(ACCESS).toString("base64url").slice(0, 20),
      );
    }
    expect(
      calls.some(
        (call) => call.args[0] === "-i" && (call.input ?? "").includes("add-generic-password"),
      ),
    ).toBe(true);
    // The sync reads the token back through `security`, with no file at all.
    script = {
      token: [granted()],
      facts: [
        { status: 200, body: { generation: 1, accepted: 1, conflicts: [], cli_update: null } },
      ],
    };
    await cli(root, ["init"], { REMOTRA_API_URL: url }, undefined, {
      system: { platform: "darwin", run },
    });
    const sync = await cli(root, ["sync"], { REMOTRA_API_URL: url }, undefined, {
      system: { platform: "darwin", run },
    });
    expect(sync.exitCode).toBe(EXIT.ok);
    expect(received.at(-1)?.authorization).toBe(`Bearer ${ACCESS}`);
  });

  it("no Windows, a proteção de dados pelo PowerShell lê o segredo da entrada padrão", () => {
    const scripts = dpapiScripts(
      "C:\\Users\\fulano\\AppData\\Roaming\\remotra\\credentials-x.dpapi",
    );
    expect(scripts.write).toContain("[Console]::In.ReadToEnd()");
    expect(scripts.write).toContain("ConvertFrom-SecureString");
    expect(scripts.read).toContain("ConvertTo-SecureString");
  });

  it("um chaveiro que recusa a gravação cai no arquivo, e o terminal diz onde", async () => {
    script = { token: [granted()] };
    const result = await signIn(project(), ["login"], { REMOTRA_API_URL: url }, undefined, {
      system: { platform: "darwin", run: refusingKeychain },
    });
    expect(result.stdout).toMatch(
      /A autorização ficou em .*credentials, que só o seu usuário lê\.\n$/,
    );
  });
});

describe("remotra sync com o token guardado", () => {
  const syncOk = {
    status: 200,
    body: {
      generation: 1,
      part: { upload_id: "u", index: 0, published: true },
      accepted: 1,
      omitted: [],
      conflicts: [],
      cli_update: null,
    },
  };

  it("sem login: «Este CLI ainda não foi autorizado»", async () => {
    const root = project();
    await cli(root, ["init"], { REMOTRA_API_URL: url });
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: url,
      REMOTRA_CREDENTIAL_STORE: "file",
    });
    expect(result.stdout).toBe("Este CLI ainda não foi autorizado. Rode remotra login.\n");
  });

  it("usa o token guardado; vencido, renova antes de mandar", async () => {
    const root = project();
    await cli(root, ["init"], { REMOTRA_API_URL: url });
    script = { token: [granted({ expires_in: 1 })] };
    await signIn(root, ["login"], { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });
    script = { token: [granted({ access_token: "novo.token.renovado" })], facts: [syncOk] };
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: url,
      REMOTRA_CREDENTIAL_STORE: "file",
    });
    expect(result.exitCode).toBe(EXIT.ok);
    expect(received.filter((r) => r.path === "/v1/cli/token").at(-1)?.body).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: REFRESH,
    });
    expect(received.at(-1)).toMatchObject({
      path: "/v1/facts",
      authorization: "Bearer novo.token.renovado",
    });
  });

  it("desconectado na conta: «Este CLI foi desconectado da conta»", async () => {
    const root = project();
    await cli(root, ["init"], { REMOTRA_API_URL: url });
    script = { token: [granted()] };
    await signIn(root, ["login"], { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });
    script = {
      token: [{ status: 401, body: { code: "unauthorized" } }],
      facts: [{ status: 401, body: { code: "unauthorized" } }],
    };
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: url,
      REMOTRA_CREDENTIAL_STORE: "file",
    });
    expect(result).toEqual({
      exitCode: EXIT.notExecuted,
      stdout: "Este CLI foi desconectado da conta. Rode remotra login.\n",
    });
  });

  // `remotra sync` in resumable batches. An `unauthorized` refusal in the middle of the upload renews once and sends the
  // same batch; if the renewal is refused, the CLI was disconnected and the upload stays where it stopped, and the next
  // sync, after `remotra login`, resumes from the batch after the last accepted one.
  describe("no meio de um envio em lotes", () => {
    it("a autorização revogada no segundo lote: desconectado, nada publicado, e o login seguinte retoma", async () => {
      const root = many();
      await cli(root, ["init"], { REMOTRA_API_URL: url });
      script = { token: [granted()] };
      await signIn(root, ["login"], fileEnv());
      received.length = 0;
      script = {
        token: [{ status: 401, body: { code: "unauthorized" } }],
        facts: [accepted(0, false), { status: 401, body: { code: "unauthorized" } }],
      };
      const result = await cli(root, ["sync"], fileEnv());
      expect(result).toEqual({
        exitCode: EXIT.notExecuted,
        stdout:
          "Este CLI foi desconectado da conta. Rode remotra login.\n" +
          "O envio parou no lote 2 de 2, e nada foi publicado. Rode remotra sync de novo para continuar de onde parou.\n",
      });
      expect(sentFacts().map((r) => (r.body.part as { index: number }).index)).toEqual([0, 1]);
      const upload = stateOf(root).upload;
      expect(upload).toMatchObject({ accepted_index: 0 });
      expect(stateOf(root).facts_ref).toBeNull();

      script = { token: [granted({ access_token: "outro.token.novo" })] };
      await signIn(root, ["login"], fileEnv());
      received.length = 0;
      script = { token: [granted()], facts: [accepted(1, true)] };
      const resumed = await cli(root, ["sync", "--json"], fileEnv());
      expect(resumed.exitCode).toBe(EXIT.ok);
      expect(sentFacts()).toHaveLength(1);
      expect(sentFacts()[0]).toMatchObject({ authorization: "Bearer outro.token.novo" });
      expect(sentFacts()[0]?.body.part).toMatchObject({
        upload_id: upload?.upload_id,
        index: 1,
        last: true,
      });
    });

    it("o token vencido no segundo lote: renova uma vez e manda o mesmo lote, com o token novo", async () => {
      const root = many();
      await cli(root, ["init"], { REMOTRA_API_URL: url });
      script = { token: [granted()] };
      await signIn(root, ["login"], fileEnv());
      received.length = 0;
      script = {
        token: [granted({ access_token: "renovado.no.meio" })],
        facts: [
          accepted(0, false),
          { status: 401, body: { code: "unauthorized" } },
          accepted(1, true),
        ],
      };
      const result = await cli(root, ["sync"], fileEnv());
      expect(result.exitCode).toBe(EXIT.ok);
      expect(
        sentFacts().map((r) => [(r.body.part as { index: number }).index, r.authorization]),
      ).toEqual([
        [0, `Bearer ${ACCESS}`],
        [1, `Bearer ${ACCESS}`],
        [1, "Bearer renovado.no.meio"],
      ]);
      expect(sentFacts()[1]?.body).toEqual(sentFacts()[2]?.body);
    });
  });

  // The guard "the token outside the project folder" and the forced file only outside production.
  const INSIDE =
    "A pasta de configuração do usuário fica dentro desta pasta do projeto, e a autorização não pode ficar no projeto. Peça ao agente para apontar HOME ou XDG_CONFIG_HOME para fora dela.\n";

  it("com a pasta de configuração dentro do projeto, o login recusa antes de pedir o código, sem gravar nada", async () => {
    script = { token: [granted()] };
    const root = project();
    const before = everyFile(root).length;
    const result = await signIn(root, ["login"], {
      ...fileEnv(),
      XDG_CONFIG_HOME: join(root, ".config"),
    });
    expect(result).toEqual({ exitCode: EXIT.notExecuted, stdout: INSIDE });
    expect(received).toEqual([]);
    expect(everyFile(root).length).toBe(before);
  });

  it("com HOME dentro do projeto, o sync recusa com a mesma linha, sem ler nem mandar nada", async () => {
    const root = project();
    await cli(root, ["init"], {});
    const before = everyFile(root).length;
    const result = await cli(root, ["sync"], {
      ...fileEnv(),
      XDG_CONFIG_HOME: undefined,
      HOME: root,
    });
    expect(result).toEqual({ exitCode: EXIT.notExecuted, stdout: INSIDE });
    expect(received).toEqual([]);
    expect(everyFile(root).length).toBe(before);
  });

  it("o armazenamento recusa por si o arquivo dentro do projeto (a defesa sob o login e o sync)", async () => {
    const root = project();
    await expect(
      chooseStore({
        apiUrl: url,
        cwd: root,
        env: { XDG_CONFIG_HOME: join(root, "sub") },
        platform: "linux",
        run: async () => ({ code: -1, stdout: "" }),
        forceFile: true,
      }),
    ).rejects.toBeInstanceOf(ConfigInsideProject);
  });

  it("na API de produção, o arquivo forçado não é usado: o armazenamento do sistema, quando existe", async () => {
    const root = project();
    const system = {
      platform: "darwin" as const,
      run: keychainWithoutItem,
      openBrowser: async () => false,
      sleep: async () => {},
      now: () => Date.now(),
    };
    const env = { XDG_CONFIG_HOME: configOf(root), REMOTRA_CREDENTIAL_STORE: "file" };
    expect((await storeFor(root, env, system)).kind).toBe("system");
    // The counterproof: outside production, the same request uses the file.
    expect((await storeFor(root, { ...env, REMOTRA_API_URL: url }, system)).kind).toBe("file");
  });

  it("na API de produção, o token do ambiente e o arquivo forçado não valem", async () => {
    const root = project();
    await cli(root, ["init"], {});
    const result = await cli(root, ["sync"], {
      REMOTRA_CLI_TOKEN: "rtt1.x.y",
      REMOTRA_CREDENTIAL_STORE: "file",
    });
    expect(result.stdout).toBe("Este CLI ainda não foi autorizado. Rode remotra login.\n");
  });
});

// The authorization address is checked before opening, and the renewal only disconnects on a 401.
describe("o endereço da autorização", () => {
  it("a origem confiável é a do app da API: api → app, api-staging → app-staging; local, o próprio computador", async () => {
    const { trustedAppOrigin, isSafeVerificationUrl } = await import("../src/login.ts");
    expect(trustedAppOrigin("https://api.remotra.dev")).toBe("https://app.remotra.dev");
    expect(trustedAppOrigin("https://api-staging.remotra.dev")).toBe(
      "https://app-staging.remotra.dev",
    );
    expect(trustedAppOrigin("http://127.0.0.1:8787")).toBeNull();
    expect(trustedAppOrigin("http://api.remotra.dev")).toBeUndefined();
    expect(trustedAppOrigin("https://outro.remotra.dev")).toBeUndefined();
    const api = "https://api-staging.remotra.dev";
    expect(isSafeVerificationUrl("https://app-staging.remotra.dev/cli/BCDF-GHJK", api)).toBe(true);
    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://app-staging.remotra.dev/cli/X",
      "https://app.remotra.dev/cli/X",
      "https://app-staging.remotra.dev.evil.example/cli/X",
      "https://evil.example/cli/X",
      "C:\\Windows\\System32\\calc.exe",
      "não é endereço",
    ])
      expect({ bad, safe: isSafeVerificationUrl(bad, api) }).toEqual({ bad, safe: false });
    expect(isSafeVerificationUrl("http://localhost:5173/cli/X", "http://127.0.0.1:8787")).toBe(
      true,
    );
    expect(isSafeVerificationUrl("https://evil.example/cli/X", "http://127.0.0.1:8787")).toBe(
      false,
    );
  });

  it("um endereço de outra origem: saída 1, o navegador não é chamado, e a linha mostra o código e a origem confiável", async () => {
    const opened: string[] = [];
    const evil = createServer((request, response) => {
      request.resume();
      request.on("end", () =>
        send(response, 200, {
          device_code: "D".repeat(43),
          user_code: USER_CODE,
          verification_uri: "file:///etc",
          verification_uri_complete: "file:///etc/passwd",
          expires_in: 600,
          interval: 5,
        }),
      );
    });
    await new Promise<void>((resolve) => evil.listen(0, "127.0.0.1", resolve));
    const evilUrl = `http://127.0.0.1:${(evil.address() as { port: number }).port}`;
    try {
      const root = project();
      const result = await signIn(
        root,
        ["login"],
        { REMOTRA_API_URL: evilUrl, REMOTRA_CREDENTIAL_STORE: "file" },
        undefined,
        { system: { openBrowser: async (u: string) => (opened.push(u), true) } },
      );
      expect(result.exitCode).toBe(EXIT.contract);
      expect(opened).toEqual([]);
      expect(result.stdout).toContain(USER_CODE);
      expect(result.stdout).toContain("não é do Remotra");
    } finally {
      await new Promise<void>((resolve) => evil.close(() => resolve()));
    }
  });
});

// The login edges: the local host's protocol, the normalized address and a 400 on renewal.
describe("as arestas do login", () => {
  it("com a API local, só http: ou https: do próprio computador; nunca file:, nem outro protocolo do host local", async () => {
    const { isSafeVerificationUrl } = await import("../src/login.ts");
    const local = "http://127.0.0.1:8787";
    expect(isSafeVerificationUrl("http://localhost:5173/cli/X", local)).toBe(true);
    expect(isSafeVerificationUrl("https://127.0.0.1:5173/cli/X", local)).toBe(true);
    for (const bad of [
      "file://localhost/etc/passwd",
      "ftp://localhost/cli/X",
      "ws://localhost:5173/cli/X",
    ])
      expect({ bad, safe: isSafeVerificationUrl(bad, local) }).toEqual({ bad, safe: false });
    // without the local API, the computer's own address is not trusted
    expect(isSafeVerificationUrl("http://localhost:5173/cli/X", "https://api.remotra.dev")).toBe(
      false,
    );
  });

  it("o navegador recebe o endereço normalizado (parsed.href), não a string do servidor", async () => {
    const opened: string[] = [];
    const odd = createServer((request, response) => {
      request.resume();
      request.on("end", () =>
        send(response, 200, {
          device_code: "D".repeat(43),
          user_code: USER_CODE,
          verification_uri: "http://LOCALHOST:5173/cli",
          verification_uri_complete: "http://LOCALHOST:5173/cli/BCDF GHJK",
          expires_in: 1,
          interval: 5,
        }),
      );
    });
    await new Promise<void>((resolve) => odd.listen(0, "127.0.0.1", resolve));
    const oddUrl = `http://127.0.0.1:${(odd.address() as { port: number }).port}`;
    try {
      await signIn(
        project(),
        ["login"],
        { REMOTRA_API_URL: oddUrl, REMOTRA_CREDENTIAL_STORE: "file" },
        undefined,
        {
          system: {
            openBrowser: async (u: string) => (opened.push(u), true),
            sleep: async () => {},
          },
        },
      );
      expect(opened).toEqual(["http://localhost:5173/cli/BCDF%20GHJK"]);
    } finally {
      await new Promise<void>((resolve) => odd.close(() => resolve()));
    }
  });

  it("um 400 na renovação é recusa, não falha passageira: «Este CLI foi desconectado da conta»", async () => {
    const root = project();
    await cli(root, ["init"], { REMOTRA_API_URL: url });
    script = { token: [granted({ expires_in: 1 })] };
    await signIn(root, ["login"], { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });
    script = { token: [{ status: 400, body: { code: "request_invalid" } }] };
    const result = await cli(root, ["sync"], {
      REMOTRA_API_URL: url,
      REMOTRA_CREDENTIAL_STORE: "file",
    });
    expect(result).toEqual({
      exitCode: EXIT.notExecuted,
      stdout: "Este CLI foi desconectado da conta. Rode remotra login.\n",
    });
  });
});

describe("a renovação que só desconecta no 401", () => {
  for (const status of [429, 500, 503]) {
    it(`um ${status} na renovação: a linha de falha passageira, o token guardado fica, e os fatos esperam`, async () => {
      const root = project();
      await cli(root, ["init"], { REMOTRA_API_URL: url });
      script = { token: [granted({ expires_in: 1 })] };
      await signIn(root, ["login"], { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });
      script = { token: [{ status, body: { code: "service_unavailable" } }] };
      received.length = 0;
      const env = { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" };
      const failed = await cli(root, ["sync"], env);
      expect(failed).toEqual({
        exitCode: EXIT.notExecuted,
        stdout:
          "O Remotra não respondeu agora. Os fatos ficaram guardados e o CLI continua autorizado. Rode remotra sync de novo daqui a pouco.\n",
      });
      expect(received.some((r) => r.path === "/v1/facts")).toBe(false);
      // the stored token stayed: the next renewal uses the same refresh_token and the upload continues
      script = { token: [granted({ access_token: "novo.token.renovado" })], facts: [{ status: 200, body: { generation: 1, part: { upload_id: "u", index: 0, published: true }, accepted: 1, omitted: [], conflicts: [], cli_update: null } }] }; // prettier-ignore
      const again = await cli(root, ["sync", "--no-wait"], env);
      expect(again.exitCode).toBe(EXIT.ok);
      expect(received.filter((r) => r.path === "/v1/cli/token").at(-1)?.body).toMatchObject({
        refresh_token: REFRESH,
      });
    });
  }

  // A CLI below the minimum is refused with 426 on renewal too; it must see the version to install,
  // never the transient-failure line, and the stored token stays.
  const update = { version: "0.3.3", integrity: `sha512-${"U".repeat(86)}==` };
  const outdated = { status: 426, body: { code: "cli_version_unsupported", minimum_version: "0.3.3", update } }; // prettier-ignore

  it("um 426 cli_version_unsupported na renovação do token expirado: a linha da mínima e o update, nada enviado", async () => {
    const root = project();
    await cli(root, ["init"], { REMOTRA_API_URL: url });
    script = { token: [granted({ expires_in: 1 })] };
    await signIn(root, ["login"], { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });
    const env = { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" };
    script = { token: [outdated] };
    received.length = 0;
    const line = await cli(root, ["sync"], env);
    expect(line.exitCode).toBe(EXIT.contract);
    expect(line.stdout).toContain("a versão mínima é 0.3.3");
    expect(line.stdout).toContain("Há uma versão nova do Remotra CLI, a 0.3.3.");
    expect(received.some((r) => r.path === "/v1/facts")).toBe(false);
    script = { token: [outdated] };
    const json = JSON.parse((await cli(root, ["sync", "--json"], env)).stdout.trim().split("\n").pop()!) as Record<string, unknown>; // prettier-ignore
    expect(json).toMatchObject({ result: "refused", minimum_version: "0.3.3", update });
    // the stored token stayed: the next renewal sends the same refresh_token
    expect(received.filter((r) => r.path === "/v1/cli/token").at(-1)?.body).toMatchObject({
      refresh_token: REFRESH,
    });
  });

  it("um 426 cli_version_unsupported na renovação depois de um unauthorized dos fatos: a recusa com o update", async () => {
    const root = project();
    await cli(root, ["init"], { REMOTRA_API_URL: url });
    script = { token: [granted()] };
    await signIn(root, ["login"], { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" });
    script = { facts: [{ status: 401, body: { code: "unauthorized" } }], token: [outdated] };
    const env = { REMOTRA_API_URL: url, REMOTRA_CREDENTIAL_STORE: "file" };
    const json = JSON.parse((await cli(root, ["sync", "--json"], env)).stdout.trim().split("\n").pop()!) as Record<string, unknown>; // prettier-ignore
    expect(json).toMatchObject({ result: "refused", minimum_version: "0.3.3", update });
  });
});

// `remotra login` below the minimum version shows the version to install.
describe("o login abaixo da mínima, com o update", () => {
  it("a linha da mínima, a da versão nova e o update no --json", async () => {
    const update = { version: "0.3.1", integrity: `sha512-${"U".repeat(86)}==` };
    const old = createServer((request, response) => {
      request.resume();
      request.on("end", () =>
        send(response, 426, { code: "cli_version_unsupported", minimum_version: "0.3.1", update }),
      );
    });
    await new Promise<void>((resolve) => old.listen(0, "127.0.0.1", resolve));
    const oldUrl = `http://127.0.0.1:${(old.address() as { port: number }).port}`;
    try {
      const root = project();
      const env = { REMOTRA_API_URL: oldUrl, REMOTRA_CREDENTIAL_STORE: "file" };
      const line = await signIn(root, ["login"], env);
      expect(line.exitCode).toBe(EXIT.contract);
      expect(line.stdout).toContain("a versão mínima é 0.3.1");
      expect(line.stdout).toContain("Há uma versão nova do Remotra CLI, a 0.3.1.");
      const json = JSON.parse((await signIn(root, ["login", "--json"], env)).stdout.trim().split("\n").pop()!) as Record<string, unknown>; // prettier-ignore
      expect(json).toMatchObject({ result: "refused", minimum_version: "0.3.1", update });
    } finally {
      await new Promise<void>((resolve) => old.close(() => resolve()));
    }
  });
});

// The refusal's update only passes in the exact form (the x.y.z version and the whole sha512 integrity digest).
describe("a forma do update da recusa", () => {
  const integrity = `sha512-${"U".repeat(86)}==`;
  it("aceita a versão x.y.z com o resumo sha512 de 88 caracteres", () => {
    expect(refusalUpdate({ version: "0.3.1", integrity })).toEqual({ version: "0.3.1", integrity });
  });

  it.each([
    ["a versão com prefixo", { version: "v0.3.1", integrity }],
    ["a versão com sufixo", { version: "0.3.1-beta", integrity }],
    ["a versão incompleta", { version: "0.3", integrity }],
    ["o resumo curto", { version: "0.3.1", integrity: "sha512-abc=" }],
    ["o resumo de outro algoritmo", { version: "0.3.1", integrity: `sha256-${"U".repeat(86)}==` }],
    [
      "o resumo com caractere fora do base64",
      { version: "0.3.1", integrity: `sha512-${"U".repeat(85)}%==` },
    ],
    ["a versão com lixo antes", { version: "x0.3.1", integrity }],
    ["a versão com lixo depois", { version: "0.3.1x", integrity }],
    ["o resumo com lixo antes", { version: "0.3.1", integrity: `x${integrity}` }],
    ["o resumo com lixo depois", { version: "0.3.1", integrity: `${integrity}x` }],
    ["o update ausente", null],
  ])("recusa %s", (_name, value) => {
    expect(refusalUpdate(value)).toBeNull();
  });
});

const browser = (opened: string[]) => ({
  openBrowser: async (address: string) => {
    opened.push(address);
    return true;
  },
  sleep: async () => {},
});

// Under an agent's sandbox the machine refuses both places, and the person must not authorize something that is lost.
describe.skipIf(process.platform === "win32")(
  "a machine that refuses to save the authorization",
  () => {
    it("says so before anything: no code is asked for, no browser opens, and what to do is said", async () => {
      script = { token: [granted()] };
      const root = project();
      mkdirSync(configOf(root), { mode: 0o500 });
      const opened: string[] = [];
      const refused: string[] = [];
      const system = {
        ...browser(opened),
        platform: "darwin" as const,
        run: async (command: string, args: readonly string[]) => {
          refused.push([command, ...args].join(" "));
          return { code: args[0] === "help" ? 0 : 1, stdout: "" };
        },
      };
      const path = join(configOf(root), "remotra", "credentials");
      const result = await signIn(root, ["login"], { REMOTRA_API_URL: url }, undefined, { system });
      expect(result).toEqual({
        exitCode: EXIT.notExecuted,
        stdout: `O Remotra CLI não consegue gravar a autorização nesta máquina, em ${path}, e por isso não abriu o navegador. Peça ao agente para rodar remotra login fora do sandbox dele; se não houver sandbox, para conferir a permissão dessa pasta.\n`,
      });
      // the keychain was tried too
      expect(refused).toContain("/usr/bin/security -i");
      const machine = await signIn(root, ["login", "--json"], { REMOTRA_API_URL: url }, undefined, { system }); // prettier-ignore
      expect(JSON.parse(machine.stdout)).toMatchObject({ ok: false, result: "cannot_save", path, authorized: false }); // prettier-ignore
      expect([opened, received]).toEqual([[], []]);
      chmodSync(configOf(root), 0o700);
    });

    it("refused only after the person authorized, it says that nothing was kept, with no raw error", async () => {
      const root = project();
      const folder = join(configOf(root), "remotra");
      script = { token: [granted()] };
      const system = {
        openBrowser: async () => true,
        // between the trial and the save, a file takes the place of the folder
        sleep: async () => {
          rmSync(folder, { recursive: true });
          writeFileSync(folder, "");
        },
      };
      const result = await signIn(root, ["login"], fileEnv(), undefined, { system });
      expect(result).toEqual({
        exitCode: EXIT.notExecuted,
        stdout: `Você autorizou, mas esta máquina recusou a gravação em ${join(folder, "credentials")}, e nada ficou guardado. Peça ao agente para conferir a permissão dessa pasta e rodar remotra login de novo.\n`,
      });
    });

    it("the authorization is not left behind when it cannot take its place", async () => {
      const root = project();
      const file = join(configOf(root), "remotra", "credentials");
      const store = await storeFor(root, { XDG_CONFIG_HOME: configOf(root), ...fileEnv() }, defaultSystem({})); // prettier-ignore
      // a folder with something inside, where the file should go
      mkdirSync(join(file, "x"), { recursive: true });
      const credentials = { access_token: ACCESS, refresh_token: REFRESH, expires_at: 1, account: { email: "a@x.com", organization_slug: "x" } }; // prettier-ignore
      await expect(store.write(credentials)).rejects.toThrow("rename");
      expect(readdirSync(join(configOf(root), "remotra"))).toEqual(["credentials"]);
    });

    it("the trial leaves what was saved as it was, and nothing of its own", async () => {
      const root = project();
      script = { token: [granted()] };
      await signIn(root, ["login"], fileEnv(), undefined, { system: browser([]) });
      const file = join(configOf(root), "remotra", "credentials");
      const before = readFileSync(file, "utf8");
      script = { token: [{ status: 400, body: { code: "access_denied" } }] };
      const denied = await signIn(root, ["login"], fileEnv(), undefined, { system: browser([]) });
      expect(denied.stdout).toBe("A autorização não foi concluída. Para conectar, rode remotra login de novo.\n"); // prettier-ignore
      expect(readFileSync(file, "utf8")).toBe(before);
      expect(readdirSync(join(configOf(root), "remotra")).toSorted()).toEqual(["credentials", "login.json"]); // prettier-ignore
    });

    it.each([
      ["darwin", "/usr/bin/security", {}],
      ["linux", "secret-tool", { DBUS_SESSION_BUS_ADDRESS: "unix:path=/x" }],
      ["win32", "powershell.exe", {}],
    ] as const)(
      "on %s the trial is another entry of %s, erased, and never the one of the account",
      async (platform, tool, env) => {
        const asked: { line: string; input: string }[] = [];
        const run = async (command: string, args: readonly string[], input = "") => {
          asked.push({ line: [command, ...args].join(" "), input });
          return { code: 0, stdout: "" };
        };
        const root = project();
        const store = await chooseStore({ apiUrl: "https://api.remotra.dev", cwd: root, env: { HOME: "/home/x", APPDATA: "C:\\x", ...env }, platform, run, forceFile: false }); // prettier-ignore
        expect(store.kind).toBe("system");
        asked.length = 0;
        expect(await store.canWrite()).toBe(true);
        const all = asked.map(({ line, input }) => `${line} ${input}`);
        expect(all.every((one) => one.startsWith(tool))).toBe(true);
        expect(all.every((one) => /trial/.test(one))).toBe(true);
        expect(all.join("\n")).toMatch(/delete-generic-password|clear service|Remove-Item/);
      },
    );
  },
);
