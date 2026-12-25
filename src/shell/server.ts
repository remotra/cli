// The local server of `remotra shell`: it gives the documents of one working copy to Remotra's panel, in the browser of
// this same computer, and to nobody else. It listens only on 127.0.0.1, on a port the system chooses. Each request must
// name this server in `Host` (against DNS rebinding), come from the panel's origin or from no page at all, and carry the
// pass of this run; only `GET` is answered, and only for the closed list of `folder.ts`. It writes nothing, keeps no
// cookie, and logs nothing. Out of its reach: a hostile process of the same user, which reads the same files.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { Socket } from "node:net";
import { FolderError, type FolderFault, folderId, listFolder, lookAt, readFile } from "./folder.ts";

/** Who a local server is: what every client compares with its own before it reads. */
export interface ShellIdentity {
  readonly kind: "shell";
  readonly project_id: string;
  readonly checkout_ref: string;
  /** The real path of the folder, resolved when the server started. */
  readonly root: string;
}

export interface ShellServerOptions {
  readonly identity: ShellIdentity;
  /** The only origin a page may come from: Remotra's app of the project's environment. */
  readonly appOrigin: string;
  readonly secret: string;
}

export interface ShellServer {
  readonly port: number;
  /** The clock of the last request that carried the pass. */
  readonly lastUsed: () => number;
  close(): Promise<void>;
}

export const LOOPBACK_ADDRESS = "127.0.0.1";
export const PASS_HEADER = "x-remotra-launch";
const SIZE_HEADER = "x-remotra-size";
const MODIFIED_HEADER = "x-remotra-modified";
const ADDRESS_MAX = 8 * 1024;
/** The connections at once. When they are all taken, the oldest one that is not being answered gives its place. */
const PLACES = 256;
/** How long an answer waits for a client that stopped reading it; the panel gives up sooner. */
const READING_MS = 30_000;
/** How long a connection may be open before its request: a browser may open one and then ask the person whether the page may
 * reach this computer, and the answer takes as long as the person does. */
const PATIENCE_MS = 10 * 60_000;

interface Reply {
  readonly status: number;
  readonly body?: Buffer | string;
  readonly headers?: Readonly<Record<string, string>>;
}
const json = (value: unknown): Reply => ({
  status: 200,
  body: JSON.stringify(value),
  headers: { "content-type": "application/json; charset=utf-8" },
});
const refusal = (status: number, code: string, headers = {}): Reply => ({
  ...json({ code }),
  status,
  headers: { "content-type": "application/json; charset=utf-8", ...headers },
});

/** On every answer: nothing kept, nothing guessed, nothing of it usable as a page, an image or a script elsewhere. */
const ALWAYS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  vary: "Origin",
  "x-content-type-options": "nosniff",
} as const;

const FAULTS: Readonly<Record<FolderFault, number>> = {
  missing: 404,
  unreadable: 403,
  changing: 409,
  too_large: 413,
};

/**
 * The secret itself never goes over the port: two values are made of it, each with its own label, and none of them gives
 * the other. The run may end at any moment, and another program may take its port and get the next request.
 */
const madeOf = (secret: string, label: "pass" | "proof"): Buffer =>
  createHmac("sha256", secret).update(`remotra-shell ${label}`).digest();
/** What a client sends with each request, and all that another program at the port can ever get. */
export const passOf = (secret: string): string => madeOf(secret, "pass").toString("base64url");
/** What only who knows the secret can answer to a fresh value; the pass is of no use for it. */
export const proofOf = (secret: string, challenge: string): Buffer =>
  createHmac("sha256", madeOf(secret, "proof")).update(challenge).digest();
const CHALLENGE = /^\/identity\?challenge=([A-Za-z0-9_-]{43})$/;

const digest = (text: string) => createHash("sha256").update(text).digest();

/** The values of a header as they came: a repeated one is never joined nor dropped silently. */
const sent = (request: IncomingMessage, name: string): string[] =>
  request.rawHeaders.flatMap((value, index) =>
    index % 2 === 0 && value.toLowerCase() === name ? [request.rawHeaders[index + 1]!] : [],
  );

/** The one parameter an address takes, or `null`: another name, a second one or none is refused. */
function onlyPath(query: string): string | null {
  const params = [...new URLSearchParams(query)];
  return params.length === 1 && params[0]![0] === "path" ? params[0]![1] : null;
}

/** What a browser asks before a request with the pass: yes only to the panel, for `GET` and that one header. */
function preflight(request: IncomingMessage, origin: string | undefined): Reply {
  const method = sent(request, "access-control-request-method");
  const headers = sent(request, "access-control-request-headers");
  const allowed =
    origin !== undefined &&
    method.length === 1 &&
    method[0] === "GET" &&
    headers.length === 1 &&
    headers[0]!.trim().toLowerCase() === PASS_HEADER;
  if (!allowed) return refusal(403, "forbidden");
  return {
    status: 204,
    headers: {
      "access-control-allow-headers": PASS_HEADER,
      "access-control-allow-methods": "GET",
      "access-control-max-age": "600",
    },
  };
}

const failure = (error: unknown): Reply =>
  error instanceof FolderError ? refusal(FAULTS[error.fault], error.fault) : refusal(500, "failed");

/** The three addresses that read, once the request may: the listing, a file, and its size and date alone. */
async function read(root: string, address: string): Promise<Reply> {
  if (address === "/tree") {
    const { files, partial } = await listFolder(root);
    return json({ files, partial });
  }
  const cut = address.indexOf("?");
  const route = cut < 0 ? address : address.slice(0, cut);
  if (route !== "/file" && route !== "/changes") return refusal(404, "missing");
  const path = cut < 0 ? null : onlyPath(address.slice(cut + 1));
  if (path === null) return refusal(400, "invalid");
  if (route === "/changes") return json(await lookAt(root, path));
  const file = await readFile(root, path);
  return {
    status: 200,
    body: file.bytes,
    headers: {
      "access-control-expose-headers": `${SIZE_HEADER}, ${MODIFIED_HEADER}`,
      "content-type": "application/octet-stream",
      [SIZE_HEADER]: String(file.size),
      [MODIFIED_HEADER]: String(file.modified),
    },
  };
}

export async function startShellServer(options: ShellServerOptions): Promise<ShellServer> {
  const { identity, appOrigin, secret } = options;
  const { root } = identity;
  const expected = digest(passOf(secret));
  const place = await folderId(root);
  let hosts: ReadonlySet<string> = new Set();
  let used = Date.now();

  const hasPass = (request: IncomingMessage): boolean => {
    const values = sent(request, PASS_HEADER);
    return values.length === 1 && timingSafeEqual(digest(values[0]!), expected);
  };

  /** What is refused before looking at what was asked. */
  function refused(request: IncomingMessage, origins: readonly string[]): Reply | null {
    const host = sent(request, "host");
    if (host.length !== 1 || !hosts.has(host[0]!)) return refusal(421, "wrong_host");
    if (origins.length > 1 || (origins.length === 1 && origins[0] !== appOrigin))
      return refusal(403, "forbidden");
    if (request.method !== "GET" && request.method !== "OPTIONS")
      return refusal(405, "method_not_allowed", { allow: "GET" });
    if (
      request.headers["transfer-encoding"] ||
      Number(request.headers["content-length"] ?? 0) !== 0
    )
      return refusal(400, "invalid");
    return null;
  }

  async function answer(request: IncomingMessage): Promise<Reply> {
    const origins = sent(request, "origin");
    const no = refused(request, origins);
    // the rest of a request that should not have come is not waited for
    if (no) return { ...no, headers: { ...no.headers, connection: "close" } };
    if (request.method === "OPTIONS") return preflight(request, origins[0]);
    const address = request.url ?? "";
    const known = hasPass(request);
    // the panel and the CLI ask for the proof before they send the pass; it says nothing else of the project
    const challenge = CHALLENGE.exec(address)?.[1];
    if (challenge !== undefined && (known || origins.length === 1))
      return json({ kind: "shell", proof: proofOf(secret, challenge).toString("base64url") });
    if (!known) return refusal(401, "unauthorized");
    used = Date.now();
    if (address.length > ADDRESS_MAX) return refusal(400, "invalid");
    if (address === "/identity") return json(identity);
    // the folder of this run, and not another one moved into its place
    if (place === null || (await folderId(root)) !== place) return refusal(410, "gone");
    return read(root, address);
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const reply = await answer(request).catch(failure);
    // only the panel's own origin is ever named, and only when it was the one that asked
    const origin = sent(request, "origin");
    const readable = origin.length === 1 && origin[0] === appOrigin;
    response.writeHead(reply.status, {
      ...ALWAYS,
      ...reply.headers,
      ...(readable ? { "access-control-allow-origin": appOrigin } : {}),
      "content-length": String(Buffer.byteLength(reply.body ?? "")),
    });
    response.end(reply.body);
  };

  // every connection that is not being answered, the oldest first, and how many there are in all
  const waiting = new Set<Socket>();
  let open = 0;
  const server: Server = createServer(
    {
      requireHostHeader: false,
      insecureHTTPParser: false,
      maxHeaderSize: 16 * 1024,
      connectionsCheckingInterval: 1_000,
    },
    (request, response) => {
      const { socket } = request;
      waiting.delete(socket);
      response.setTimeout(READING_MS, () => socket.destroy());
      response.on("close", () => {
        if (!socket.destroyed) waiting.add(socket);
      });
      void handle(request, response);
    },
  );
  server.headersTimeout = PATIENCE_MS;
  server.requestTimeout = PATIENCE_MS;
  server.keepAliveTimeout = 5_000;
  // connections that ask nothing never keep the panel, or this CLI, out: a full server that answers nobody would be
  // taken for one that ended
  server.on("connection", (socket) => {
    open += 1;
    waiting.add(socket);
    socket.on("close", () => {
      open -= 1;
      waiting.delete(socket);
    });
    if (open <= PLACES) return;
    // the new one itself, when every other is being answered
    const [oldest] = waiting;
    oldest?.destroy();
  });
  server.on("clientError", (_, socket) => socket.destroy());
  server.on("checkContinue", (_, response) => response.writeHead(417, ALWAYS).end());

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: LOOPBACK_ADDRESS, port: 0, exclusive: true }, resolve);
  });
  const { port } = server.address() as { port: number };
  hosts = new Set([`${LOOPBACK_ADDRESS}:${port}`, `localhost:${port}`]);
  return {
    port,
    lastUsed: () => used,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
