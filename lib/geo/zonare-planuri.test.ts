// Зонирование RLU и PUZ/PUD (gislocal): разбор записанных ответов, выбор слоя по UAT, вырезание
// персональных данных. Без сети.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseZones } from "@/lib/geo/zonare";
import { parsePlanuri, parsePlanDoc } from "@/lib/geo/planuri";
import { parseGeomColumn, parseLayerNames, zoningLayerFor } from "@/lib/geo/gislocal";
import { cqlPolygon } from "@/lib/geo/cad-key";

const fx = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

describe("Ce se poate construi (RLU)", () => {
  const feats = JSON.parse(fx("gislocal-zoning-3zones.json")).features;
  it("несколько зон → все с кодом и текстом, пометка multiple; оговорка про историческую зону", () => {
    const o = parseZones(feats);
    assert.equal(o.status, "ok");
    assert.deepEqual(o.data!.zones.map((z) => z.code), ["S", "C6", "C5"]);
    assert.equal(o.data!.multiple, true);
    assert.equal(o.data!.historicalNote, true);
    const c6 = o.data!.zones[1].text;
    assert.match(c6, /ZONA C6/);
    assert.match(c6, /CUT comercial maxim: 0,5/);
    assert.ok(!/MsoNormal|<|&#|font-family/.test(o.data!.zones.map((z) => z.text).join("\n")), "без HTML и стилей Word");
  });
  it("одна зона → multiple=false; пусто → no_data; без кода → unavailable", () => {
    assert.equal(parseZones([feats[2]]).data!.multiple, false);
    assert.equal(parseZones([]).status, "no_data");
    assert.equal(parseZones([{ properties: { description: "<p>x</p>" } }]).status, "unavailable");
  });
  it("слой по коду UAT: Кишинёв, Бельцы, «…1», нет слоя", () => {
    const names = parseLayerNames(
      "<FeatureType><Name>apl:s0100_urban_zoning</Name></FeatureType><FeatureType><Name>apl:s0300_urban_zoning</Name></FeatureType><FeatureType><Name>apl:s4501_urban_zoning1</Name></FeatureType><FeatureType><Name>apl:s0100_geology</Name></FeatureType>",
    );
    assert.deepEqual(names, ["s0100_urban_zoning", "s0300_urban_zoning", "s4501_urban_zoning1", "s0100_geology"]);
    assert.equal(zoningLayerFor("0100", names), "s0100_urban_zoning");
    assert.equal(zoningLayerFor("0300", names), "s0300_urban_zoning");
    assert.equal(zoningLayerFor("4501", names), "s4501_urban_zoning1");
    assert.equal(zoningLayerFor("1701", names), null);
  });
  it("колонка геометрии из DescribeFeatureType; запрос — пересечение с полигоном (N E)", () => {
    const xsd = '<xsd:complexType name="t"><xsd:sequence><xsd:element maxOccurs="1" minOccurs="0" name="the_geom" nillable="true" type="gml:MultiPolygonPropertyType"/><xsd:element name="zona" type="xsd:string"/></xsd:sequence></xsd:complexType>';
    assert.equal(parseGeomColumn(xsd), "the_geom");
    assert.equal(parseGeomColumn("<x/>"), null);
    assert.ok(cqlPolygon([[234321.55, 209559.12], [234318.5, 209557.84], [234330, 209540], [234321.55, 209559.12]]).startsWith("POLYGON((209559.12 234321.55"));
  });
});

describe("Planuri urbanistice (PUZ/PUD)", () => {
  const feats = JSON.parse(fx("gislocal-planning-doc.json")).features;
  it("только tip, zona, etapa, decizie (номер и дата)", () => {
    const o = parsePlanuri(feats);
    assert.equal(o.status, "ok");
    assert.deepEqual(o.data!.docs, [
      { tip: "PUD", zona: "R6", etapa: "Aprobat", decizie: { nr: "3/53", data: "19.05.2015" } },
      { tip: "PUZ", zona: "R6", etapa: "Aprobat", decizie: { nr: "3/14-4", data: "11.04.2017" } },
    ]);
  });
  it("beneficiar, proiectant, autori, denumirea, adresa — не попадают в результат", () => {
    const s = JSON.stringify(parsePlanuri(feats));
    for (const bad of ["Testescu", "Testovschi", "Proiect Test", "Beneficiar", "Proiectant", "Autorii", "Denumirea", "PLAN URBANISTIC", "Lvov", "Adresa"]) {
      assert.ok(!s.includes(bad), bad);
    }
  });
  it("значения не по формату отбрасываются (имя вместо решения или зоны → null)", () => {
    const d = parsePlanDoc({
      properties: { tip_doc: "PUZ", description: "<p>Codul urbanistic : Ion Popescu, beneficiar privat, str. Lungă 1, ap. 5 bloc 2</p><p>Aprobat : Ion Popescu</p><p>Etapa : Aprobat</p>" },
    });
    assert.deepEqual(d, { tip: "PUZ", zona: null, etapa: "Aprobat", decizie: null });
    const short = parsePlanDoc({ properties: { description: "<p>Codul urbanistic : Ion Popescu</p><p>Etapa : Ion Popescu</p><p>Tipul : Maria</p>" } });
    assert.deepEqual(short, { tip: null, zona: null, etapa: null, decizie: null });
    const ok = parsePlanDoc({ properties: { description: "<p>Codul urbanistic : R3, R6</p><p>Etapa : În elaborare</p>" } });
    assert.equal(ok.zona, "R3, R6");
    assert.equal(ok.etapa, "În elaborare");
  });
  it("пусто → no_data", () => {
    assert.equal(parsePlanuri([]).status, "no_data");
  });
});

describe("очистка текста RLU", () => {
  it("переносы строк Word внутри фразы — пробел; двойная кодировка сущностей", async () => {
    const { htmlToText } = await import("@/lib/geo/sanitize");
    assert.equal(htmlToText("<p>Condiţii\r\ngenerale:</p><p>zon&amp;atilde; de birouri</p>"), "Condiţii generale:\nzonă de birouri");
  });
});

describe("TLS gislocal.md", () => {
  it("недостающий промежуточный сертификат — RapidSSL TLS RSA CA G1, подписан DigiCert Global Root G2, ещё действует", async () => {
    const { X509Certificate } = await import("node:crypto");
    const { RAPIDSSL_TLS_RSA_CA_G1 } = await import("@/lib/geo/certs");
    const c = new X509Certificate(RAPIDSSL_TLS_RSA_CA_G1);
    assert.match(c.subject, /CN=RapidSSL TLS RSA CA G1/);
    assert.match(c.issuer, /CN=DigiCert Global Root G2/);
    assert.equal(c.fingerprint256, "44:22:E9:63:EE:53:CD:58:CC:9F:85:CD:40:BF:5F:FE:C0:09:5F:DF:1A:15:45:35:66:1C:1C:06:BC:AD:C6:9B");
    assert.ok(new Date(c.validTo) > new Date("2026-12-04"));
  });
});
