// Construcții pe lot: разбор cladiri, детали из оценки, только строения нашего участка (без сети).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseConstructii, withEvalDetails } from "@/lib/geo/constructii";
import { mergeFeatureCollections, parseEvaluare } from "@/lib/geo/evaluare";
import { cqlPrefixLike } from "@/lib/geo/cad-key";
import { pointInRing, outerRing } from "@/lib/geo/polygon";

const fx = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

describe("Construcții pe lot", () => {
  it("0100421.0105: три строения с площадью и точкой внутри контура", () => {
    const o = parseConstructii(fx("cladiri-0100421.0105.json"), "01004210105");
    assert.equal(o.status, "ok");
    const b = o.data!.buildings;
    assert.deepEqual(b.map((x) => [x.cad, x.nr, x.aria, x.areaM2]), [
      ["01004210105.01", "01", "232 m2", 232],
      ["01004210105.02", "02", "165 m2", 165],
      ["01004210105.03", "03", "180 m2", 180],
    ]);
    const raw = JSON.parse(fx("cladiri-0100421.0105.json")).features.find((f: { properties: { codcadastral: string } }) => f.properties.codcadastral === "01004210105.01");
    assert.ok(pointInRing(b[0].point!, outerRing(raw.geometry)!));
  });
  it("строения чужого участка (в т.ч. «похожий» номер) отбрасываются; пусто → no_data", () => {
    const t = JSON.stringify({
      features: [
        { properties: { codcadastral: "01004210179.01", aria: "10 m2" }, geometry: null },
        { properties: { codcadastral: "010042101051.01", aria: "10 m2" }, geometry: null },
        { properties: { codcadastral: "01004210105", aria: "10 m2" }, geometry: null },
      ],
    });
    assert.equal(parseConstructii(t, "01004210105").status, "no_data");
    assert.equal(parseConstructii("oops", "01004210105").status, "unavailable");
  });
  it("детали из оценки подставляются по номеру строения", () => {
    const list = parseConstructii(fx("cladiri-0100421.0105.json"), "01004210105").data!.buildings;
    const ev = parseEvaluare(fx("contestare-0100421.0105.json"), "01004210105").data!;
    const v = withEvalDetails(list, ev);
    assert.equal(v[0].an, "1940");
    assert.equal(v[0].tipUtilizare, "Casă cu apartamente");
    assert.equal(v[1].an, undefined); // .02 нет в урезанной фикстуре оценки
  });
  it("LIKE-префикс и слияние ответов GetFeatureInfo", () => {
    assert.equal(cqlPrefixLike("01004210105."), "'01004210105.%'");
    assert.throws(() => cqlPrefixLike("0105'%"));
    const m = JSON.parse(mergeFeatureCollections('{"features":[{"id":"a"}]}', '{"features":[{"id":"b"}]}'));
    assert.deepEqual(m.features.map((f: { id: string }) => f.id), ["a", "b"]);
    assert.equal(JSON.parse(mergeFeatureCollections("bad", '{"features":[{"id":"b"}]}')).features.length, 1);
  });
});
