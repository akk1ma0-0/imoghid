// Анализ пакета документов: парсер суммы, правило капслока, страховка isActualized, правила в инструкции.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { formatMdlOrDash, normalizePurchasePrice, parseMdlAmount } from "@/lib/analyze/amount";
import { isAllUppercaseName, reconcileOwnerActualization } from "@/lib/analyze/flags";

describe("parseMdlAmount / normalizePurchasePrice", () => {
  const ok: [string, number][] = [
    ["1105000", 1105000],
    ["1.105.000", 1105000],
    ["1 105 000", 1105000],
    ["1 105 000", 1105000],
    ["430 000,00", 430000],
    ["430 000,5", 430000.5],
    ["1 105 000 MDL", 1105000],
    ["430000 lei", 430000],
    ["430 000 de lei", 430000],
    ["MDL 430000", 430000],
    ["1.105.000,00", 1105000],
    ["1,105,000.50", 1105000.5],
    ["1105000.00", 1105000],
    ["1.105", 1105],
  ];
  for (const [raw, n] of ok) it(`«${raw}» → ${n}`, () => assert.equal(parseMdlAmount(raw), n));

  for (const raw of ["", "   ", "abc", "MDL", "unu milion", "1.2.3", "12.3456", "1..000", "0", "-5", "1 105 000 EUR"]) {
    it(`мусор «${raw}» → null`, () => assert.equal(parseMdlAmount(raw), null));
  }
  it("null/undefined → null", () => {
    assert.equal(parseMdlAmount(null), null);
    assert.equal(parseMdlAmount(undefined), null);
  });
  it("normalize: только цифры", () => {
    assert.equal(normalizePurchasePrice("1.105.000"), "1105000");
    assert.equal(normalizePurchasePrice("430 000,50"), "430000.5");
    assert.equal(normalizePurchasePrice("мусор"), null);
  });
  it("экран: никогда NaN", () => {
    for (const raw of ["1.105.000", "1 105 000 MDL", "мусор", "", null, undefined]) {
      assert.ok(!/NaN/.test(formatMdlOrDash(raw as string | null)));
    }
    assert.equal(formatMdlOrDash("мусор"), "—");
    assert.equal(formatMdlOrDash(null), "—");
    assert.match(formatMdlOrDash("1.105.000"), /MDL$/);
  });
  it("нормализованное число пригодно для Step6Pay (<input type=number>) и pret_oferta", () => {
    for (const raw of ["1.105.000", "1 105 000 lei", "430 000,50"]) {
      const v = normalizePurchasePrice(raw)!;
      assert.ok(/^\d+(\.\d+)?$/.test(v));
      assert.ok(Number.isFinite(Number(v)));
    }
  });
});

describe("isAllUppercaseName (капслок без инициалов)", () => {
  const yes = ["CEBOTARI NICOLAE ION", "GALICI EVGHENII", "POPESCU IONEL", "ȘTEFĂNESCU ȘTEFAN", "ŢURCAN ANA-MARIA", "POPESCU-IONESCU ION"];
  const no = ["Cebotari Nicolae", "Galici Evghenii", "Grosu M.V.", "GALICI E.", "GALICI E.V.", "GALICI E", "E.V. GALICI", "Ștefănescu Ion", "", "   ", "12345"];
  for (const n of yes) it(`«${n}» → актуализировано`, () => assert.equal(isAllUppercaseName(n), true));
  for (const n of no) it(`«${n}» → не актуализировано`, () => assert.equal(isAllUppercaseName(n), false));
});

describe("reconcileOwnerActualization (страховка в route)", () => {
  const mk = (owners: string[], flagCodes: string[] = []) => ({
    objectIndex: 1,
    extractedFields: owners.map((value) => ({ fieldName: "owner_name", value, isActualized: null as boolean | null })),
    flags: flagCodes.map((code) => ({
      code, severity: "AMBER" as const, zone: "VERIFICARE_MANUALA" as const, titleRo: code, descriptionRo: null, legalRef: null,
    })),
  });

  it("CEBOTARI NICOLAE ION: флаг модели убирается, isActualized=true", () => {
    const o = reconcileOwnerActualization(mk(["CEBOTARI NICOLAE ION"], ["NOT_ACTUALIZED", "AREA_MISMATCH"]));
    assert.equal(o.extractedFields[0].isActualized, true);
    assert.deepEqual(o.flags.map((f) => f.code), ["AREA_MISMATCH"]);
  });
  it("старый код DATE_NEACTUALIZATE тоже убирается", () => {
    const o = reconcileOwnerActualization(mk(["GALICI EVGHENII"], ["DATE_NEACTUALIZATE"]));
    assert.deepEqual(o.flags, []);
  });
  it("инициалы в капслоке → не актуализировано, флаг NOT_ACTUALIZED добавлен один раз", () => {
    const o = reconcileOwnerActualization(mk(["GALICI E.V.", "POPESCU IONEL"], ["DATE_NEACTUALIZATE"]));
    assert.deepEqual(o.extractedFields.map((f) => f.isActualized), [false, true]);
    const f = o.flags.filter((x) => x.code === "NOT_ACTUALIZED");
    assert.equal(f.length, 1);
    assert.match(f[0].titleRo, /GALICI E\.V\./);
    assert.ok(!/POPESCU/.test(f[0].titleRo));
  });
  it("обычный регистр → флаг показывается", () => {
    const o = reconcileOwnerActualization(mk(["Cebotari Nicolae"]));
    assert.equal(o.flags[0]?.code, "NOT_ACTUALIZED");
  });
  it("хвост «| cotă: 1/2» не ломает капслок", () => {
    const o = reconcileOwnerActualization(mk(["CEBOTARI NICOLAE ION | cotă: 1/2"], ["NOT_ACTUALIZED"]));
    assert.equal(o.extractedFields[0].isActualized, true);
    assert.deepEqual(o.flags, []);
  });
  it("нет собственников → флаги модели не трогаем", () => {
    const o = reconcileOwnerActualization(mk([], ["NOT_ACTUALIZED"]));
    assert.equal(o.flags.length, 1);
  });
});

describe("инструкция Pasul 3 (docs/imoghid-reference.md)", () => {
  const full = readFileSync("docs/imoghid-reference.md", "utf8");
  const start = full.indexOf("## 3.");
  const section = full.slice(start, full.indexOf("## 4.", start));

  it("правила и коды внутри раздела, который читает lib/claude.ts", () => {
    for (const code of ["FUTURE_GOOD_CONTRACT_NO_HANDOVER", "MISSING_BASIS_DOC", "NOT_ACTUALIZED"]) {
      assert.ok(section.includes(`\`${code}\``) || section.includes(`"${code}"`), code);
    }
  });
  it("предупреждение о нераспознанных документах-основаниях: один флаг на документ, RED", () => {
    assert.match(section, /MISSING_BASIS_DOC` \/ RED \(un flag per document\)/);
  });
  it("старый код DATE_NEACTUALIZATE нигде не остался", () => {
    assert.ok(!full.includes("DATE_NEACTUALIZATE"));
  });
  it("капслок: CEBOTARI NICOLAE ION как пример нормы; формат purchase_price — только цифры", () => {
    assert.ok(section.includes("CEBOTARI NICOLAE ION"));
    assert.match(section, /`purchase_price`:[\s\S]*DOAR cifre/);
  });
  it("подпись eCadastru.md в UI", () => {
    const ui = readFileSync("app/app/_components/flow/steps/Step2Upload.tsx", "utf8");
    assert.ok(ui.includes("eCadastru.md ↗"));
    assert.ok(!/eCadastre\.md/.test(ui));
  });
  it("подпись суммы в UI: «Prețul din contract» без подстановки «MDL» (валюта — из документа)", () => {
    const ui = readFileSync("app/app/_components/flow/steps/Step3Verify.tsx", "utf8");
    assert.ok(ui.includes("Prețul din contract"));
    assert.ok(!ui.includes("Prețul din contract (MDL)"));
    assert.ok(!ui.includes("Suma din actul de proprietate"));
  });
});
