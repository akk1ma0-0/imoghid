// Ядро гео-блоков: номер → ключи, оси EPSG:4026, точка внутри полигона, разбор участка, HTTP-ошибки,
// дисклеймер. Без сети: ответы серверов — записанные фикстуры (lib/geo/__fixtures__).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { belongsToParcel, cadKeys, cqlCodeLiteral, cqlPoint, cqlPolygon, requireFilter, wmsBbox, type EN } from "@/lib/geo/cad-key";
import { interiorPoint, outerRing, pointInRing, simplifyRing } from "@/lib/geo/polygon";
import { parseParcelResponse, wfsUrl, GEODATA_CADASTRU_WFS } from "@/lib/geo/parcel";
import { classifyError, geoFetch } from "@/lib/geo/http";
import { disclaimerLine } from "@/lib/geo/blocks-meta";
import { htmlToText } from "@/lib/geo/sanitize";

const fx = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

describe("номер → ключи слоёв", () => {
  it("участок без точек, сегмент участка — 4 цифры", () => {
    assert.equal(cadKeys("0100421.0105")?.parcelKey, "01004210105");
    assert.equal(cadKeys("0100109.159")?.parcelKey, "01001090159");
    assert.equal(cadKeys(" 0300304.0007 ")?.parcelKey, "03003040007");
  });
  it("строение и помещение; UAT и сектор", () => {
    const k = cadKeys("0100109.159.02.001")!;
    assert.equal(k.buildingKey, "01001090159.02");
    assert.equal(k.unitKey, "01001090159.02.001");
    assert.equal(k.sector, "0100109");
    assert.equal(k.uat, "0100");
  });
  it("квартира, участок без ведущего нуля: 0100110.477.05.040", () => {
    const k = cadKeys("0100110.477.05.040")!;
    assert.equal(k.parcelKey, "01001100477");
    assert.equal(k.buildingKey, "01001100477.05");
    assert.equal(k.unitKey, "01001100477.05.040");
  });
  it("без участка или мусор → null", () => {
    for (const s of ["0100421", "", "abc", "0100421.0105'; DROP", "01004210105"]) assert.equal(cadKeys(s), null, s);
  });
  it("принадлежность участку: точное совпадение или префикс «<ключ>.»; соседи — нет", () => {
    assert.ok(belongsToParcel("01004210105", "01004210105"));
    assert.ok(belongsToParcel("01004210105.01", "01004210105"));
    assert.ok(belongsToParcel("01004210105.01.003", "01004210105"));
    assert.ok(!belongsToParcel("01004210179", "01004210105"));
    assert.ok(!belongsToParcel("010042101051", "01004210105"));
    assert.ok(!belongsToParcel(null, "01004210105"));
  });
});

describe("оси EPSG:4026", () => {
  const ring = outerRing(JSON.parse(fx("terenuri-0100421.0105.json")).features[0].geometry)!;
  it("GeoJSON отдаёт [E, N]: у Кишинёва E≈234 тыс., N≈209 тыс.; у Бельц E<N", () => {
    assert.deepEqual(ring[0], [234321.552, 209559.1151]);
    const balti = outerRing(JSON.parse(fx("terenuri-0300304.0007.json")).features[0].geometry)!;
    assert.ok(balti[0][0] < 200000 && balti[0][1] > 280000);
  });
  it("CQL: POINT(N E) и POLYGON((N E, …)), кольцо замкнуто", () => {
    assert.equal(cqlPoint([234321.552, 209559.1151]), "POINT(209559.12 234321.55)");
    const poly = cqlPolygon(ring);
    assert.ok(poly.startsWith("POLYGON((209559.12 234321.55, "));
    assert.ok(poly.endsWith("209559.12 234321.55))"));
  });
  it("WMS 1.1.1 BBOX: minE,minN,maxE,maxN", () => {
    assert.equal(wmsBbox([234333.3, 209548.1], 2), "234331.3,209546.1,234335.3,209550.1");
  });
  it("без фильтра запрос не собирается; литерал — только цифры и точки", () => {
    assert.throws(() => requireFilter(""));
    assert.throws(() => requireFilter("   "));
    assert.throws(() => wfsUrl(GEODATA_CADASTRU_WFS, "cadastru_data:terenuri", ""));
    assert.throws(() => cqlCodeLiteral("0105' OR '1'='1"));
    assert.equal(cqlCodeLiteral("01004210105"), "'01004210105'");
    const u = new URL(wfsUrl(GEODATA_CADASTRU_WFS, "cadastru_data:terenuri", "codcadastral='01004210105'"));
    assert.equal(u.searchParams.get("CQL_FILTER"), "codcadastral='01004210105'");
    assert.equal(u.searchParams.get("version"), "1.1.0");
  });
});

describe("точка внутри участка", () => {
  it("выпуклый — центроид", () => {
    const sq: EN[] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    assert.deepEqual(interiorPoint(sq), [5, 5]);
  });
  it("U-образный — центроид снаружи, точка всё равно внутри", () => {
    const u: EN[] = [[0, 0], [30, 0], [30, 30], [20, 30], [20, 5], [10, 5], [10, 30], [0, 30], [0, 0]];
    const p = interiorPoint(u)!;
    assert.ok(pointInRing(p, u), JSON.stringify(p));
    assert.ok(!pointInRing([15, 15], u));
  });
  it("реальный участок 0100421.0105 — точка внутри", () => {
    const r = outerRing(JSON.parse(fx("terenuri-0100421.0105.json")).features[0].geometry)!;
    assert.ok(pointInRing(interiorPoint(r)!, r));
  });
  it("упрощение кольца — не больше max вершин, замкнуто", () => {
    const big: EN[] = Array.from({ length: 500 }, (_, i) => [Math.cos((i / 500) * 2 * Math.PI) * 100, Math.sin((i / 500) * 2 * Math.PI) * 100] as EN);
    big.push(big[0]);
    const s = simplifyRing(big, 120);
    assert.equal(s.length, 120);
    assert.deepEqual(s[0], s[s.length - 1]);
  });
});

describe("разбор участка (terenuri)", () => {
  it("0100421.0105: точка внутри, назначение, дата снимка", () => {
    const out = parseParcelResponse(fx("terenuri-0100421.0105.json"), "01004210105");
    assert.equal(out.status, "ok");
    assert.equal(out.sourceDate, "01.01.2026");
    assert.equal(out.data?.landuse, "Pentru construcţii");
    assert.equal(out.data?.area, "0.15 ha");
    assert.ok(pointInRing(out.data!.point, out.data!.ring));
  });
  it("нет объекта с этим номером → no_data; сломанный ответ → unavailable", () => {
    assert.equal(parseParcelResponse(fx("terenuri-0100421.0105.json"), "01004210179").status, "no_data");
    assert.equal(parseParcelResponse('{"type":"FeatureCollection","features":[]}', "01004210105").status, "no_data");
    assert.equal(parseParcelResponse("<html>error</html>", "01004210105").status, "unavailable");
    assert.equal(parseParcelResponse('{"features":[{"properties":{"codcadastral":"01004210105"},"geometry":null}]}', "01004210105").status, "unavailable");
  });
});

describe("HTTP к порталам", () => {
  const okSlot = async () => ({ ok: true as const, waitMs: 0 });
  it("классификация ошибок", () => {
    assert.equal(classifyError(Object.assign(new Error("t"), { name: "TimeoutError" })), "timeout");
    assert.equal(classifyError({ cause: { code: "ECONNRESET" } }), "reset");
    assert.equal(classifyError({ cause: { code: "ECONNREFUSED" } }), "refused");
    assert.equal(classifyError(new Error("x")), "network");
  });
  it("сброс соединения → reset и блокировка хоста (бэкофф)", async () => {
    const blocked: string[] = [];
    const r = await geoFetch("https://gislocal.md/geoserver/apl/wfs?x=1", {
      reserve: okSlot,
      block: async (h) => void blocked.push(h),
      fetchImpl: async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      },
    });
    assert.deepEqual(r, { ok: false, kind: "reset" });
    assert.deepEqual(blocked, ["gislocal.md"]);
  });
  it("таймаут → timeout, хост не блокируется", async () => {
    const blocked: string[] = [];
    const r = await geoFetch("https://geodata.gov.md/x", {
      reserve: okSlot,
      block: async (h) => void blocked.push(h),
      fetchImpl: async () => {
        throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      },
    });
    assert.deepEqual(r, { ok: false, kind: "timeout" });
    assert.deepEqual(blocked, []);
  });
  it("хост в бэкоффе → запрос не уходит", async () => {
    let called = 0;
    const r = await geoFetch("https://gislocal.md/x", {
      reserve: async () => ({ ok: false, reason: "blocked" }),
      fetchImpl: async () => {
        called++;
        return new Response("x");
      },
    });
    assert.deepEqual(r, { ok: false, kind: "blocked" });
    assert.equal(called, 0);
  });
  it("чужой хост запрещён", async () => {
    await assert.rejects(() => geoFetch("https://example.com/x", { reserve: okSlot }));
  });
});

describe("тексты", () => {
  it("дисклеймер: с датой источника и без неё", () => {
    assert.equal(
      disclaimerLine("geodata.gov.md (AGCC)", "01.01.2026", "2026-12-04T10:00:00Z"),
      "Cu titlu informativ. Date deschise: geodata.gov.md (AGCC), actualizate la 01.01.2026. Pot diferi de situația reală.",
    );
    assert.equal(
      disclaimerLine("gislocal.md", null, "2026-12-04T10:00:00Z"),
      "Cu titlu informativ. Date deschise: gislocal.md. Data actualizării nu este indicată de sursă; consultat la 04.12.2026. Pot diferi de situația reală.",
    );
  });
  it("HTML Word → текст: без стилей и entities", () => {
    const t = htmlToText('<style>p.MsoNormal{x:1}</style><p class=MsoNormal>ZONA&nbsp;A &#351;i &icirc;n</p><br>linia 2');
    assert.equal(t, "ZONA A şi în\nlinia 2");
  });
});
