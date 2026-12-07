// Замеры гео-запросов по фазам: сбор в своём контексте (параллельные блоки не смешиваются), внешние
// запросы с хостом/кодом/размером, пауза лимитера, сводка и Server-Timing — только числа и имена
// хостов, без номера участка и данных пользователя. Чистые тесты; кэш и лимитер — при DB_TESTS=1.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { geoFetch } from "@/lib/geo/http";
import { geoLogLine } from "@/lib/geo/run";
import { newTiming, serverTiming, summarize, withTiming, addPhase } from "@/lib/geo/timing";

const reserve = (waitMs = 0) => async () => ({ ok: true as const, waitMs });
const fetchOk = (body: string, status = 200, delay = 0) =>
  (async () => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return new Response(body, { status });
  }) as unknown as typeof fetch;

describe("timing: сбор фаз", () => {
  it("внешний запрос: хост, HTTP-код, размер; пауза лимитера — реальное время сна", async () => {
    const t = newTiming();
    await withTiming(t, () =>
      geoFetch("https://geodata.gov.md/geoserver/ows?x=1", { reserve: reserve(25), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), fetchImpl: fetchOk("x".repeat(2048)) }),
    );
    assert.equal(t.ext.length, 1);
    assert.equal(t.ext[0].host, "geodata.gov.md");
    assert.equal(t.ext[0].status, 200);
    assert.equal(Math.round(t.ext[0].kb), 2);
    assert.ok(t.slotWait >= 20, `slotWait=${t.slotWait}`);
  });

  it("ошибка HTTP и сбой сети тоже учитываются (код 500 / 0)", async () => {
    const t = newTiming();
    await withTiming(t, async () => {
      await geoFetch("https://gislocal.md/geoserver/apl/wfs?x=1", { reserve: reserve(), fetchImpl: fetchOk("", 500) });
      const boom = (async () => {
        throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
      }) as unknown as typeof fetch;
      await geoFetch("https://gislocal.md/geoserver/apl/wfs?x=2", { reserve: reserve(), fetchImpl: boom, block: async () => {} });
    });
    assert.deepEqual(t.ext.map((e) => [e.host, e.status]), [["gislocal.md", 500], ["gislocal.md", 0]]);
  });

  it("параллельные контексты не смешиваются (как блоки в потоке предзагрузки)", async () => {
    const a = newTiming();
    const b = newTiming();
    await Promise.all([
      withTiming(a, () => geoFetch("https://geodata.gov.md/a", { reserve: reserve(), fetchImpl: fetchOk("a", 200, 15) })),
      withTiming(b, async () => {
        await geoFetch("https://gislocal.md/b1", { reserve: reserve(), fetchImpl: fetchOk("b", 200, 5) });
        await geoFetch("https://gislocal.md/b2", { reserve: reserve(), fetchImpl: fetchOk("b", 200, 5) });
      }),
    ]);
    assert.deepEqual(a.ext.map((e) => e.host), ["geodata.gov.md"]);
    assert.deepEqual(b.ext.map((e) => e.host), ["gislocal.md", "gislocal.md"]);
  });

  it("без контекста ничего не падает и не пишется", async () => {
    const r = await geoFetch("https://geodata.gov.md/x", { reserve: reserve(), fetchImpl: fetchOk("ok") });
    assert.equal(r.ok, true);
    addPhase("cacheRead", 5); // вне контекста — no-op
  });
});

describe("timing: сводка, Server-Timing, строка лога", () => {
  const t = newTiming();
  t.cacheRead = 3.04;
  t.cacheWrite = 2;
  t.slotDb = 10;
  t.slotWait = 400;
  t.parcel = 650.26;
  t.ext.push({ host: "geodata.gov.md", ms: 500, status: 200, kb: 3.2 }, { host: "gislocal.md", ms: 1200, status: 200, kb: 40.04 });
  const s = summarize(t, 2200);

  it("суммы по хостам, остаток other, округление до 0,1 мс", () => {
    assert.equal(s.ext_geodata, 500);
    assert.equal(s.ext_gislocal, 1200);
    assert.equal(s.ext_n, 2);
    assert.equal(s.cache_read, 3);
    assert.equal(s.parcel, 650.3);
    assert.equal(s.other, Math.round((2200 - (3.04 + 2 + 10 + 400 + 1700)) * 10) / 10); // 85
    assert.deepEqual(s.ext, [{ h: "geodata", ms: 500, st: 200, kb: 3.2 }, { h: "gislocal", ms: 1200, st: 200, kb: 40 }]);
  });

  it("Server-Timing: только имена фаз и числа", () => {
    const h = serverTiming(s);
    assert.match(h, /^[a-z_]+;dur=\d+(\.\d)?(, [a-z_]+;dur=\d+(\.\d)?)*$/);
    assert.ok(h.startsWith("total;dur=2200, cache_read;dur=3, "));
    assert.ok(h.includes("ext_gislocal;dur=1200"));
  });

  it("лог: uat (4 цифры) вместо сектора/номера, только числа и имена хостов", () => {
    const keys = { uat: "0100", sector: "0100421", parcelKey: "01004210105", input: "0100421.0105" };
    const line = JSON.stringify(geoLogLine("zonare", keys, { status: "ok" }, { cache: "miss" }, s));
    const o = JSON.parse(line);
    assert.equal(o.evt, "geo");
    assert.equal(o.uat, "0100");
    assert.equal("sector" in o, false);
    for (const secret of ["0100421", "01004210105", "0100421.0105"]) assert.equal(line.includes(secret), false, secret);
    assert.equal(o.t.ext_gislocal, 1200);
  });
});

const enabled = process.env.DB_TESTS === "1";

describe("timing: кэш и лимитер (БД)", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let cache: typeof import("@/lib/geo/cache");
  let limiter: typeof import("@/lib/geo/limiter");
  const block = `test-timing-${Date.now()}`;
  let saved: { host: string; nextSlotAt: Date; blockedUntil: Date | null }[] = [];

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    cache = await import("@/lib/geo/cache");
    limiter = await import("@/lib/geo/limiter");
    saved = await prisma.geoHostState.findMany();
  });
  after(async () => {
    await prisma.geoCache.deleteMany({ where: { block } });
    await prisma.geoHostState.deleteMany({});
    for (const h of saved) await prisma.geoHostState.create({ data: h });
    await prisma.$disconnect();
  });

  it("промах кэша: чтение и запись учтены; попадание — только чтение", async () => {
    const t1 = newTiming();
    await withTiming(t1, () => cache.cached(block, "k", 1, async () => ({ status: "ok" as const, data: { v: 1 } })));
    assert.ok(t1.cacheRead > 0 && t1.cacheWrite > 0, JSON.stringify(t1));
    const t2 = newTiming();
    await withTiming(t2, () => cache.cached(block, "k", 1, async () => ({ status: "ok" as const, data: { v: 1 } })));
    assert.ok(t2.cacheRead > 0);
    assert.equal(t2.cacheWrite, 0);
  });

  it("лимитер: запросы к БД учтены в slot_db", async () => {
    const t = newTiming();
    await withTiming(t, () => limiter.reserveSlot("soluri.gov.md"));
    assert.ok(t.slotDb > 0);
  });
});
