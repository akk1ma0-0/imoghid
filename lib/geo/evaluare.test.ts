// Evaluare fiscală / Apartamente: разбор записанных ответов contestare (без сети).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { cadKeys } from "@/lib/geo/cad-key";
import type { Constructie } from "@/lib/geo/constructii";
import {
  buildingPointOf,
  evalCacheKey,
  normLabel,
  parseEvaluare,
  parseNumber,
  gfiUrl,
  withTarget,
  CONTESTARE_LAYERS,
  type Stored,
} from "@/lib/geo/evaluare";

const fx = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

describe("разбор HTML оценки", () => {
  it("участок 0100421.0105: поля участка, строение, помещения, дата", () => {
    const o = parseEvaluare(fx("contestare-0100421.0105.json"), "01004210105");
    assert.equal(o.status, "ok");
    assert.equal(o.sourceDate, "28.11.2026");
    const p = o.data!.evaluare.parcel!;
    assert.equal(p.cad, "01004210105");
    assert.equal(p.adresa, "mun. Chișinău, str. Sfântul Gheorghe 36");
    assert.equal(p.suprafataHa, "0.1482");
    assert.equal(p.modUtilizare, "Apartamente la sol");
    assert.equal(p.drumAcces, "invelis rigid");
    assert.deepEqual(p.utilitati, { energie: null, apa: "Apeduct permanent", canalizare: "Centrala", gaz: "Da" });
    assert.equal(p.valoare, 4896469);
    const b = o.data!.evaluare.buildings[0];
    assert.equal(b.cad, "01004210105.01");
    assert.equal(b.tipUtilizare, "Casă cu apartamente");
    assert.equal(b.an, "1940");
    assert.equal(b.materialPereti, "piatra bruta");
    assert.equal(b.valoare, null); // «-»
    const u = o.data!.apartamente.units;
    assert.ok(u.length >= 3);
    assert.deepEqual(u[0], { cad: "01004210105.01.001", tip: "Apartament la sol", suprafata: 22.1, etaj: null, valoare: 176604 });
    assert.equal(b.unitsCount, u.length);
  });

  it("блок S1 (bd. Dacia 22): год, этажность, стены, состояние; квартиры с этажом и стоимостью", () => {
    const o = parseEvaluare(fx("contestare-dacia22-s1.json"), "01001030116");
    assert.equal(o.status, "ok");
    assert.equal(o.data!.evaluare.parcel, null);
    const b = o.data!.evaluare.buildings[0];
    assert.equal(b.isBlock, true);
    assert.equal(b.tipUtilizare, "Bloc cu apartamente");
    assert.equal(b.an, "1972");
    assert.equal(b.etaje, "9");
    assert.equal(b.materialPereti, "panouri din beton mari");
    assert.equal(b.stare, "Satisfacatoare");
    assert.deepEqual(b.utilitati, { energie: "Nu", apa: "Centrala functioneaza", canalizare: "Centrala functioneaza", gaz: "Da" });
    const u = o.data!.apartamente.units;
    assert.deepEqual(u[0], { cad: "01001030116.01.001", tip: "Apartament", suprafata: 52.4, etaj: "1", valoare: 623104 });
    assert.equal(o.data!.evaluare.unitsCount, u.length);
  });

  it("строение коммерческое и участок (bd. Decebal 99/2)", () => {
    const o = parseEvaluare(fx("contestare-decebal99-2.json"), "01001100609");
    const b = o.data!.evaluare.buildings[0];
    assert.equal(b.destinatie, "Clădire comercială, prestări servicii");
    assert.equal(b.tipUtilizare, "Magazin");
    assert.equal(b.suprafata, "16038.8");
    assert.equal(b.an, "2019");
    assert.equal(b.incalzire, "Casangerie proprie");
    assert.equal(b.gradFinalizare, "100%");
    assert.equal(b.valoare, 149120093);
    assert.deepEqual(b.utilitati, { energie: "Da", apa: "Da", canalizare: "Da", gaz: "Da" });
    assert.equal(o.data!.evaluare.parcel!.valoare, 96899331);
    assert.equal(o.data!.evaluare.parcel!.modUtilizare, "Comercial");
  });

  it("в JSON нет контактов SCT, ссылки на форму оспаривания и сырого HTML", () => {
    for (const [f, k] of [["contestare-0100421.0105.json", "01004210105"], ["contestare-dacia22-s1.json", "01001030116"], ["contestare-decebal99-2.json", "01001100609"]]) {
      const s = JSON.stringify(parseEvaluare(fx(f), k).data);
      for (const bad of ["sct.chisinau", "88-11-04", "docs.google.com", "Armenească", "<", "Contestația"]) assert.ok(!s.includes(bad), `${f}: ${bad}`);
    }
  });

  it("в ответе соседний участок (0100421.0179) → no_data, его данные не показываются", () => {
    const o = parseEvaluare(fx("contestare-neighbor-0100421.0179.json"), "01004210105");
    assert.equal(o.status, "no_data");
    assert.equal(o.data, undefined);
  });

  it("соседний объект внутри HTML нашего слоя отбрасывается", () => {
    const html = JSON.parse(fx("contestare-0100421.0105.json")).features[0].properties.html as string;
    const mixed = JSON.stringify({ features: [{ id: "mv_ps2.x", properties: { html: html.replace(/01004210105\.01\.002/g, "01004210179.01.002") } }] });
    const o = parseEvaluare(mixed, "01004210105");
    assert.ok(!o.data!.apartamente.units.some((u) => u.cad.startsWith("01004210179")));
  });

  it("неоценённый объект → neevaluat", () => {
    const t = JSON.stringify({ features: [{ id: "mv_t_gis_p_not_eval.fid-1", properties: { codcadastral: "01004210105" } }] });
    const o = parseEvaluare(t, "01004210105");
    assert.equal(o.status, "ok");
    assert.equal(o.data!.evaluare.parcel!.neevaluat, true);
    assert.equal(o.data!.evaluare.parcel!.valoare, null);
  });

  it("сломанный или пустой ответ → unavailable / no_data", () => {
    assert.equal(parseEvaluare("<ServiceException>", "01004210105").status, "unavailable");
    assert.equal(parseEvaluare('{"features":[{"id":"mv_ps2.1","properties":{"codcadastral":"01004210105","html":"<p>eroare</p>"}}]}', "01004210105").status, "unavailable");
    assert.equal(parseEvaluare('{"type":"FeatureCollection","features":[]}', "01004210105").status, "no_data");
  });

  it("служебное: метки, числа, запрос в EPSG:4026 с крупным масштабом", () => {
    assert.equal(normLabel("Suprafața conform *RBI, m.p.:"), "suprafata conform rbi, m.p.");
    assert.equal(normLabel("Materialul pereţilor"), "materialul peretilor");
    assert.equal(parseNumber("4 896 469"), 4896469);
    assert.equal(parseNumber("52.4"), 52.4);
    assert.equal(parseNumber("-"), null);
    const u = new URL(gfiUrl("https://geodata.gov.md/geoserver/contestare/wms", CONTESTARE_LAYERS, [234333.3, 209548.1]));
    assert.equal(u.searchParams.get("srs"), "EPSG:4026");
    assert.equal(u.searchParams.get("bbox"), "234331.3,209546.1,234335.3,209550.1");
    assert.equal(u.searchParams.get("width"), "101");
    assert.equal(u.searchParams.get("info_format"), "application/json");
  });
});

describe("вид номера", () => {
  it("ключ слоя → номер с точками", async () => {
    const { formatCadKey } = await import("@/lib/geo/format");
    assert.equal(formatCadKey("01004210105"), "0100421.0105");
    assert.equal(formatCadKey("01001030116.01.001"), "0100103.0116.01.001");
    assert.equal(formatCadKey("abc"), "abc");
  });
});

// 07.12.2026: номер 0100110.477.05.040 — GetFeatureInfo в точке участка попадал в здание .13.
// Фикстура — урезанный ответ в точке здания .05 (только публичные поля слоя).
describe("здание из номера (0100110.477.05.040)", () => {
  const keys = cadKeys("0100110.477.05.040")!;
  const stored = () => parseEvaluare(fx("contestare-decebal99d-05.json"), keys.parcelKey).data as Stored;

  it("ответ в точке здания .05: блок S1, квартиры здания, участок неоценён", () => {
    const o = parseEvaluare(fx("contestare-decebal99d-05.json"), "01001100477");
    assert.equal(o.status, "ok");
    const ev = o.data!.evaluare;
    assert.deepEqual(ev.buildings.map((b) => [b.cad, b.isBlock, b.unitsCount]), [["01001100477.05", true, 4]]);
    assert.equal(ev.buildings[0].an, "2021");
    assert.equal(ev.parcel?.neevaluat, true);
    assert.equal(o.sourceDate, "05.12.2026");
  });

  it("ключ кэша: участок|здание; без здания — участок", () => {
    assert.equal(evalCacheKey("01001100477", "01001100477.05"), "01001100477|05");
    assert.equal(evalCacheKey("01001100477", "01001100477.13"), "01001100477|13");
    assert.equal(evalCacheKey("01001100477", null), "01001100477");
  });

  it("точка здания из cladiri: найдено → его точка; нет здания или контура → null", () => {
    const list: Constructie[] = [
      { cad: "01001100477.05", nr: "05", aria: "772 m2", areaM2: 772, point: [234979.84, 206052.78] },
      { cad: "01001100477.13", nr: "13", aria: "5132 m2", areaM2: 5132, point: [235040.34, 206083.04] },
      { cad: "01001100477.14", nr: "14", aria: "14 m2", areaM2: 14, point: null },
    ];
    assert.deepEqual(buildingPointOf(list, "01001100477.05"), [234979.84, 206052.78]);
    assert.equal(buildingPointOf(list, "01001100477.99"), null);
    assert.equal(buildingPointOf(list, "01001100477.14"), null);
    assert.equal(buildingPointOf(undefined, "01001100477.05"), null);
  });

  it("адресат: квартира .040 найдена с площадью, этажом и оценкой", () => {
    const d = withTarget(stored(), keys);
    assert.deepEqual(d.target, { buildingCad: "01001100477.05", unitCad: "01001100477.05.040", buildingFound: true });
    assert.deepEqual(d.unit, { cad: "01001100477.05.040", tip: "Apartament", suprafata: 89.8, etaj: "7", valoare: 1582659 });
  });

  it("адресат: квартиры нет → unit null; другое здание → buildingFound false; без здания — без адресата", () => {
    assert.equal(withTarget(stored(), cadKeys("0100110.477.05.999")!).unit, null);
    const other = withTarget(stored(), cadKeys("0100110.477.13")!);
    assert.equal(other.target?.buildingFound, false);
    assert.equal(other.unit, null); // номер здания без квартиры
    const parcelOnly = withTarget(stored(), cadKeys("0100110.477")!);
    assert.equal(parcelOnly.target, undefined);
    assert.equal(parcelOnly.unit, undefined);
  });
});
