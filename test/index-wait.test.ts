// The index wait after `remotra sync`, against a fake server and a fake clock. Without `--no-wait`, the CLI shows
// progress and only finishes once the index is published (0), with the index that failed (1) or after 10 minutes with
// the index still computing (0); with `--no-wait`, it finishes at once, with the index-computing line; the lines are
// in the catalog in the three languages.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/cli.ts";
import { waitForIndex } from "../src/index-wait.ts";
import { MESSAGES } from "../src/messages.ts";
import { type FakeApp, TOKEN, cli, fakeApp, removeProject, tempProject } from "./helpers.ts";

let app: FakeApp;
const roots: string[] = [];

beforeAll(async () => {
  app = await fakeApp();
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
  app.received.length = 0;
  app.handle(null);
});

const computing = { generation: null, freshness: "potentially_stale", missing: [], reason: "index_computing" }; // prettier-ignore
const verified = (generation: number) => ({ generation, freshness: "verified", missing: [], reason: null }); // prettier-ignore
const accepted = (generation: number) => ({
  generation,
  part: { upload_id: "u", index: 0, published: true },
  accepted: 1,
  omitted: [],
  conflicts: [],
  cli_update: null,
  index: computing,
});
type Status = Record<string, unknown>;
const job = (state: string, extra: Status = {}): Status => ({
  generation_requested: 1,
  state,
  phase: null,
  progress: null,
  since: "2026-12-11T00:00:00.000Z",
  index: computing,
  ...extra,
});

/** A fake clock: `sleep` advances time; the requested intervals are kept. */
function clock() {
  let now = 0;
  const slept: number[] = [];
  return {
    slept,
    elapsed: () => now,
    system: {
      now: () => now,
      sleep: async (ms: number) => {
        slept.push(ms);
        now += ms;
      },
    },
  };
}

/** The fake server: the accepted upload with the index computing and, on each query, the next state in the list. */
function serve(states: readonly Status[], last: Status = states.at(-1) ?? job("queued")) {
  let polls = 0;
  app.handle((_body, _n, request) => {
    if (request.method === "POST" && request.url === "/v1/facts")
      return { status: 200, body: accepted(1) };
    if (request.method === "GET" && request.url.startsWith("/v1/facts/index?"))
      return { status: 200, body: states[polls++] ?? last };
    if (request.method === "POST" && request.url === "/v1/facts/index/requeue")
      return { status: 200, body: { requeued: true, status: last } };
    return { status: 404, body: { code: "not_found" } };
  });
}

async function synced(args: string[] = [], interactive = false) {
  const root = tempProject({ "dossier/a.md": "# A\n" });
  roots.push(root);
  await cli(root, ["init"]);
  const time = clock();
  const written: string[] = [];
  const result = await cli(
    root,
    ["sync", ...args],
    { REMOTRA_API_URL: app.url, REMOTRA_CLI_TOKEN: TOKEN },
    undefined,
    { system: time.system, write: (text) => written.push(text), interactive },
  );
  return { result, written, time };
}

const polls = () =>
  app.received.filter((r) => r.method === "GET" && r.url.startsWith("/v1/facts/index?"));

describe("a espera do índice no remotra sync", () => {
  it("sem --no-wait: mostra a fila e as fases, e termina com o índice publicado (saída 0)", async () => {
    serve([
      job("queued"),
      job("computing", { phase: "load", progress: { done: 0, total: 1 } }),
      job("computing", { phase: "build", progress: { done: 0, total: 1 } }),
      job("computing", { phase: "write", progress: { done: 1, total: 3 } }),
      job("published", { index: verified(1) }),
    ]);
    const { result, written, time } = await synced();
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).toBe("Fatos enviados: geração 1, 1 arquivos.\nÍndice pronto: geração 1.\n"); // prettier-ignore
    expect(written).toEqual([
      "Índice na fila para o cálculo…\n",
      "Índice em cálculo: lendo os fatos (0 de 1).\n",
      "Índice em cálculo: montando o índice (0 de 1).\n",
      "Índice em cálculo: gravando (1 de 3).\n",
    ]);
    // every 2 s, growing up to 5 s
    expect(time.slept).toEqual([2000, 3000, 4500, 5000]);
    const query = new URL(polls()[0]?.url ?? "", app.url).searchParams;
    expect(query.get("project_id")).toBe("a3000000-0000-4000-8000-0000000000a2");
    expect(query.get("checkout_ref")).toEqual(expect.any(String));
    expect(polls()[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("num terminal, o progresso se atualiza numa linha só, que some antes do resultado", async () => {
    serve([job("computing", { phase: "build", progress: { done: 0, total: 1 } }), job("published", { index: verified(1) })]); // prettier-ignore
    const { written } = await synced([], true);
    expect(written).toEqual([
      "\rÍndice em cálculo: montando o índice (0 de 1).\u001b[K",
      "\r\u001b[K",
    ]);
  });

  it("o índice que falhou: os fatos guardados, a linha do índice que falhou e a saída 1", async () => {
    serve([job("computing", { phase: "load", progress: { done: 0, total: 1 } }), job("failed", { index: { ...computing, reason: "index_failed" } })]); // prettier-ignore
    const { result } = await synced();
    expect(result.exitCode).toBe(EXIT.contract);
    expect(result.stdout).toContain(
      "Os fatos foram guardados, mas o índice não foi calculado. O agente continua com o índice anterior; rode remotra sync de novo para tentar outra vez.",
    );
  });

  it("depois de 10 minutos ainda em cálculo: a linha de como acompanhar e a saída 0", async () => {
    serve([], job("computing", { phase: "build", progress: { done: 0, total: 1 } }));
    const { result, time } = await synced();
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).toContain("O índice continua em cálculo depois de 10 minutos.");
    expect(time.elapsed()).toBeLessThanOrEqual(10 * 60_000);
    expect(time.elapsed()).toBeGreaterThan(9 * 60_000);
  });

  it("um pedido parado na fila há mais de 1 minuto pede para repor a mensagem, uma vez por minuto", async () => {
    serve([], job("queued"));
    await synced();
    const requeues = app.received.filter((r) => r.url === "/v1/facts/index/requeue");
    expect(requeues.length).toBeGreaterThanOrEqual(9);
    expect(requeues.length).toBeLessThanOrEqual(10);
    expect(requeues[0]?.body).toMatchObject({
      contract_version: "cli/1",
      purpose: "remotra sync",
      project_id: "a3000000-0000-4000-8000-0000000000a2",
      generation: 1,
    });
  });

  it("com --no-wait: termina logo depois de os fatos serem aceitos, com a linha do índice em cálculo", async () => {
    serve([job("published", { index: verified(1) })]);
    const { result, written } = await synced(["--no-wait"]);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(result.stdout).toBe(
      "Fatos enviados: geração 1, 1 arquivos.\nO índice está em cálculo. O agente recebe o índice anterior até ele ficar pronto; para acompanhar, peça ao agente o status do projeto.\n",
    );
    expect(polls()).toEqual([]);
    expect(written).toEqual([]);
  });

  it("com --json: nenhuma linha de progresso, e a saída final traz o index do estado", async () => {
    serve([job("computing", { phase: "load", progress: { done: 0, total: 1 } }), job("published", { index: verified(1) })]); // prettier-ignore
    const { result, written } = await synced(["--json"]);
    expect(written).toEqual([]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      result: "synced",
      exit_code: 0,
      index: verified(1),
      index_wait: "published",
      message: "Fatos enviados: geração 1, 1 arquivos.",
    });
  });

  it("um envio que não deixa o índice em cálculo (o app de antes) não espera", async () => {
    app.handle(() => ({ status: 200, body: { ...accepted(1), index: undefined } }));
    const { result } = await synced();
    expect(result.exitCode).toBe(EXIT.ok);
    expect(polls()).toEqual([]);
  });

  it("o observe recebe cada consulta como veio, com null na que o app não respondeu (a medida de staging)", async () => {
    let polled = 0;
    const replies = [
      { status: 503, body: { code: "service_unavailable" } },
      { status: 200, body: job("queued") },
      { status: 200, body: job("computing", { phase: "write", progress: { done: 2, total: 5 } }) },
      { status: 200, body: job("failed", { index: { ...computing, reason: "index_failed" } }) },
    ];
    app.handle(() => replies[polled++]!);
    const time = clock();
    const seen: unknown[] = [];
    const outcome = await waitForIndex({
      api: app.url, token: () => TOKEN, projectId: "p", checkoutRef: "c", generation: 1, progress: null,
      ...time.system, observe: (status) => seen.push(status),
    }); // prettier-ignore
    expect(outcome.kind).toBe("failed");
    expect(seen).toEqual([null, ...replies.slice(1).map((r) => r.body)]);
  });

  it("as linhas da espera estão no catálogo nos três idiomas", () => {
    for (const key of [
      "sync_index_queued",
      "sync_index_load",
      "sync_index_build",
      "sync_index_write",
      "sync_index_ready",
      "sync_index_failed",
      "sync_index_still_computing",
      "sync_index_computing",
    ] as const)
      // prettier-ignore
      expect(Object.keys(MESSAGES[key]).toSorted()).toEqual(["en", "es-419", "pt-BR"]);
  });

  it("a linha de uso traz o --no-wait do sync nos três idiomas", () => {
    for (const line of Object.values(MESSAGES.usage))
      expect(line).toContain("remotra sync [--no-wait]");
  });
});
