// Лимиты поиска по адресу и выбора по карте: минутный (память) — чистые тесты; суточный (БД,
// атомарный upsert), параллельные запросы, разные пользователи/виды, смена суток по Кишинёву и
// очистка — при DB_TESTS=1.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { QUOTA_LIMITS, chisinauDay, minuteOk, resetMinuteCounters } from "@/lib/geo/quota";

describe("минутный лимит (память)", () => {
  beforeEach(() => resetMinuteCounters());

  it("лимиты: поиск 10/мин и 100/сутки, карта 20/мин и 200/сутки", () => {
    assert.deepEqual(QUOTA_LIMITS.search, { perMinute: 10, perDay: 100 });
    assert.deepEqual(QUOTA_LIMITS.point, { perMinute: 20, perDay: 200 });
  });
  it("поиск: 10 запросов проходят, 11-й — отказ; через 60 с окно освобождается", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 10; i++) assert.equal(minuteOk("search", "u1", t0 + i * 1000), true, `запрос ${i + 1}`);
    assert.equal(minuteOk("search", "u1", t0 + 10_000), false);
    assert.equal(minuteOk("search", "u1", t0 + 59_000), false);
    assert.equal(minuteOk("search", "u1", t0 + 61_000), true); // первый запрос окна (t0) уже вышел
  });
  it("карта: 20 в минуту; поиск и карта считаются отдельно; пользователи — отдельно", () => {
    const t0 = 5_000_000;
    for (let i = 0; i < 20; i++) assert.equal(minuteOk("point", "u1", t0 + i), true);
    assert.equal(minuteOk("point", "u1", t0 + 21), false);
    assert.equal(minuteOk("search", "u1", t0 + 22), true);
    assert.equal(minuteOk("point", "u2", t0 + 23), true);
  });
  it("отказ не продлевает блокировку (в окно записываются только принятые запросы)", () => {
    const t0 = 9_000_000;
    for (let i = 0; i < 10; i++) minuteOk("search", "u3", t0);
    for (let i = 0; i < 50; i++) assert.equal(minuteOk("search", "u3", t0 + 30_000), false);
    assert.equal(minuteOk("search", "u3", t0 + 60_001), true);
  });
});

describe("chisinauDay", () => {
  it("сутки по Europe/Chisinau, а не по UTC (зимой UTC+2)", () => {
    assert.equal(chisinauDay(new Date("2026-12-05T21:30:00Z")), "2026-12-05"); // 23:30 в Кишинёве
    assert.equal(chisinauDay(new Date("2026-12-05T22:30:00Z")), "2026-12-06"); // 00:30 в Кишинёве
    assert.equal(chisinauDay(new Date("2026-07-05T21:30:00Z")), "2026-07-06"); // летом UTC+3
  });
});

const enabled = process.env.DB_TESTS === "1";

describe("суточный лимит (БД)", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let q: typeof import("@/lib/geo/quota");
  const run = Date.now();
  const userIds: string[] = [];

  async function user(tag: string) {
    const u = await prisma.user.create({ data: { email: `gq-${tag}-${run}@vbtest.local`, name: `Q ${tag}`, passwordHash: "x" } });
    userIds.push(u.id);
    return u.id;
  }

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    q = await import("@/lib/geo/quota");
  });
  after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }); // квоты уходят каскадом
    await prisma.$disconnect();
  });
  beforeEach(() => q.resetMinuteCounters());

  const day1 = new Date("2026-12-05T10:00:00Z");

  it("поиск: 100 запросов за сутки проходят, 101-й — отказ (scope day)", async () => {
    const u = await user("search");
    for (let i = 0; i < 100; i++) {
      q.resetMinuteCounters(); // минутное окно здесь не проверяем
      const r = await q.checkQuota("search", u, day1);
      assert.equal(r.ok, true, `запрос ${i + 1}`);
    }
    q.resetMinuteCounters();
    assert.deepEqual(await q.checkQuota("search", u, day1), { ok: false, scope: "day" });
    const row = await prisma.geoUserQuota.findUniqueOrThrow({ where: { userId_day_kind: { userId: u, day: "2026-12-05", kind: "search" } } });
    assert.equal(row.count, 101);
  });

  it("карта: свой счётчик и свой потолок (200), не зависит от поиска", async () => {
    const u = await user("point");
    await prisma.geoUserQuota.create({ data: { userId: u, day: "2026-12-05", kind: "search", count: 100 } });
    assert.equal((await q.checkQuota("point", u, day1)).ok, true);
    await prisma.geoUserQuota.update({ where: { userId_day_kind: { userId: u, day: "2026-12-05", kind: "point" } }, data: { count: 200 } });
    q.resetMinuteCounters();
    assert.deepEqual(await q.checkQuota("point", u, day1), { ok: false, scope: "day" });
  });

  it("параллельные запросы: счётчик атомарный — ровно 100 принятых из 120", async () => {
    const u = await user("race");
    const results = await Promise.all(Array.from({ length: 120 }, () => q.dailyOk("search", u, day1)));
    assert.equal(results.filter(Boolean).length, 100);
    assert.equal(results.filter((x) => !x).length, 20);
    assert.equal((await prisma.geoUserQuota.findUniqueOrThrow({ where: { userId_day_kind: { userId: u, day: "2026-12-05", kind: "search" } } })).count, 120);
  });

  it("новые сутки по Кишинёву — новый счётчик; другой пользователь не затронут", async () => {
    const a = await user("a");
    const b = await user("b");
    await prisma.geoUserQuota.create({ data: { userId: a, day: "2026-12-05", kind: "search", count: 100 } });
    q.resetMinuteCounters();
    assert.deepEqual(await q.checkQuota("search", a, day1), { ok: false, scope: "day" });
    assert.equal((await q.checkQuota("search", b, day1)).ok, true);
    assert.equal((await q.checkQuota("search", a, new Date("2026-12-05T22:30:00Z"))).ok, true); // 00:30 следующих суток
  });

  it("минутный отказ не трогает БД (счётчик суток не растёт)", async () => {
    const u = await user("min");
    for (let i = 0; i < 10; i++) assert.equal((await q.checkQuota("search", u, day1)).ok, true);
    assert.deepEqual(await q.checkQuota("search", u, day1), { ok: false, scope: "minute" });
    assert.equal((await prisma.geoUserQuota.findUniqueOrThrow({ where: { userId_day_kind: { userId: u, day: "2026-12-05", kind: "search" } } })).count, 10);
  });

  it("очистка: дни старше двух суток удаляются, вчера и сегодня остаются", async () => {
    const u = await user("purge");
    for (const [day, kind] of [["2026-12-01", "search"], ["2026-12-02", "point"], ["2026-12-03", "search"], ["2026-12-05", "search"]] as const) {
      await prisma.geoUserQuota.create({ data: { userId: u, day, kind, count: 1 } });
    }
    await q.purgeGeoQuota(new Date("2026-12-05T10:00:00Z")); // порог: день < 2026-12-03
    const left = (await prisma.geoUserQuota.findMany({ where: { userId: u }, orderBy: { day: "asc" } })).map((r) => r.day);
    assert.deepEqual(left, ["2026-12-03", "2026-12-05"]);
  });

  it("удаление пользователя удаляет его счётчики (Cascade)", async () => {
    const u = await user("cascade");
    await q.dailyOk("search", u, day1);
    await prisma.user.delete({ where: { id: u } });
    assert.equal(await prisma.geoUserQuota.count({ where: { userId: u } }), 0);
  });
});
