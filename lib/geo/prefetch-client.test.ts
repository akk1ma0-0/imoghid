// Клиент предзагрузки: разбор NDJSON по кускам, независимость блоков, подхват идущего запроса при
// открытии вкладки (без повтора), запасной одиночный запрос при обрыве потока (ровно один), отмена,
// уже готовые блоки не запрашиваются повторно, повтор «недоступного» не раньше чем через 10 с.
// fetch подменён (ReadableStream); сеть и БД не нужны.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GeoPrefetchStore, RETRY_AFTER_MS, splitNdjson, type BlockState } from "@/lib/geo/prefetch-client";
import type { GeoBlockId } from "@/lib/geo/blocks-meta";

const BLOCKS: GeoBlockId[] = ["evaluare", "zonare", "planuri"];
const enc = new TextEncoder();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const line = (block: string, status = "ok", extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ block, status, data: { block }, sourceDate: null, consultedAt: "2026-12-07T10:00:00.000Z", t: { total: 1 }, ...extra })}\n`;

// Поток из кусков с паузами; gate — промис, до которого поток «висит» (для проверки подхвата).
function streamResponse(chunks: { text: string; delay?: number }[], opts: { status?: number; gate?: Promise<void> } = {}) {
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      for (const ch of chunks) {
        if (ch.delay) await wait(ch.delay);
        c.enqueue(enc.encode(ch.text));
      }
      if (opts.gate) await opts.gate;
      c.close();
    },
  });
  return new Response(body, { status: opts.status ?? 200, headers: { "Content-Type": "application/x-ndjson" } });
}

type Call = { url: string; signal?: AbortSignal | null };
function fakeFetch(route: (url: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), signal: init?.signal });
    if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    return route(String(url));
  }) as unknown as typeof fetch;
  return { calls, impl };
}
const singleOk = (url: string) => {
  const block = /\/api\/geo\/([a-z]+)\?/.exec(url)?.[1] ?? "x";
  return new Response(JSON.stringify({ block, status: "ok", data: { single: true }, sourceDate: null, consultedAt: "x" }), { status: 200 });
};
const settle = () => wait(30);
const kinds = (s: GeoPrefetchStore) => Object.fromEntries(BLOCKS.map((b) => [b, s.get(b).kind]));

describe("splitNdjson", () => {
  it("целые строки и незавершённый хвост; пустые строки пропускаются", () => {
    assert.deepEqual(splitNdjson('{"a":1}\n\n{"b"'), { lines: ['{"a":1}'], rest: '{"b"' });
    assert.deepEqual(splitNdjson(""), { lines: [], rest: "" });
  });
});

describe("GeoPrefetchStore", () => {
  it("блоки приходят по готовности (строки разрезаны между кусками), один запрос на все", async () => {
    const z = line("zonare");
    const { calls, impl } = fakeFetch(() =>
      streamResponse([{ text: z.slice(0, 10) }, { text: z.slice(10), delay: 5 }, { text: line("planuri"), delay: 5 }, { text: line("evaluare"), delay: 5 }, { text: '{"done":true}\n' }]),
    );
    const s = new GeoPrefetchStore("0100421.0105", BLOCKS, { fetchImpl: impl, unavailableText: "Date indisponibile." });
    const seen: string[] = [];
    s.subscribe(() => {
      for (const b of BLOCKS) if (s.get(b).kind === "done" && !seen.includes(b)) seen.push(b);
    });
    s.start();
    assert.deepEqual(kinds(s), { evaluare: "loading", zonare: "loading", planuri: "loading" });
    await settle();
    assert.deepEqual(seen, ["zonare", "planuri", "evaluare"]);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /^\/api\/geo\/prefetch\?cad=0100421\.0105$/);
  });

  it("ошибка одного блока не трогает остальные", async () => {
    const { impl } = fakeFetch(() => streamResponse([{ text: line("evaluare", "unavailable") }, { text: line("zonare") }, { text: line("planuri", "no_data") }]));
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u" });
    s.start();
    await settle();
    const st = (b: GeoBlockId) => (s.get(b) as Extract<BlockState, { kind: "done" }>).res.status;
    assert.deepEqual([st("evaluare"), st("zonare"), st("planuri")], ["unavailable", "ok", "no_data"]);
  });

  it("открытие вкладки во время загрузки подхватывает поток — второго запроса нет", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { calls, impl } = fakeFetch(() => streamResponse([{ text: line("evaluare") }], { gate }));
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u" });
    s.start();
    s.ensure("zonare");
    s.ensure("zonare");
    await settle();
    assert.equal(s.get("zonare").kind, "loading");
    assert.equal(calls.length, 1);
    release();
    await settle();
  });

  it("обрыв потока: открытый блок — ровно один одиночный запрос; неоткрытые — в idle без запросов", async () => {
    const { calls, impl } = fakeFetch((url) => (url.includes("/prefetch") ? streamResponse([{ text: line("evaluare") }]) : singleOk(url)));
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u" });
    s.start();
    s.ensure("zonare");
    s.ensure("zonare");
    await settle();
    assert.equal(calls.filter((c) => c.url.startsWith("/api/geo/zonare")).length, 1);
    assert.equal(s.get("zonare").kind, "done");
    assert.equal(s.get("planuri").kind, "idle");
    assert.equal(calls.filter((c) => c.url.startsWith("/api/geo/planuri")).length, 0);
    s.ensure("planuri"); // открыли позже — одиночный запрос
    await settle();
    assert.equal(calls.filter((c) => c.url.startsWith("/api/geo/planuri")).length, 1);
  });

  it("поток отклонён (429): блоки в idle; при открытии — одиночный запрос с текстом ошибки сервера", async () => {
    const { calls, impl } = fakeFetch((url) =>
      url.includes("/prefetch")
        ? new Response(JSON.stringify({ error: "Prea multe cereri." }), { status: 429 })
        : new Response(JSON.stringify({ error: "Prea multe cereri." }), { status: 429 }),
    );
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u" });
    s.start();
    await settle();
    assert.deepEqual(kinds(s), { evaluare: "idle", zonare: "idle", planuri: "idle" });
    s.ensure("evaluare");
    await settle();
    assert.deepEqual(s.get("evaluare"), { kind: "error", text: "Prea multe cereri.", at: (s.get("evaluare") as { at: number }).at });
    assert.equal(calls.length, 2);
  });

  it("отмена: запрос получает abort, состояния больше не меняются", async () => {
    const { calls, impl } = fakeFetch(() => streamResponse([{ text: line("evaluare"), delay: 20 }, { text: line("zonare"), delay: 20 }]));
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u" });
    let notified = 0;
    s.subscribe(() => notified++);
    s.start();
    const before = notified;
    s.abort();
    await wait(60);
    assert.equal(calls[0].signal?.aborted, true);
    assert.equal(notified, before);
    s.ensure("zonare");
    assert.equal(calls.length, 1, "после отмены новых запросов нет");
  });

  it("готовые блоки не запрашиваются повторно; «недоступный» — повтор не раньше чем через 10 с", async () => {
    let t = 1_000_000;
    const { calls, impl } = fakeFetch((url) =>
      url.includes("/prefetch") ? streamResponse([{ text: line("evaluare") }, { text: line("zonare", "unavailable") }, { text: line("planuri") }]) : singleOk(url),
    );
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u", now: () => t });
    s.start();
    await settle();
    s.start(); // всё уже получено — нового потока нет
    s.ensure("evaluare");
    s.ensure("zonare"); // «недоступен», но прошло < 10 с
    await settle();
    assert.equal(calls.length, 1);
    t += RETRY_AFTER_MS;
    s.ensure("zonare");
    await settle();
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /^\/api\/geo\/zonare\?cad=c$/);
    assert.equal((s.get("zonare") as Extract<BlockState, { kind: "done" }>).res.status, "ok");
  });

  it("без fetchImpl вызывает глобальный fetch без чужого this (в браузере иначе Illegal invocation)", async () => {
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      calls++;
      return Promise.resolve(streamResponse([{ text: line("evaluare") }]));
    } as typeof fetch;
    try {
      const s = new GeoPrefetchStore("c", BLOCKS, { unavailableText: "u" });
      s.start();
      await settle();
      assert.equal(calls, 1);
      assert.equal(s.get("evaluare").kind, "done");
    } finally {
      globalThis.fetch = real;
    }
  });

  it("строки чужих (не запрошенных) блоков и служебная «done» игнорируются", async () => {
    const { impl } = fakeFetch(() => streamResponse([{ text: line("sol") }, { text: '{"done":true,"blocks":3}\n' }, { text: "not json\n" }, { text: line("zonare") }]));
    const s = new GeoPrefetchStore("c", BLOCKS, { fetchImpl: impl, unavailableText: "u" });
    s.start();
    await settle();
    assert.equal(s.get("sol" as GeoBlockId).kind, "idle");
    assert.equal(s.get("zonare").kind, "done");
  });
});
