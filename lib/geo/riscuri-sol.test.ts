// Riscuri и Sol: разбор записанных ответов (без сети).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseFillSoil, parseGeology, parseHistorical, parseSeismic } from "@/lib/geo/riscuri";
import { parseSoil } from "@/lib/geo/sol";
import { gfiUrl } from "@/lib/geo/evaluare";

const fx = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
const feats = (name: string) => JSON.parse(fx(name)).features;

describe("Riscuri", () => {
  it("сейсмика: баллы из atlase:zone, прочие слои ответа игнорируются", () => {
    assert.equal(parseSeismic(fx("geodata-seismic-zone.json")), 7);
    assert.equal(parseSeismic('{"features":[{"id":"terenuri.1","properties":{"valoarea":9}}]}'), null);
    assert.equal(parseSeismic("<xml/>"), null);
  });
  it("геология: уникальные зоны с текстом без HTML", () => {
    const g = parseGeology(feats("gislocal-geology.json"));
    assert.deepEqual(g.map((z) => z.code), ["A", "B", "C", "D"]);
    assert.match(g[0].text, /^ZONA A - Favorabil pentru construcţii/);
    assert.ok(!/<|MsoNormal/.test(g.map((z) => z.text).join("")));
  });
  it("насыпной грунт: максимальная глубина; пусто → null", () => {
    assert.equal(parseFillSoil(feats("gislocal-fill-soil.json")), 2);
    assert.equal(parseFillSoil([]), null);
  });
  it("исторический центр: внутри + текст; пусто → не внутри", () => {
    const h = parseHistorical(feats("gislocal-historical-centre.json"));
    assert.equal(h.inside, true);
    assert.match(h.text ?? "", /Zonă protejată de importanţă naţională/);
    assert.deepEqual(parseHistorical([]), { inside: false, text: null });
  });
});

describe("Sol", () => {
  it("одна почва: название и бонитет", () => {
    assert.deepEqual(parseSoil(fx("soluri-one.xml")), {
      status: "ok",
      data: { soils: [{ name: "Soluri deluviale molice, luto-argiloase", bonitet: 85, code: "31.0.0.4" }] },
    });
  });
  it("две почвы (на границе контуров) — обе; округление бонитета", () => {
    const o = parseSoil(fx("soluri-two.xml"));
    assert.deepEqual(o.data!.soils.map((s) => [s.name, s.bonitet]), [
      ["Soluri deluviale molice, luto-argiloase", 85],
      ["Cernoziomuri levigate, erodate slab, lutoase", 68],
    ]);
  });
  it("пустой ответ → no_data; не GML → unavailable", () => {
    assert.equal(parseSoil(fx("soluri-empty.xml")).status, "no_data");
    assert.equal(parseSoil("<html>502</html>").status, "unavailable");
  });
  it("запрос: WMS 1.1.1, EPSG:4026, GML", () => {
    const u = new URL(gfiUrl("https://soluri.gov.md/en/default/wms/public", ["SolulAreal"], [215304.98, 184777.23], 2, 3, "application/vnd.ogc.gml"));
    assert.equal(u.searchParams.get("info_format"), "application/vnd.ogc.gml");
    assert.equal(u.searchParams.get("srs"), "EPSG:4026");
    assert.equal(u.searchParams.get("bbox"), "215302.98,184775.23,215306.98,184779.23");
  });
});
