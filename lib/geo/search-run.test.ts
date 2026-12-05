// Поиск по адресу целиком (без сессии): нормализация → лимиты → кэш → ответ. Транспорт подменён на
// фикстуры разведки, БД реальная (кэш geo_cache, квота geo_user_quota) → только при DB_TESTS=1.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

const enabled = process.env.DB_TESTS === "1";
const fx = (n: string) => fs.readFileSync(path.join(process.cwd(), "lib/geo/__fixtures__", n), "utf8");

describe("runSearch", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let rs: typeof import("@/lib/geo/search-run");
  let quota: typeof import("@/lib/geo/quota");
  const run = Date.now();
  const userIds: string[] = [];
  const word = `zzq${run}`; // уникальное слово: ключ кэша этого запуска
  const now = new Date("2026-12-05T10:00:00Z");

  const reserve = async () => ({ ok: true as const, waitMs: 0 });
  let calls = 0;
  let replies: { status: number; body: string }[] = [];
  const deps = () => ({
    reserve,
    sleep: async () => {},
    fetchImpl: (async () => {
      const r = replies[Math.min(calls++, replies.length - 1)];
      return new Response(r.body, { status: r.status });
    }) as unknown as typeof fetch,
  });
  const okReplies = () => [
    { status: 200, body: fx("adresa-decebal99-4026.json") },
    { status: 200, body: fx("terenuri-decebal99.json") },
  ];

  async function user(tag: string) {
    const u = await prisma.user.create({ data: { email: `sr-${tag}-${run}@vbtest.local`, name: `S ${tag}`, passwordHash: "x" } });
    userIds.push(u.id);
    return u.id;
  }

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    rs = await import("@/lib/geo/search-run");
    quota = await import("@/lib/geo/quota");
  });
  after(async () => {
    await prisma.geoCache.deleteMany({ where: { block: "addr", key: { contains: word.toUpperCase() } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
  beforeEach(() => {
    calls = 0;
    quota.resetMinuteCounters();
  });
  afterEach(() => mock.restoreAll());

  it("неверный запрос → 400 с румынским текстом, лимит и источник не затронуты", async () => {
    const u = await user("bad");
    const r = await rs.runSearch(u, "Дечебал 99", { now, deps: deps() });
    assert.equal(r.http, 400);
    assert.equal((r.body as { error: string }).error, "Introduceți adresa cu litere latine, în limba română.");
    assert.equal((await rs.runSearch(u, "   ", { now, deps: deps() })).http, 400);
    assert.equal(calls, 0);
    assert.equal(await prisma.geoUserQuota.count({ where: { userId: u } }), 0);
  });

  it("первый поиск — 2 запроса к источнику; повтор (другой регистр и порядок слов) — из кэша; каждый запрос считается в квоту", async () => {
    const u = await user("cache");
    replies = okReplies();
    const r1 = await rs.runSearch(u, `Chișinău, bd. ${word} 99`, { now, deps: deps() });
    assert.equal(r1.http, 200);
    const b1 = r1.body as import("@/lib/geo/search-meta").SearchResponse;
    assert.equal(b1.status, "ok");
    assert.deepEqual(b1.items, [{ address: "mun. Chișinău, bd. Decebal 99", cad: "0100110.0140" }]);
    assert.equal(b1.total, 1);
    assert.equal(b1.sourceDate, "01.01.2026");
    assert.equal(calls, 2);

    const r2 = await rs.runSearch(u, `${word.toUpperCase()} 99 CHISINAU`, { now, deps: deps() });
    assert.deepEqual((r2.body as import("@/lib/geo/search-meta").SearchResponse).items, b1.items);
    assert.equal(calls, 2, "второй поиск обслужен из кэша");
    const row = await prisma.geoUserQuota.findUniqueOrThrow({ where: { userId_day_kind: { userId: u, day: "2026-12-05", kind: "search" } } });
    assert.equal(row.count, 2);
  });

  it("кэш не содержит пользователя: ключ — только нормализованные слова и дом", async () => {
    const u = await user("keyonly");
    replies = okReplies();
    await rs.runSearch(u, `Decebal ${word}x 5`, { now, deps: deps() });
    const rows = await prisma.geoCache.findMany({ where: { block: "addr", key: { contains: `${word}X`.toUpperCase() } } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key.includes(u), false);
    assert.equal(rows[0].key, `DECEBAL ${word.toUpperCase()}X|5`.split("|").map((p, i) => (i === 0 ? p.split(" ").sort().join(" ") : p)).join("|"));
    assert.equal(JSON.stringify(rows[0].payload).includes("owner"), false);
  });

  it("адресов нет → no_data (кэш не дольше суток), повтор без запросов", async () => {
    const u = await user("nodata");
    replies = [{ status: 200, body: JSON.stringify({ type: "FeatureCollection", features: [], numberMatched: 0 }) }];
    const q = `${word}nd 7`;
    const r1 = await rs.runSearch(u, q, { now, deps: deps() });
    assert.equal((r1.body as import("@/lib/geo/search-meta").SearchResponse).status, "no_data");
    assert.deepEqual((r1.body as import("@/lib/geo/search-meta").SearchResponse).items, []);
    assert.equal(calls, 1);
    await rs.runSearch(u, q, { now, deps: deps() });
    assert.equal(calls, 1);
    const row = await prisma.geoCache.findFirstOrThrow({ where: { block: "addr", key: { contains: `${word}ND`.toUpperCase() } } });
    assert.ok(row.expiresAt.getTime() - row.fetchedAt.getTime() <= 24 * 3600 * 1000 + 1000);
  });

  it("источник недоступен → status unavailable (200) и ничего не кэшируется; следующий поиск пробует снова", async () => {
    const u = await user("unavail");
    replies = [{ status: 500, body: "" }];
    const q = `${word}un 3`;
    const r1 = await rs.runSearch(u, q, { now, deps: deps() });
    assert.equal(r1.http, 200);
    assert.equal((r1.body as import("@/lib/geo/search-meta").SearchResponse).status, "unavailable");
    await rs.runSearch(u, q, { now, deps: deps() });
    assert.equal(calls, 2);
    assert.equal(await prisma.geoCache.count({ where: { block: "addr", key: { contains: `${word}UN`.toUpperCase() } } }), 0);
  });

  it("минутный лимит: 10 поисков проходят, 11-й → 429 (minute); суточный: после 100 → 429 (day)", async () => {
    const u = await user("limits");
    replies = okReplies();
    const q = `${word}lm 9`;
    for (let i = 0; i < 10; i++) assert.equal((await rs.runSearch(u, q, { now, deps: deps() })).http, 200, `запрос ${i + 1}`);
    const min = await rs.runSearch(u, q, { now, deps: deps() });
    assert.equal(min.http, 429);
    assert.equal((min.body as { error: string }).error, "Prea multe căutări. Încercați peste un minut.");

    const u2 = await user("limits-day");
    await prisma.geoUserQuota.create({ data: { userId: u2, day: "2026-12-05", kind: "search", count: 100 } });
    const day = await rs.runSearch(u2, q, { now, deps: deps() });
    assert.equal(day.http, 429);
    assert.equal((day.body as { error: string }).error, "Ați atins limita zilnică de căutări. Reveniți mâine.");
  });

  it("логи без текста запроса, слов и id пользователя", async () => {
    const u = await user("logs");
    replies = okReplies();
    const lines: string[] = [];
    for (const m of ["info", "warn", "error", "log"] as const) mock.method(console, m, (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    await rs.runSearch(u, `Chișinău bd ${word}lg 99`, { now, deps: deps() });
    const all = lines.join("\n");
    assert.match(all, /"evt":"geo_search"/);
    assert.equal(all.includes(u), false);
    assert.equal(all.toLowerCase().includes(word.toLowerCase()), false);
    assert.equal(/chisinau|decebal/i.test(all), false);
  });
});
