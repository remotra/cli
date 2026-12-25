// Temporary project folders and a fake server on 127.0.0.1, on a port chosen by the system.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs"; // prettier-ignore
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type RunOptions, type RunResult, run } from "../src/cli.ts";

export const PROJECT_ID = "a3000000-0000-4000-8000-0000000000a2";
export const TOKEN = "rtt1.token-secreto-de-teste.assinatura";

/**
 * Generic extraction profiles, one per stage, with no document class: the format the CLI reads, as the server's `init`
 * would deliver it, without any method. Tests that need the method's classes install the method's profiles.
 */
export const GENERIC_PROFILES: Readonly<Record<string, object>> = Object.fromEntries(
  (
    [
      ["docs", ["*-docs/**"]],
      ["design", ["design-system-*/**", "*-docs/foundation/design-system-*/**"]],
      ["dev", ["*-dev/**"]],
    ] as const
  ).map(([stage, appliesTo]) => [
    stage,
    {
      profile_format: 1,
      stage,
      source: { methodology: "generic-test", version: "1.0.0" },
      profile_version: "1.0.0",
      applies_to: appliesTo,
      exclude: [],
      declaration_files: [],
      anchor_markers: [],
      classes: [],
      props: {},
      relations: [],
      aliases: { documents: {}, code_prefixes: [], lookups: [] },
    },
  ]),
);

/** Writes the generic profiles to `graph/profiles/`, as an agent writes those of the server's `init`. */
export function writeProfiles(
  root: string,
  profiles: Readonly<Record<string, object>> = GENERIC_PROFILES,
): void {
  mkdirSync(join(root, "graph", "profiles"), { recursive: true });
  for (const [stage, profile] of Object.entries(profiles))
    writeFileSync(
      join(root, "graph", "profiles", `${stage}.json`),
      `${JSON.stringify(profile, null, 2)}\n`,
    );
}

export function tempProject(files: Record<string, string> = {}, manifest = true): string {
  const root = mkdtempSync(join(tmpdir(), "remotra-cli-"));
  if (manifest) {
    writeFileSync(join(root, "remotra.json"), JSON.stringify({ project_id: PROJECT_ID }));
    writeProfiles(root);
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** Says in the run's summary what a test could not prove on this machine. */
export function sayUnproved(text: string): void {
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary) appendFileSync(summary, `- **Warning, not proved on this machine:** ${text}\n`);
}

/** What a call gives, or the code of its error, in words. */
const said = (what: string, read: () => unknown): string => {
  try {
    return `${what}: ${JSON.stringify(read())}`;
  } catch (error) {
    return `${what}: ${(error as NodeJS.ErrnoException).code ?? String(error)}`;
  }
};
/** What a program of the system says, in one line. */
const system = (command: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: "utf8" });
  return `${status} ${stdout}${stderr}`.replaceAll(/\s+/g, " ").trim();
};

/**
 * What this process gets from a folder that a test closed, in one line for the message of a failure: a machine may keep it
 * open for who runs the tests, and then it is the test that proves nothing, not the CLI that is wrong.
 */
export function closedOrNot(folder: string): { closed: boolean; open: boolean; told: string } {
  let closed = false;
  let open = false;
  try {
    readdirSync(folder);
    open = true;
  } catch (error) {
    closed = ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
  const facts = [
    said("list", () => readdirSync(folder)),
    said("list with types", () => readdirSync(folder, { withFileTypes: true }).length),
    said("stat", () => statSync(folder).isDirectory()),
    ...(process.platform === "win32"
      ? [
          said("rules", () => system("icacls", folder)),
          said("privileges", () => system("whoami", "/priv")),
        ]
      : []),
  ];
  const verdict = closed
    ? "THE FOLDER WAS CLOSED to this process: if this is red, the CLI is wrong"
    : "THE FOLDER WAS NOT CLOSED to this process: the test proves nothing here, and says nothing against the CLI";
  return { closed, open, told: `${verdict} [${facts.join("; ")}]` };
}

export const removeProject = (root: string): void => rmSync(root, { recursive: true, force: true });

export interface Received {
  readonly authorization: string | undefined;
  readonly body: Record<string, unknown>;
  /** The method and the path with the query (the index wait does `GET /v1/facts/index?…`). */
  readonly method: string;
  readonly url: string;
}

export interface FakeApp {
  readonly url: string;
  readonly received: Received[];
  /** The questions about the reading profiles, apart: every `sync` asks one first, and by default all of them are known. */
  readonly asked: Received[];
  /** Another answer to that question. */
  profiles(answer: { status: number; body: unknown }): void;
  respond(status: number, body: unknown): void;
  /** One response per request, computed from the body; replaces `respond` while defined. */
  handle(
    handler:
      | ((
          body: Record<string, unknown>,
          n: number,
          request: { method: string; url: string },
        ) => { status: number; body: unknown })
      | null,
  ): void;
  close(): Promise<void>;
}

export async function fakeApp(): Promise<FakeApp> {
  const received: Received[] = [];
  const asked: Received[] = [];
  let known: { status: number; body: unknown } = { status: 200, body: { unknown: [] } };
  let next: { status: number; body: unknown } = { status: 500, body: {} };
  let handler:
    | ((
        body: Record<string, unknown>,
        n: number,
        request: { method: string; url: string },
      ) => { status: number; body: unknown })
    | null = null;
  const server: Server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      const meta = { method: request.method ?? "", url: request.url ?? "" };
      const question = meta.url === "/v1/cli/profiles";
      (question ? asked : received).push({ authorization: request.headers.authorization, body, ...meta }); // prettier-ignore
      const reply = question ? known : handler ? handler(body, received.length - 1, meta) : next;
      // the answer never arrives: the connection ends without one
      if (reply.status === 0) return void request.socket.destroy();
      response.writeHead(reply.status, { "content-type": "application/json" });
      response.end(JSON.stringify(reply.body));
    });
  });
  // No idle limit on the connections (Node's default is 5 s, plus 1 s of margin). This server shares the event loop with
  // the CLI under test: when the facts of a big file hold the loop past the limit, on a loaded machine, the server drops
  // the idle connection just as the CLI's next `fetch` reuses it, and the `sync` comes out offline (ECONNRESET, exit 2).
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    asked,
    profiles(answer) {
      known = answer;
    },
    respond(status, body) {
      next = { status, body };
    },
    handle(fn) {
      handler = fn;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** A machine without keychain tools and without a browser: the file is the storage (nothing touches the real one). */
export const noTools = {
  run: async () => ({ code: -1, stdout: "" }),
  openBrowser: async () => false,
  sleep: async () => {},
};

/** Each test's user configuration folder, outside the project. */
export const configHome = (): string => mkdtempSync(join(tmpdir(), "remotra-config-"));

export function cli(
  root: string,
  args: string[],
  env: Record<string, string | undefined> = {},
  nodeVersion = "26.13.1",
  options: Partial<Pick<RunOptions, "system" | "write" | "interactive">> = {},
): Promise<RunResult> {
  return run(args, {
    cwd: root,
    env: {
      LANG: "pt_BR.UTF-8",
      XDG_CONFIG_HOME: join(root, "..", `${root.split(/[\\/]/).pop()}-config`),
      ...env,
    },
    nodeVersion,
    system: { ...noTools, ...options.system },
    ...(options.write ? { write: options.write } : {}),
    ...(options.interactive ? { interactive: true } : {}),
  });
}

/**
 * The whole login, as an agent does it: `remotra login`, and then the command it says to run. Takes what `cli` takes; when
 * the first command refuses, its answer is the result.
 */
export async function signIn(...[root, args, env, token, options]: Parameters<typeof cli>): Promise<RunResult> {
  const asked = await cli(root, args, env, token, options);
  const code = /remotra login --open (\S{4}-\S{4})/.exec(asked.stdout)?.[1];
  return code ? cli(root, [...args, "--open", code], env, token, options) : asked;
} // prettier-ignore

/** A folder that says it is this package, or another one. */
export const packageOf = (folder: string, name = "@remotra/cli"): void => {
  mkdirSync(join(folder, "dist"), { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name }));
};

/** A CLI installed on this machine, as the hooks' loader wants it: in a package with its name, by its real address (the
 * system's own answer: on Windows only it undoes a short name such as `RUNNER~1`). */
export function installedCli(code = ""): string {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "remotra-installed-")));
  packageOf(folder);
  const file = join(folder, "dist", "remotra.mjs");
  writeFileSync(file, code);
  return file;
}
