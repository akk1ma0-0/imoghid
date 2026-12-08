// Оценка по зданию из номера (БД: geo_cache). Сеть подменена: cladiri и contestare отвечают по точке
// запроса. Нужен PostgreSQL → только при DB_TESTS=1.
//  • номер со зданием .05 → GetFeatureInfo в точке здания .05 (не участка), запись «участок|05»;
//  • другое здание того же участка → отдельная запись «участок|13», первая не затирается;
//  • здания нет в cladiri → прежний путь по точке участка, buildingFound=false.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import type { CadKeys, EN } from "@/lib/geo/cad-key";
import type { Parcel } from "@/lib/geo/parcel";

const enabled = process.env.DB_TESTS === "1";
const fx = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

describe("оценка по зданию из номера (БД)", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let ev: typeof import("@/lib/geo/evaluare");
  let cadKeys: typeof import("@/lib/geo/cad-key").cadKeys;

  // Тестовый участок (сектор 9900001 — заведомо не существует), номер уникален для прогона.
  const nr = String(1000 + (Date.now() % 9000));
  const sector = "9900001";
  const pk = `${sector}${nr}`;
  const sq = (e: number, n: number): EN[] => [[e, n], [e + 10, n], [e + 10, n + 10], [e, n + 10], [e, n]];
  const B05: EN = [100, 100]; // квадрат здания .05
  const B13: EN = [200, 100]; // квадрат здания .13; точка участка — внутри него (как на проде)
  const parcel: Parcel = { key: pk, ring: sq(90, 90), point: [205, 105], landuse: null, property: null, area: null };

  const calls: { kind: "cladiri" | "gfi"; at?: EN }[] = [];
  const inSq = (p: EN, o: EN) => p[0] >= o[0] && p[0] <= o[0] + 10 && p[1] >= o[1] && p[1] <= o[1] + 10;
  const b13Html = `<details><summary><strong>${pk}.13</strong></summary><ul><li>Destinația conform RBI: <strong>Construcție comercială</strong></li><li>Valoarea estimată, lei: <strong>32 330 162</strong></li></ul></details>`;
  const fetchImpl = (async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/wfs")) {
      calls.push({ kind: "cladiri" });
      const feat = (n: string, o: EN) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [sq(o[0], o[1])] }, properties: { codcadastral: `${pk}.${n}`, nr_constructiei: n, aria: "100 m2" } });
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [feat("05", B05), feat("13", B13)] }), { status: 200 });
    }
    const [e1, n1, e2, n2] = (u.searchParams.get("bbox") ?? "").split(",").map(Number);
    const at: EN = [(e1 + e2) / 2, (n1 + n2) / 2];
    calls.push({ kind: "gfi", at });
    const body = inSq(at, B05)
      ? fx("contestare-decebal99d-05.json").replaceAll("01001100477", pk)
      : JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", id: "S2.fid-t", properties: { html: b13Html } }] });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  const deps = { fetchImpl, reserve: async () => ({ ok: true as const, waitMs: 0 }), sleep: async () => {} };
  const ctx = (cad: string) => ({ keys: cadKeys(cad) as CadKeys, parcel, parcelDate: null });
  const cleanup = () => prisma.geoCache.deleteMany({ where: { block: { in: ["evaluare", "constructii"] }, key: { startsWith: pk } } });

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ev = await import("@/lib/geo/evaluare");
    ({ cadKeys } = await import("@/lib/geo/cad-key"));
    await cleanup();
  });
  after(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it("номер с квартирой .05.040 → запрос в точке здания .05, квартира найдена, запись «участок|05»", async () => {
    const c = ctx(`${sector}.${nr}.05.040`);
    const o = await ev.getEvaluare(c, deps);
    assert.equal(o.status, "ok");
    const gfi = calls.filter((x) => x.kind === "gfi");
    assert.equal(gfi.length, 1);
    assert.ok(inSq(gfi[0].at!, B05), `точка ${gfi[0].at} не в здании .05`);
    const d = ev.withTarget(o.data!, c.keys);
    assert.deepEqual(d.buildings.map((b) => b.cad), [`${pk}.05`]);
    assert.equal(d.target?.buildingFound, true);
    assert.equal(d.unit?.valoare, 1582659);
    assert.equal(await prisma.geoCache.count({ where: { block: "evaluare", key: `${pk}|05` } }), 1);
    // повтор — из кэша, без запросов
    const n = calls.length;
    assert.equal((await ev.getEvaluare(ctx(`${sector}.${nr}.05.041`), deps)).cache, "hit");
    assert.equal(calls.length, n);
  });

  it("другое здание того же участка → своя запись «участок|13», запись .05 не затёрта; cladiri — один раз", async () => {
    calls.length = 0;
    const o = await ev.getEvaluare(ctx(`${sector}.${nr}.13`), deps);
    assert.deepEqual(o.data!.evaluare.buildings.map((b) => b.cad), [`${pk}.13`]);
    assert.equal(calls.filter((x) => x.kind === "cladiri").length, 0, "cladiri уже в кэше");
    const rows = await prisma.geoCache.findMany({ where: { block: "evaluare", key: { startsWith: pk } }, select: { key: true }, orderBy: { key: "asc" } });
    assert.deepEqual(rows.map((r) => r.key), [`${pk}|05`, `${pk}|13`]);
    const again = await ev.getEvaluare(ctx(`${sector}.${nr}.05.040`), deps);
    assert.equal(again.cache, "hit");
    assert.deepEqual(again.data!.evaluare.buildings.map((b) => b.cad), [`${pk}.05`]);
  });

  it("здания нет в cladiri → прежний путь по точке участка; buildingFound=false", async () => {
    calls.length = 0;
    const c = ctx(`${sector}.${nr}.07.001`);
    const o = await ev.getEvaluare(c, deps);
    const gfi = calls.filter((x) => x.kind === "gfi");
    assert.equal(gfi.length, 1);
    assert.ok(inSq(gfi[0].at!, B13), "запрос в точке участка");
    const d = ev.withTarget(o.data!, c.keys);
    assert.deepEqual(d.buildings.map((b) => b.cad), [`${pk}.13`]);
    assert.equal(d.target?.buildingFound, false);
    assert.equal(d.unit, null);
    assert.equal(await prisma.geoCache.count({ where: { block: "evaluare", key: `${pk}|07` } }), 1);
  });
});
