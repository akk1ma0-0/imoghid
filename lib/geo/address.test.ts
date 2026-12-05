// Поиск по адресу: нормализация, CQL (в т.ч. попытки инъекции), разбор ответов, сопоставление точек
// с участками, сборка номера для RBI, 2 запроса через подменённый транспорт. Сеть и БД не нужны.
// Фикстуры — ответы geodata.gov.md из разведки (scripts/geo-probe/out: a1, a2, a5).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { CAD_NUMBER_RE, isValidCadastralNumber } from "@/lib/cadastru-config";
import {
  ADDRESS_MAX_RESULTS,
  buildAddressCql,
  buildCandidates,
  lookupAddress,
  matchParcels,
  normalizeAddressQuery,
  parseAddressResponse,
  rbiParcelNumber,
  type AddrPoint,
  type NormalizedQuery,
} from "@/lib/geo/address";
import { cadKeys } from "@/lib/geo/cad-key";

const fx = (n: string) => fs.readFileSync(path.join(process.cwd(), "lib/geo/__fixtures__", n), "utf8");
const norm = (s: string) => {
  const r = normalizeAddressQuery(s);
  assert.ok(r.ok, `${s}: ${JSON.stringify(r)}`);
  return r.ok ? r : (null as never);
};

describe("normalizeAddressQuery", () => {
  it("регистр, диакритика, служебные слова: «mun. Chișinău, bd. Decebal 99»", () => {
    const r = norm("mun. Chișinău, bd. Decebal 99");
    assert.deepEqual(r.q, { words: ["CHISINAU", "DECEBAL"], house: "99" });
    assert.equal(r.key, "CHISINAU DECEBAL|99");
  });
  it("ș/ț и их cedilla-варианты ş/ţ дают один и тот же запрос", () => {
    const a = norm("Ștefan cel Mare 10");
    const b = norm("Ştefan cel Mare 10"); // ş — U+015F
    assert.deepEqual(a.q, b.q);
    assert.deepEqual(a.q.words, ["STEFAN", "CEL", "MARE"]);
    assert.equal(norm("ă â î ț ţ ș ş Brașov 1").q.words.includes("BRASOV"), true);
  });
  it("порядок слов и регистр не влияют на ключ кэша", () => {
    assert.equal(norm("Decebal bd. Chișinău 99").key, norm("CHISINAU, BD DECEBAL, 99").key);
  });
  it("номер дома: 64/1, «64 / 1», 99A, после «nr.»", () => {
    assert.equal(norm("Alexandru Hâjdeu 64/1").q.house, "64/1");
    assert.equal(norm("Alexandru Hâjdeu 64 / 1").q.house, "64/1");
    assert.equal(norm("Decebal 99A").q.house, "99A");
    assert.deepEqual(norm("str. Mihai Eminescu nr. 5").q, { words: ["MIHAI", "EMINESCU"], house: "5" });
  });
  it("без номера дома — house = null; номер в середине тоже находится", () => {
    assert.equal(norm("Decebal Chișinău").q.house, null);
    assert.deepEqual(norm("Ion Creangă 5 Chișinău").q, { words: ["ION", "CREANGA", "CHISINAU"], house: "5" });
  });
  it("не больше 4 слов; дубликаты схлопываются", () => {
    assert.equal(norm("aaa bbb ccc ddd eee fff 1").q.words.length, 4);
    assert.deepEqual(norm("decebal decebal 5").q.words, ["DECEBAL"]);
  });
  it("отказы: пусто, слишком длинно, кириллица, слишком расплывчато", () => {
    assert.deepEqual(normalizeAddressQuery("   "), { ok: false, reason: "empty" });
    assert.deepEqual(normalizeAddressQuery("a".repeat(81)), { ok: false, reason: "too_long" });
    assert.deepEqual(normalizeAddressQuery("Дечебал 99"), { ok: false, reason: "cyrillic" });
    assert.deepEqual(normalizeAddressQuery("str. 5"), { ok: false, reason: "too_vague" });
    assert.deepEqual(normalizeAddressQuery("bd. d 99"), { ok: false, reason: "too_vague" });
    assert.deepEqual(normalizeAddressQuery("x".repeat(40)), { ok: false, reason: "too_long" });
  });
});

// Грамматика допустимого CQL: ничего, кроме LIKE по словам [A-Z0-9] и хвоста с номером дома.
const CQL_OK =
  /^gfullname_up LIKE '%[A-Z0-9]{2,30}%'( AND gfullname_up LIKE '%[A-Z0-9]{2,30}%')*( AND (gfullname_up LIKE '% [0-9]{1,4}[A-Z]?(\/[0-9]{1,4}[A-Z]?)?'|\(gfullname_up LIKE '% [0-9]{1,4}' OR gfullname_up LIKE '% [0-9]{1,4}\/%'\)))?$/;

describe("buildAddressCql", () => {
  it("«bd. Decebal 99» → слова + дом 99 или 99/…", () => {
    assert.equal(
      buildAddressCql(norm("mun. Chișinău, bd. Decebal 99").q),
      "gfullname_up LIKE '%CHISINAU%' AND gfullname_up LIKE '%DECEBAL%' AND (gfullname_up LIKE '% 99' OR gfullname_up LIKE '% 99/%')",
    );
  });
  it("дом с «/» или буквой — точное совпадение хвоста", () => {
    assert.equal(buildAddressCql(norm("Decebal 99/2").q), "gfullname_up LIKE '%DECEBAL%' AND gfullname_up LIKE '% 99/2'");
    assert.equal(buildAddressCql(norm("Decebal 99A").q), "gfullname_up LIKE '%DECEBAL%' AND gfullname_up LIKE '% 99A'");
  });
  it("без номера дома — только слова", () => {
    assert.equal(buildAddressCql(norm("Decebal").q), "gfullname_up LIKE '%DECEBAL%'");
  });
  it("попытки инъекции: отклонены нормализацией или дают только допустимую грамматику", () => {
    const attacks = [
      "' OR 1=1 --",
      "DECEBAL') OR (1=1",
      "%",
      "_",
      "a'; DROP TABLE adresa_point;--",
      "DECEBAL%' OR gfullname_up LIKE '%",
      "decebal \\' OR \\'1",
      "DECEBAL\u0000 99",
      "decebal 99' OR '1'='1",
      "INTERSECTS(geom, POINT(1 1))",
      "decebal ) OR ( 1 = 1 99",
      "decebal 99/**/OR/**/1=1",
      "decebal\n99",
      "dec_ebal %",
    ];
    let accepted = 0;
    for (const a of attacks) {
      const r = normalizeAddressQuery(a);
      if (!r.ok) continue;
      accepted++;
      const cql = buildAddressCql(r.q);
      assert.match(cql, CQL_OK, `${JSON.stringify(a)} → ${cql}`);
      assert.equal(/--|;|\\|\/\*|\u0000/.test(cql), false, cql);
    }
    assert.ok(accepted > 0, "хотя бы часть запросов проходит нормализацию (проверена грамматика)");
  });
  it("прямой вызов с недопустимыми токенами → ошибка", () => {
    const bad: NormalizedQuery[] = [
      { words: ["A' OR 1=1"], house: null },
      { words: ["DECEBAL"], house: "1' OR '1" },
      { words: ["DEC%"], house: null },
      { words: ["decebal"], house: null },
      { words: ["X"], house: null },
      { words: [], house: "5" },
      { words: ["DECEBAL"], house: "99/2/3" },
    ];
    for (const q of bad) assert.throws(() => buildAddressCql(q), Error, JSON.stringify(q));
  });
});

describe("rbiParcelNumber (код слоя → XXXXXXX.XXXX)", () => {
  it("11 цифр → 7 + «.» + 4; проходит маску RBI и возвращается к ключу слоя", () => {
    for (const code of ["01001100140", "01004210105", "80431020050", "03003040007"]) {
      const n = rbiParcelNumber(code);
      assert.ok(n && CAD_NUMBER_RE.test(n) && isValidCadastralNumber(n), `${code} → ${n}`);
      assert.equal(cadKeys(n!)?.parcelKey, code);
    }
    assert.equal(rbiParcelNumber("01001100140"), "0100110.0140");
    assert.equal(rbiParcelNumber(" 01004210105 "), "0100421.0105");
  });
  it("не 11 цифр (строение, пусто, буквы) → null", () => {
    for (const bad of ["01001100140.01", "0100110014", "010011001400", "", null, undefined, "abc01100140"]) assert.equal(rbiParcelNumber(bad), null, String(bad));
  });
});

describe("parseAddressResponse", () => {
  it("реальный ответ (EPSG:4026): адрес с диакритикой и точка [E, N]", () => {
    const r = parseAddressResponse(fx("adresa-decebal99-4026.json"));
    assert.deepEqual(r, { total: 1, items: [{ address: "mun. Chișinău, bd. Decebal 99", point: [234934.8091, 206052.921] }] });
  });
  it("координаты в градусах (сервер проигнорировал srsName) отбрасываются", () => {
    const r = parseAddressResponse(fx("adresa-decebal99-list.json"));
    assert.equal(r?.total, 15);
    assert.deepEqual(r?.items, []);
  });
  it("дубликаты и записи без адреса/точки пропускаются; лишние поля не попадают в результат", () => {
    const f = (name: unknown, c: unknown) => ({ geometry: { type: "Point", coordinates: c }, properties: { gfullname: name, nrcasa: "1", owner: "не должно попасть" } });
    const json = JSON.stringify({
      numberMatched: 4,
      features: [f("mun. Test, str. A 1", [200000, 200000]), f("mun. Test, str. A 1", [200000, 200000]), f("", [200000, 200000]), f("mun. Test, str. B 2", [1, 2]), f("mun. Test, str. C 3", [200010, 200010])],
    });
    const r = parseAddressResponse(json)!;
    assert.deepEqual(r.items.map((x) => x.address), ["mun. Test, str. A 1", "mun. Test, str. C 3"]);
    assert.equal(JSON.stringify(r).includes("owner"), false);
  });
  it("не JSON и нет features → null", () => {
    assert.equal(parseAddressResponse("<html>"), null);
    assert.equal(parseAddressResponse("{}"), null);
  });
});

describe("matchParcels / buildCandidates", () => {
  const pt = parseAddressResponse(fx("adresa-decebal99-4026.json"))!.items;
  it("точка адреса попадает в участок 01001100140; дата актуальности из описания", () => {
    const m = matchParcels(fx("terenuri-decebal99.json"), pt)!;
    assert.deepEqual(m.byPoint, [["01001100140"]]);
    assert.equal(m.sourceDate, "01.01.2026");
    assert.deepEqual(buildCandidates(pt, m.byPoint), [{ address: "mun. Chișinău, bd. Decebal 99", cad: "0100110.0140" }]);
  });
  it("точка вне участка → кандидат без номера (cad = null)", () => {
    const far: AddrPoint[] = [{ address: "mun. Chișinău, bd. Decebal 99", point: [234000, 206000] }];
    const m = matchParcels(fx("terenuri-decebal99.json"), far)!;
    assert.deepEqual(m.byPoint, [[]]);
    assert.deepEqual(buildCandidates(far, m.byPoint), [{ address: "mun. Chișinău, bd. Decebal 99", cad: null }]);
  });
  it("в ответе нет полей владельцев: из участка читается только код, контур и дата", () => {
    const m = matchParcels(fx("terenuri-decebal99.json"), pt)!;
    assert.deepEqual(Object.keys(m).sort(), ["byPoint", "sourceDate"]);
  });
  it("два участка на одной точке → две строки; не больше 3 на адрес; дубликаты схлопываются", () => {
    const rows = buildCandidates(pt, [["01001100140", "01001100141", "01001100142"]]);
    assert.equal(rows.length, 3);
    assert.equal(buildCandidates([pt[0], pt[0]], [["01001100140"], ["01001100140"]]).length, 1);
  });
  it("не больше ADDRESS_MAX_RESULTS строк", () => {
    const pts: AddrPoint[] = Array.from({ length: 12 }, (_, i) => ({ address: `mun. T, str. A ${i}`, point: [200000 + i, 200000] }));
    assert.equal(buildCandidates(pts, pts.map(() => ["01001100140"])).length, ADDRESS_MAX_RESULTS);
  });
  it("битый JSON → null", () => {
    assert.equal(matchParcels("nope", pt), null);
  });
});

describe("lookupAddress (подменённый транспорт)", () => {
  const reserve = async () => ({ ok: true as const, waitMs: 0 });
  const mk = (replies: { status: number; body: string }[]) => {
    const urls: string[] = [];
    let i = 0;
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      const r = replies[Math.min(i++, replies.length - 1)];
      return new Response(r.body, { status: r.status });
    }) as unknown as typeof fetch;
    return { urls, deps: { fetchImpl, reserve, sleep: async () => {} } };
  };
  const q = norm("mun. Chișinău, bd. Decebal 99").q;

  it("2 запроса: адреса (srsName 4026, maxFeatures 10, фильтр) → участки по точкам; результат — адрес и номер", async () => {
    const { urls, deps } = mk([
      { status: 200, body: fx("adresa-decebal99-4026.json") },
      { status: 200, body: fx("terenuri-decebal99.json") },
    ]);
    const r = await lookupAddress(q, deps);
    assert.equal(r.status, "ok");
    assert.deepEqual(r.data, { items: [{ address: "mun. Chișinău, bd. Decebal 99", cad: "0100110.0140" }], total: 1 });
    assert.equal(r.sourceDate, "01.01.2026");
    assert.equal(urls.length, 2);
    const u1 = new URL(urls[0]);
    assert.equal(u1.searchParams.get("typeName"), "cadastru_data:adresa_point");
    assert.equal(u1.searchParams.get("srsName"), "EPSG:4026");
    assert.equal(u1.searchParams.get("maxFeatures"), "10");
    assert.equal(u1.searchParams.get("sortBy"), "gfullname_up"); // точный номер дома — первым при >10 совпадений
    assert.equal(u1.searchParams.get("CQL_FILTER"), buildAddressCql(q));
    const u2 = new URL(urls[1]);
    assert.equal(u2.searchParams.get("typeName"), "cadastru_data:terenuri");
    assert.equal(u2.searchParams.get("CQL_FILTER"), "INTERSECTS(geom, POINT(206052.92 234934.81))"); // CQL: порядок «N E»
  });
  it("адресов нет → no_data, второй запрос не делается", async () => {
    const { urls, deps } = mk([{ status: 200, body: JSON.stringify({ type: "FeatureCollection", features: [], numberMatched: 0 }) }]);
    const r = await lookupAddress(q, deps);
    assert.equal(r.status, "no_data");
    assert.equal(urls.length, 1);
  });
  it("сбой источника на любом шаге → unavailable", async () => {
    assert.equal((await lookupAddress(q, mk([{ status: 500, body: "" }]).deps)).status, "unavailable");
    assert.equal((await lookupAddress(q, mk([{ status: 200, body: "<html>" }]).deps)).status, "unavailable");
    assert.equal((await lookupAddress(q, mk([{ status: 200, body: fx("adresa-decebal99-4026.json") }, { status: 502, body: "" }]).deps)).status, "unavailable");
    assert.equal((await lookupAddress(q, mk([{ status: 200, body: fx("adresa-decebal99-4026.json") }, { status: 200, body: "oops" }]).deps)).status, "unavailable");
  });
  it("адрес есть, участка нет → ok с cad = null (UI: «Terenul nu a fost găsit…»)", async () => {
    const { deps } = mk([
      { status: 200, body: fx("adresa-decebal99-4026.json") },
      { status: 200, body: JSON.stringify({ type: "FeatureCollection", features: [] }) },
    ]);
    const r = await lookupAddress(q, deps);
    assert.equal(r.status, "ok");
    assert.deepEqual(r.data?.items, [{ address: "mun. Chișinău, bd. Decebal 99", cad: null }]);
    assert.equal(r.sourceDate ?? null, null);
  });
});
