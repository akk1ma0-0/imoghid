// Ядро гео-блоков на БД: общий ограничитель частоты, кэш, доступ по проверке RBI, участок не найден.
// Нужен PostgreSQL → только при DB_TESTS=1.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { CadKeys } from "@/lib/geo/cad-key";

const enabled = process.env.DB_TESTS === "1";

describe("гео-ядро (БД)", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let limiter: typeof import("@/lib/geo/limiter");
  let cache: typeof import("@/lib/geo/cache");
  let access: typeof import("@/lib/geo/access");
  let run: typeof import("@/lib/geo/run");
  const run_ = Date.now();
  const userId = `geo-test-${run_}`;
  const otherId = `geo-other-${run_}`;
  const block = `test-${run_}`;
  let savedHosts: { host: string; nextSlotAt: Date; blockedUntil: Date | null }[] = [];

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    limiter = await import("@/lib/geo/limiter");
    cache = await import("@/lib/geo/cache");
    access = await import("@/lib/geo/access");
    run = await import("@/lib/geo/run");
    savedHosts = await prisma.geoHostState.findMany();
    await prisma.geoHostState.deleteMany({ where: { host: "soluri.gov.md" } });
  });

  after(async () => {
    await prisma.geoCache.deleteMany({ where: { block: { startsWith: "test-" } } });
    await prisma.cadastruCheck.deleteMany({ where: { userId: { in: [userId, otherId] } } });
    await prisma.geoHostState.deleteMany({});
    for (const h of savedHosts) await prisma.geoHostState.create({ data: h });
    await prisma.$disconnect();
  });

  it("ограничитель: первый слот сразу, второй — через интервал хоста; параллельные получают разные слоты", async () => {
    const a = await limiter.reserveSlot("soluri.gov.md");
    assert.ok(a.ok && a.waitMs < 200, JSON.stringify(a));
    const b = await limiter.reserveSlot("soluri.gov.md");
    assert.ok(b.ok && b.waitMs >= 700 && b.waitMs <= 1100, JSON.stringify(b));
    const [c, d] = await Promise.all([limiter.reserveSlot("soluri.gov.md"), limiter.reserveSlot("soluri.gov.md")]);
    assert.ok(c.ok && d.ok);
    if (c.ok && d.ok) assert.ok(Math.abs(c.waitMs - d.waitMs) >= 800, `${c.waitMs} vs ${d.waitMs}`);
  });

  it("ожидание дольше бюджета → busy; после сброса соединения хост заблокирован", async () => {
    const r = await limiter.reserveSlot("soluri.gov.md", 100);
    assert.deepEqual(r, { ok: false, reason: "busy" });
    await limiter.blockHost("soluri.gov.md", 60_000);
    assert.deepEqual(await limiter.reserveSlot("soluri.gov.md"), { ok: false, reason: "blocked" });
  });

  it("кэш: промах вызывает источник, хит — нет; unavailable не кэшируется", async () => {
    let calls = 0;
    const f = async () => {
      calls++;
      return { status: "ok" as const, data: { v: 1 }, sourceDate: "28.11.2026" };
    };
    const m = await cache.cached(block, "k1", 7, f);
    assert.equal(m.cache, "miss");
    const h = await cache.cached(block, "k1", 7, f);
    assert.equal(h.cache, "hit");
    assert.deepEqual(h.data, { v: 1 });
    assert.equal(h.sourceDate, "28.11.2026");
    assert.equal(calls, 1);

    let u = 0;
    const bad = async () => {
      u++;
      return { status: "unavailable" as const };
    };
    await cache.cached(block, "k2", 7, bad);
    await cache.cached(block, "k2", 7, bad);
    assert.equal(u, 2);
    assert.equal(await prisma.geoCache.count({ where: { block, key: "k2" } }), 0);
  });

  it("кэш: no_data живёт не больше суток; исключение в источнике → unavailable", async () => {
    const now = new Date();
    await cache.cached(block, "k3", 30, async () => ({ status: "no_data" as const }), now);
    const row = await prisma.geoCache.findUniqueOrThrow({ where: { block_key: { block, key: "k3" } } });
    assert.ok(row.expiresAt.getTime() - now.getTime() <= 24 * 3600 * 1000 + 1000);
    const ex = await cache.cached(block, "k4", 7, async () => {
      throw new Error("boom");
    });
    assert.equal(ex.status, "unavailable");
  });

  it("очистка кэша: удаляются строки, истёкшие больше 7 дней назад", async () => {
    const now = new Date();
    await prisma.geoCache.create({ data: { block, key: "old", status: "ok", expiresAt: new Date(now.getTime() - 8 * 864e5) } });
    await prisma.geoCache.create({ data: { block, key: "recent", status: "ok", expiresAt: new Date(now.getTime() - 2 * 864e5) } });
    await cache.purgeGeoCache(now);
    assert.equal(await prisma.geoCache.count({ where: { block, key: "old" } }), 0);
    assert.equal(await prisma.geoCache.count({ where: { block, key: "recent" } }), 1);
  });

  it("доступ: успешная проверка этого участка (в т.ч. квартиры) за 30 дней", async () => {
    const now = new Date();
    const mk = (uid: string, cad: string, outcome: string, daysAgo: number) =>
      prisma.cadastruCheck.create({
        data: { requestId: `${uid}-${cad}-${outcome}-${daysAgo}-${Math.random()}`, userId: uid, cadastralNo: cad, outcome, ms: 1, createdAt: new Date(now.getTime() - daysAgo * 864e5) },
      });
    await mk(userId, "0100109.159.02.001", "OK", 3);
    await mk(userId, "0300304.0007", "OK", 31);
    await mk(userId, "0100421.0105", "NOT_FOUND", 1);
    await mk(otherId, "0100421.0179", "OK", 1);
    assert.equal(await access.hasRecentCheck(userId, "01001090159", now), true);
    assert.equal(await access.hasRecentCheck(userId, "03003040007", now), false); // старше 30 дней
    assert.equal(await access.hasRecentCheck(userId, "01004210105", now), false); // не OK
    assert.equal(await access.hasRecentCheck(userId, "01004210179", now), false); // чужая проверка
  });

  it("участка нет в слое → no_data (notFound), обработчик блока не вызывается", async () => {
    let called = 0;
    const saved = run.HANDLERS.zonare;
    run.HANDLERS.zonare = async () => {
      called++;
      return { status: "ok", cache: "miss", fetchedAt: new Date() };
    };
    const keys = { parcelKey: "01004210105" } as CadKeys;
    const { res } = await run.runGeoBlock("zonare", keys, async () => ({ status: "no_data", cache: "miss", fetchedAt: new Date() }));
    assert.equal(res.status, "no_data");
    assert.equal(res.notFound, true);
    assert.equal(called, 0);
    const { res: r2 } = await run.runGeoBlock("zonare", keys, async () => {
      throw new Error("db down");
    });
    assert.equal(r2.status, "unavailable");
    if (saved) run.HANDLERS.zonare = saved;
    else delete run.HANDLERS.zonare;
  });
});
