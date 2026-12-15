// Этап 1 замечаний юриста (Шаг 3): очистка имён и юрлица, доли, порядок флагов, чистка текстов,
// валюта цены, запрещённые токены в строках, формируемых кодом, правила инструкции, UI-строки.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  cleanOwnerName,
  formatCota,
  generateFlags,
  isLegalEntityName,
  ownerNote,
  parseOwnerCota,
  reconcileOwnerActualization,
} from "@/lib/analyze/flags";
import { flagTier, sortFlags } from "@/lib/analyze/flag-order";
import { cleanFlagText, cleanFlagTitle, FALLBACK_FLAG_TITLE } from "@/lib/analyze/clean-text";
import { areasDiffer, parseArea } from "@/lib/analyze/area";
import { detectCurrency, formatPriceOrDash, normalizeCurrency, normalizePurchasePrice, parseAmount } from "@/lib/analyze/amount";
import { buildVerFlags, describeVerificare } from "@/lib/analyze/ver-flags";
import { instructionHash, normalize } from "@/lib/claude";
import { LEGAL_RULE_SEEDS } from "@/prisma/seed-legal-rules";

const mk = (owners: string[], flagCodes: string[] = []) => ({
  objectIndex: 1,
  extractedFields: owners.map((value) => ({ fieldName: "owner_name", value, isActualized: null as boolean | null })),
  flags: flagCodes.map((code) => ({
    code, severity: "AMBER" as const, zone: "VERIFICARE_MANUALA" as const, titleRo: code, descriptionRo: null, legalRef: null,
  })),
});

describe("reconcile: имена с хвостами и юрлица (прошлый прогон: «CEBOTARI NICOLAE | înregistrare provizorie»)", () => {
  const notFlagged = [
    "CEBOTARI NICOLAE | înregistrare provizorie",
    "CEBOTARI NICOLAE | cotă 1.0 (devălmășie)",
    "CEBOTARI NICOLAE | regim: devălmășie",
    "CEBOTARI NICOLAE ION | cotă: 1/2",
    "CEBOTARI NICOLAE — proprietar",
    "ȚURCAN ANA-MARIA | dezvoltator",
  ];
  for (const n of notFlagged) {
    it(`«${n}» → актуально, флага нет`, () => {
      const o = reconcileOwnerActualization(mk([n], ["NOT_ACTUALIZED"]));
      assert.equal(o.extractedFields[0].isActualized, true);
      assert.deepEqual(o.flags, []);
    });
  }
  const legal = [
    "MODELCONS SRL",
    "Modelcons SRL",
    "MODELCONS SRL (dezvoltator — proprietar înregistrat)",
    "MODELCONS SRL | dezvoltator",
    "MODELCONS SA",
    "Modelcons S.R.L.",
    "ÎI Popescu Ion",
    "ÎM Gospodăria Comunală",
    "BANCA DE ECONOMII SA",
    "Asociația proprietarilor din locuințe",
    "I.I. POPESCU ION",
  ];
  for (const n of legal) {
    it(`юрлицо «${n}» → isActualized=null, флага нет никогда`, () => {
      const o = reconcileOwnerActualization(mk([n], ["NOT_ACTUALIZED", "DATE_NEACTUALIZATE"]));
      assert.equal(o.extractedFields[0].isActualized, null);
      assert.deepEqual(o.flags, []);
      assert.equal(isLegalEntityName(n), true);
    });
  }
  it("физлицо с инициалами остаётся с флагом, юрлицо рядом — нет", () => {
    const o = reconcileOwnerActualization(mk(["GALICI E.V. | cotă: 1/2", "MODELCONS SRL"]));
    assert.deepEqual(o.extractedFields.map((f) => f.isActualized), [false, null]);
    const f = o.flags.filter((x) => x.code === "NOT_ACTUALIZED");
    assert.equal(f.length, 1);
    assert.match(f[0].titleRo, /GALICI E\.V\./);
    assert.ok(!/MODELCONS/.test(f[0].titleRo));
  });
  it("фамилии «Cota», «SA»-подобные и обычные физлица не юрлица", () => {
    for (const n of ["ION COTA", "POPESCU S.A.", "GALICI EVGHENII", "ȘTEFAN BANCU", "Cota Ion"]) {
      assert.equal(isLegalEntityName(n), false, n);
    }
    assert.equal(cleanOwnerName("ION COTA"), "ION COTA");
  });
});

describe("parseOwnerCota / cleanOwnerName (1.2)", () => {
  it("дробь", () => assert.deepEqual(parseOwnerCota("POPESCU ION | cotă: 1/2"), { name: "POPESCU ION", cota: "1/2" }));
  it("devălmășie без «1/2»", () => {
    assert.deepEqual(parseOwnerCota("POPESCU ION | regim: devălmășie"), { name: "POPESCU ION", cota: "devălmășie" });
    assert.deepEqual(parseOwnerCota("POPESCU ION | cotă 1.0 (devălmășie)"), { name: "POPESCU ION", cota: "devălmășie" });
  });
  it("десятичное «1.0» само по себе — не доля", () => assert.equal(parseOwnerCota("POPESCU ION | cotă 1.0").cota, null));
  it("без доли → null; хвост роли → заметка", () => {
    assert.deepEqual(parseOwnerCota("POPESCU ION"), { name: "POPESCU ION", cota: null });
    assert.equal(ownerNote("MODELCONS SRL | dezvoltator | cotă: 1/1"), "dezvoltator");
    assert.equal(ownerNote("POPESCU ION | regim: devălmășie"), null);
  });
  it("подписи", () => {
    assert.equal(formatCota("1/2"), "cotă 1/2");
    assert.equal(formatCota("devălmășie"), "devălmășie (fără cote)");
    assert.equal(formatCota(null), null);
  });
  it("дефис в имени не режется", () => assert.equal(cleanOwnerName("ȚURCAN ANA-MARIA | x"), "ȚURCAN ANA-MARIA"));
});

describe("flag-order (1.16)", () => {
  const f = (code: string, severity: string, objectIndex = 1) => ({ code, severity, objectIndex });
  it("ярусы", () => {
    assert.equal(flagTier(f("MISSING_BASIS_DOC", "RED")), 0);
    assert.equal(flagTier(f("NO_EXTRAS_RBI", "AMBER")), 0);
    assert.equal(flagTier(f("VER_INTERDICTII", "RED")), 1);
    assert.equal(flagTier(f("AREA_MISMATCH", "RED")), 2);
    assert.equal(flagTier(f("NOT_ACTUALIZED", "AMBER")), 3);
    assert.equal(flagTier(f("NO_ENCUMBRANCE", "GREEN")), 4);
  });
  it("порядок: нет документов → блокаторы → RED → AMBER → GREEN, устойчиво", () => {
    const sorted = sortFlags([
      f("NO_ENCUMBRANCE", "GREEN"),
      f("NOT_ACTUALIZED", "AMBER"),
      f("PRIVATIZARE_CERT", "AMBER"),
      f("AREA_MISMATCH", "RED"),
      f("VER_INTERDICTII", "RED"),
      f("MISSING_BASIS_DOC", "RED"),
      f("NO_EXTRAS_RBI", "AMBER"),
    ]).map((x) => x.code);
    assert.deepEqual(sorted, ["MISSING_BASIS_DOC", "NO_EXTRAS_RBI", "VER_INTERDICTII", "AREA_MISMATCH", "NOT_ACTUALIZED", "PRIVATIZARE_CERT", "NO_ENCUMBRANCE"]);
  });
  it("Schimb: сначала Obiect 1, потом Obiect 2; не мутирует вход", () => {
    const input = [f("AREA_MISMATCH", "RED", 2), f("NOT_ACTUALIZED", "AMBER", 1), f("MISSING_BASIS_DOC", "RED", 2)];
    const copy = [...input];
    assert.deepEqual(sortFlags(input).map((x) => `${x.objectIndex}:${x.code}`), ["1:NOT_ACTUALIZED", "2:MISSING_BASIS_DOC", "2:AREA_MISMATCH"]);
    assert.deepEqual(input, copy);
  });
});

describe("cleanFlagText (2.5)", () => {
  it("убирает «имя = true»", () => assert.equal(cleanFlagText("Verificare: alteDrepturiReale = true, de clarificat."), "Verificare: , de clarificat.".replace(" ,", ",")));
  it("убирает заглушки и имена полей", () => {
    assert.equal(cleanFlagText("descriptionRo urmează"), "");
    assert.equal(cleanFlagText("TODO"), "");
    assert.equal(cleanFlagText("…"), "");
    assert.equal(cleanFlagText("Verificați titleRo și actul."), "Verificați și actul.");
  });
  it("известные имена → слова", () => assert.equal(cleanFlagText("Există interdictii în registru."), "Există interdicții în registru."));
  it("голые true/false/null убираются", () => assert.ok(!/\b(true|false|null)\b/.test(cleanFlagText("Valoare null sau true aici"))));
  it("кавычки: незакрытая „ закрывается", () => {
    assert.equal(cleanFlagText("Dezvoltator „Modelcons"), "Dezvoltator „Modelcons”");
    assert.equal(cleanFlagTitle("Firma „Alfa” și „Beta"), "Firma „Alfa” și „Beta”");
  });
  it("кавычки: лишняя закрывающая убирается, прямые → румынские", () => {
    assert.equal(cleanFlagText("Text” final"), "Text final");
    assert.equal(cleanFlagText('Firma "Alfa" SRL'), "Firma „Alfa” SRL");
  });
  it("нормальный текст не меняется", () => {
    const t = "Suprafața din extras și din act nu coincide. Clarificați înainte de notar.";
    assert.equal(cleanFlagText(t), t);
  });
  it("пустой заголовок → запасной", () => assert.equal(cleanFlagTitle("urmează"), FALLBACK_FLAG_TITLE));
  it("normalize() чистит тексты флагов модели", () => {
    const a = normalize(
      { objects: [{ objectIndex: 1, overallStatus: "AMBER", extractedFields: [], flags: [{ code: "OTHER", severity: "AMBER", zone: "VERIFICARE_MANUALA", titleRo: "Firma „Modelcons", descriptionRo: "descriptionRo urmează", legalRef: null }] }] },
      [1],
    );
    assert.equal(a.objects[0].flags[0].titleRo, "Firma „Modelcons”");
    assert.equal(a.objects[0].flags[0].descriptionRo, null);
  });
});

describe("валюта цены (2.3, только отображение)", () => {
  it("parseAmount / detectCurrency", () => {
    assert.deepEqual(parseAmount("69 570 EUR"), { amount: 69570, currency: "EUR" });
    assert.deepEqual(parseAmount("€ 69.570"), { amount: 69570, currency: "EUR" });
    assert.deepEqual(parseAmount("430000 lei"), { amount: 430000, currency: "MDL" });
    assert.deepEqual(parseAmount("1000 USD"), { amount: 1000, currency: "USD" });
    assert.deepEqual(parseAmount("430000"), { amount: 430000, currency: null });
    assert.equal(detectCurrency("мусор"), null);
  });
  it("normalizeCurrency", () => {
    assert.equal(normalizeCurrency("eur"), "EUR");
    assert.equal(normalizeCurrency("MDL"), "MDL");
    assert.equal(normalizeCurrency("lei"), "MDL");
    assert.equal(normalizeCurrency("RON"), null);
    assert.equal(normalizeCurrency(null), null);
  });
  it("normalizePurchasePrice не теряет сумму в EUR", () => {
    assert.equal(normalizePurchasePrice("69 570 EUR"), "69570");
    assert.equal(normalizePurchasePrice("1.105.000 MDL"), "1105000");
  });
  it("формат: сумма + валюта, без «MDL» по умолчанию, без NaN", () => {
    assert.match(formatPriceOrDash("69570", "EUR"), /^69.570 EUR$/);
    assert.match(formatPriceOrDash("430000", "MDL"), /MDL$/);
    assert.ok(!/[A-Z]{3}/.test(formatPriceOrDash("430000")));
    assert.match(formatPriceOrDash("69 570 EUR"), /EUR$/);
    assert.equal(formatPriceOrDash("мусор", "EUR"), "—");
    assert.equal(formatPriceOrDash(null), "—");
  });
  it("normalize(): purchase_currency из явного поля или из строки цены; без цены валюты нет", () => {
    const base = { objectIndex: 1, overallStatus: "AMBER", flags: [] };
    const f = (fieldName: string, value: string | null) => ({ fieldName, value, isActualized: null });
    const cur = (fields: ReturnType<typeof f>[]) =>
      normalize({ objects: [{ ...base, extractedFields: fields }] }, [1]).objects[0].extractedFields;
    assert.deepEqual(
      cur([f("purchase_price", "69570"), f("purchase_currency", "eur")]).filter((x) => x.fieldName.startsWith("purchase")).map((x) => x.value),
      ["69570", "EUR"],
    );
    const fromText = cur([f("purchase_price", "69 570 EUR")]);
    assert.equal(fromText.find((x) => x.fieldName === "purchase_price")?.value, "69570");
    assert.equal(fromText.find((x) => x.fieldName === "purchase_currency")?.value, "EUR");
    assert.equal(cur([f("purchase_currency", "EUR")]).some((x) => x.fieldName === "purchase_currency"), false);
    assert.equal(cur([f("purchase_price", "430000"), f("purchase_currency", "RON")]).some((x) => x.fieldName === "purchase_currency"), false);
  });
});

describe("площади (1.4)", () => {
  it("числовое сравнение", () => {
    assert.equal(parseArea("60,10 m²"), 60.1);
    assert.equal(areasDiffer("60.0", "60.00"), false);
    assert.equal(areasDiffer("95,1", "89,8"), true);
    assert.equal(areasDiffer(null, "89,8"), false);
  });
});

// Запрещённые артефакты в строках, которые формирует КОД (не модель).
const FORBIDDEN = [
  /=\s*(true|false|null)/i,
  /\b(true|false|null|undefined)\b/,
  /descriptionRo|titleRo|alteDrepturiReale|drepturiFaraDate|isActualized/,
  /urmează|TODO|TBD|…/,
  /\(Verificare imobil\)/,
  /(?<![\p{L}])(?:the|and|not|missing|error)(?![\p{L}])/iu,
];
function assertClean(text: string, label: string) {
  for (const re of FORBIDDEN) assert.ok(!re.test(text), `${label}: «${text}» совпало с ${re}`);
  const open = (text.match(/„/g) ?? []).length;
  const close = (text.match(/”/g) ?? []).length;
  assert.equal(open, close, `${label}: непарные кавычки «${text}»`);
}

describe("строки, формируемые кодом: без технических артефактов", () => {
  const combos = [true, false, null, undefined];
  it("VER_*: все комбинации, короткие заголовки", () => {
    for (const a of combos) for (const n of combos) for (const i of combos) for (const d of [true, false, undefined]) {
      for (const f of buildVerFlags({ alteDrepturiReale: a, notari: n, interdictii: i, drepturiFaraDate: d })) {
        assertClean(f.titleRo, f.code);
        assertClean(f.descriptionRo, f.code);
        assert.ok(f.titleRo.split(/\s+/).length <= 8, `${f.code} заголовок длиннее 8 слов`);
        assert.ok(f.descriptionRo.length <= 160, `${f.code} описание длиннее 160 знаков`);
      }
    }
  });
  it("VER_*: «нет данных» при пустом Rights, без «nu s-a putut verifica»", () => {
    const f = buildVerFlags({ alteDrepturiReale: null, notari: null, interdictii: null, drepturiFaraDate: true });
    assert.equal(f.length, 3);
    for (const x of f) assert.match(x.descriptionRo, /Nu există date privind drepturile patrimoniale/);
  });
  it("describeVerificare: слова вместо true/false", () => {
    const t = describeVerificare({ alteDrepturiReale: true, notari: false, interdictii: null, drepturiFaraDate: true, suprafata: "60", destinatie: "Locativă", valoare: "100" }, 1);
    assert.match(t, /Alte drepturi reale: există/);
    assert.match(t, /Notări: nu există/);
    assert.match(t, /Interdicții: necunoscut/);
    assert.ok(!/\btrue\b|\bfalse\b|\bnull\b|=|\{|\}/.test(t), t);
  });
  it("stub generateFlags и reconcile", () => {
    const flags = generateFlags(
      { cadastralNo: "1", address: "a", owner_names: ["GALICI E.V.", "MODELCONS SRL"], area_act: "60,1", area_extras: "58,4", legal_basis: "Contract de vânzare-cumpărare, 2009", encumbrances: "", purchase_price: "1", seller_is_legal_entity: true },
      1,
    );
    assert.ok(flags.length >= 4);
    for (const f of flags) {
      assertClean(f.titleRo, f.code);
      assertClean(f.descriptionRo, f.code);
    }
    const stale = flags.find((x) => x.code === "NOT_ACTUALIZED")!;
    assert.match(stale.titleRo, /GALICI/);
    assert.ok(!/MODELCONS/.test(stale.titleRo));
    const o = reconcileOwnerActualization(mk(["GALICI E."]));
    assertClean(o.flags[0].titleRo, "NOT_ACTUALIZED");
    assertClean(o.flags[0].descriptionRo ?? "", "NOT_ACTUALIZED");
  });
  it("тексты LegalRule для seed", () => {
    for (const r of LEGAL_RULE_SEEDS) {
      assertClean(r.titleRo, r.code);
      assertClean(r.descriptionRo, r.code);
    }
  });
  it("SCAN_PARTIAL в route.ts", () => {
    const src = readFileSync("app/api/transactions/[id]/analyze/route.ts", "utf8");
    const m = src.match(/code: "SCAN_PARTIAL",\s*titleRo: "([^"]+)",\s*descriptionRo: "([^"]+)"/);
    assert.ok(m);
    assertClean(m![1], "SCAN_PARTIAL");
    assertClean(m![2], "SCAN_PARTIAL");
  });
});

describe("инструкция Pasul 3: этап 1", () => {
  const full = readFileSync("docs/imoghid-reference.md", "utf8");
  const start = full.indexOf("## 3.");
  const section = full.slice(start, full.indexOf("## 4.", start));
  const between = (a: string, b: string) => section.slice(section.indexOf(a), section.indexOf(b));

  it("запрет «actualizat», краткость, чистый текст, юрлица", () => {
    assert.match(section, /Nu menționa niciodată că datele sunt „actualizate”/);
    assert.match(section, /maximum 8 cuvinte/);
    assert.match(section, /fără ghilimele nepereche/);
    assert.match(section, /schimbarea administratorului \/ directorului NU este risc/);
    assert.match(section, /Persoană juridică[\s\S]{0,120}`isActualized: null`; NU genera `NOT_ACTUALIZED`/);
  });
  it("GREEN НЕ запрещён (решение юриста): NO_ENCUMBRANCE / GREEN остаётся", () => {
    assert.match(section, /`NO_ENCUMBRANCE` \/ GREEN/);
    assert.ok(!/nu genera flag(uri)? GREEN/i.test(section));
  });
  it("блок Verificare imobil без технических токенов", () => {
    const blk = between("### Date din modulul «Verificare imobil»", "Dacă tranzacția a fost creată direct");
    assert.ok(!/alteDrepturiReale|drepturiFaraDate|\binterdictii\b|\bnotari\b|= *(true|false)/.test(blk), blk);
    assert.match(blk, /„necunoscut”/);
  });
  it("1.1 / Q6: собственники по выписке; застройщик только пока выписка так показывает", () => {
    assert.match(section, /ориентируемся на выписку/);
    assert.match(section, /Если выписки в пакете нет[\s\S]{0,120}«conform contractului»/);
    assert.ok(!section.includes("показывать ОБОИХ"));
    assert.ok(!section.includes("Afișați ambii titulari"));
  });
  it("1.2 devălmășie, 1.3 PAYMENT_DECLARATION_CHECK, 1.4 поля площадей, 1.5/1.6/1.9/1.13–1.15", () => {
    assert.match(section, /regim: devălmășie/);
    assert.match(section, /NU inventa „1\/2”/);
    assert.match(section, /`PAYMENT_DECLARATION_CHECK` \/ AMBER/);
    assert.match(section, /Posibil prețul a fost achitat integral\. Confirmați achitarea integrală\./);
    assert.match(section, /`area_contract`/);
    assert.match(section, /Nu pune suprafața din\s+contract în `area_act`/);
    assert.match(section, /rezerva este probabil radiată — confirmați/);
    assert.match(section, /numărul din registrul notarial/);
    assert.match(section, /Solicitați extrasul din RBI pentru detalii/);
    assert.match(section, /`destination`/);
    assert.match(section, /drept real accesoriu/);
    assert.match(section, /nu scrie „conform registrului”/);
    assert.match(section, /Ordinea semnalelor/);
  });
  it("2.3: purchase_price в валюте договора + purchase_currency, без «în MDL»", () => {
    const pp = between("- `purchase_price`:", "- `purchase_currency`:");
    assert.ok(!/în MDL/.test(pp));
    assert.match(pp, /NU converti/);
    assert.match(pp, /DOAR cifre/);
    assert.match(section, /`purchase_currency`: moneda prețului din contract — `EUR`, `MDL` sau `USD`/);
  });
  it("коды инструкции, нужные в БД, есть в seed-legal-rules", () => {
    const codes = ["MARRIED_CONSENT_NEEDED", "MINOR_OWNER", "NO_EXTRAS_RBI", "ENCUMBRANCE_FOUND", "FUTURE_GOOD_CONTRACT_NO_HANDOVER", "MISSING_BASIS_DOC", "PAYMENT_DECLARATION_CHECK"];
    const seeded = new Set(LEGAL_RULE_SEEDS.map((r) => r.code));
    for (const c of codes) {
      assert.ok(section.includes(c), `${c} нет в инструкции`);
      assert.ok(seeded.has(c), `${c} нет в seed-legal-rules`);
    }
    assert.equal(seeded.size, LEGAL_RULE_SEEDS.length, "дубликаты кодов");
  });
  it("seed-legal-rules: только upsert с пустым update, не вызывается из build/seed", () => {
    const src = readFileSync("prisma/seed-legal-rules.ts", "utf8");
    assert.match(src, /update: \{\}/);
    assert.ok(!/deleteMany|\.delete\(|migrate/.test(src));
    assert.ok(!readFileSync("package.json", "utf8").includes("seed-legal-rules"));
    assert.ok(!readFileSync("prisma/seed.ts", "utf8").includes("seed-legal-rules"));
  });
});

describe("UI этапа 1 и логирование", () => {
  const step3 = readFileSync("app/app/_components/flow/steps/Step3Verify.tsx", "utf8");
  const step4 = readFileSync("app/app/_components/flow/steps/Step4Owners.tsx", "utf8");
  it("нет тега/бейджа «actualizat»; «date neactualizate» только при isActualized === false", () => {
    assert.ok(!/>\s*actualizat\s*</.test(step3) && !step3.includes('"actualizat"'));
    assert.ok(!step4.includes('"actualizat"'));
    assert.ok(step3.includes("o.isActualized === false"));
    assert.ok(step4.includes("owner.isActualized === false && !owner.isLegalEntity"));
  });
  it("строка переименована в «Grevări/interdicții», зелёное «Nu au fost identificate» оставлено", () => {
    assert.ok(step3.includes("Grevări/interdicții"));
    assert.ok(!step3.includes("Sarcini/Grevări"));
    assert.ok(step3.includes("Nu au fost identificate"));
    assert.ok(step3.includes('var(--green)'));
  });
  it("строка «Destinație» и подписи площадей", () => {
    assert.ok(step3.includes("Destinație"));
    assert.ok(step3.includes("din contract (proiectată)"));
    assert.ok(step3.includes("din act (finală)") && step3.includes("din extras (finală)"));
  });
  it("Step6Pay не подставляет сумму не в MDL; pret_oferta тоже", () => {
    const pay = readFileSync("app/app/_components/flow/steps/Step6Pay.tsx", "utf8");
    assert.match(pay, /\(foreignCurrency \? null : contractPrice\)/);
    const acte = readFileSync("app/app/acte/page.tsx", "utf8");
    assert.match(acte, /if \(!cur \|\| cur === "MDL"\) put\("pret_oferta"/);
  });
  it("GET транзакции и ответ analyze сортируют флаги", () => {
    assert.ok(readFileSync("app/api/transactions/[id]/route.ts", "utf8").includes("sortFlags(tx.flags)"));
    assert.ok(readFileSync("app/api/transactions/[id]/analyze/route.ts", "utf8").includes("sortFlags(flags)"));
  });
  it("хеш инструкции: 12 hex, стабильный, зависит от текста", () => {
    assert.match(instructionHash("a"), /^[0-9a-f]{12}$/);
    assert.equal(instructionHash("a"), instructionHash("a"));
    assert.notEqual(instructionHash("a"), instructionHash("b"));
    const claude = readFileSync("lib/claude.ts", "utf8");
    assert.ok(claude.includes("promptHash: instructionHash(systemPrompt)"));
    assert.ok(claude.includes("input_tokens") && claude.includes("output_tokens"));
  });
});
