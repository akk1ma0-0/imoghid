// Минимальная сумма платежа 10 MDL (требование банка): общая константа, тарифы, докупка, договорная
// цена места агентства, capture context Unified Checkout (0 < сумма < 10 — нет; 0.00 AUTH — да),
// способы оплаты в UC, VB-роуты и роуты CyberSource проверяют сумму до создания платежа.
// Сеть и БД не нужны.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { assertMinAmount, MIN_AMOUNT_MDL, MIN_AMOUNT_MESSAGE, MinAmountError, minAmountError, PLAN_PRICING } from "@/lib/payments";
import { AGENCY_MIN_SEATS, AGENCY_SEAT_FEE_MDL, OVER_LIMIT_FEE_MDL, SINGLE_ACCESS_FEE_MDL } from "@/lib/plan-limits";
import { agencyPriceError, MIN_SEAT_PRICE_MDL, prorateTopup, TOPUP_MIN_MDL } from "@/lib/agency-subscription-rules";
import { captureContextAmountError, captureContextBody, createCaptureContext } from "@/lib/cybersource/checkout";

const read = (p: string) => readFileSync(p, "utf8");

describe("минимальная сумма платежа", () => {
  it("10 MDL; текст отказа на румынском", () => {
    assert.equal(MIN_AMOUNT_MDL, 10);
    assert.equal(MIN_AMOUNT_MESSAGE, "Suma minimă de plată este 10 MDL.");
  });
  it("assertMinAmount: 10 и больше — да; меньше 10, 0, отрицательная, NaN — MinAmountError", () => {
    for (const ok of [10, 10.01, 30, 1350]) assert.doesNotThrow(() => assertMinAmount(ok, "MDL"), String(ok));
    for (const bad of [9.99, 5, 0.01, 0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => assertMinAmount(bad, "MDL"), MinAmountError, String(bad));
    }
  });
  it("minAmountError: null или текст для ответа 400; другая валюта — только положительность", () => {
    assert.equal(minAmountError(10, "MDL"), null);
    assert.equal(minAmountError(5, "MDL"), MIN_AMOUNT_MESSAGE);
    assert.equal(minAmountError(5, "EUR"), null);
    assert.equal(minAmountError(0, "EUR"), MIN_AMOUNT_MESSAGE);
  });
});

describe("тарифы не меньше минимума", () => {
  it("подписки, O accesare, место агентства, все доплаты сверх лимита ≥ 10 MDL", () => {
    assert.ok(PLAN_PRICING.BASIC.amount >= MIN_AMOUNT_MDL && PLAN_PRICING.PRO.amount >= MIN_AMOUNT_MDL);
    assert.ok(SINGLE_ACCESS_FEE_MDL >= MIN_AMOUNT_MDL);
    assert.ok(AGENCY_SEAT_FEE_MDL * AGENCY_MIN_SEATS >= MIN_AMOUNT_MDL);
    for (const [plan, fees] of Object.entries(OVER_LIMIT_FEE_MDL)) {
      for (const [feature, fee] of Object.entries(fees)) {
        if (typeof fee === "number") assert.ok(fee >= MIN_AMOUNT_MDL, `${plan}.${feature} = ${fee}`);
      }
    }
  });
  it("доплаты: Basic cadastru и HUB dosar — 10 MDL (были 5)", () => {
    assert.equal(OVER_LIMIT_FEE_MDL.BASIC.CADASTRU_CHECK, 10);
    assert.equal(OVER_LIMIT_FEE_MDL.HUB.DOSAR_ANALYSIS, 10);
    assert.equal(OVER_LIMIT_FEE_MDL.BASIC.DOSAR_ANALYSIS, 15);
    assert.equal(OVER_LIMIT_FEE_MDL.PRO.DOSAR_ANALYSIS, 10);
  });
  it("докупка мест: минимум — общая константа; последний день периода → 10.00", () => {
    assert.equal(TOPUP_MIN_MDL, MIN_AMOUNT_MDL);
    const start = new Date("2026-12-01T00:00:00Z");
    const end = new Date("2026-12-31T00:00:00Z");
    assert.equal(prorateTopup({ seatsToAdd: 1, pricePerSeatMdl: 4, periodStart: start, periodEnd: end, now: new Date("2026-12-30T12:00:00Z") }), "10.00");
  });
});

describe("договорная цена места агентства (админ)", () => {
  it("цена ≥ 4 MDL: при минимуме 3 места сумма не меньше 10", () => {
    assert.equal(MIN_SEAT_PRICE_MDL, 4);
    assert.equal(agencyPriceError(3, 4), null);
    assert.equal(agencyPriceError(3, 450), null);
  });
  it("сумма меньше 10, цена < 4 (даже при многих местах — места можно сократить до 3), дробная, отрицательная → отказ", () => {
    for (const [seats, price] of [[3, 3], [3, 0], [10, 1], [3, 4.5], [3, -1]] as const) {
      const e = agencyPriceError(seats, price);
      assert.ok(e && /cel puțin 4 MDL/.test(e) && /10 MDL/.test(e), `${seats}×${price}: ${e}`);
    }
  });
  it("роут админа вызывает agencyPriceError до записи агентства", () => {
    const s = read("app/api/admin/agency/route.ts");
    const i = s.indexOf("agencyPriceError(seatsPaid, pricePerSeatMdl)");
    assert.ok(i > 0);
    assert.ok(i < s.indexOf("prisma.agency.upsert"));
  });
});

describe("Unified Checkout: сумма сессии и способы оплаты", () => {
  it("0 < сумма < 10 — сессия не создаётся; 10 и больше — да", () => {
    assert.equal(captureContextAmountError({ amount: "5.00", currency: "MDL" }), "AMOUNT_BELOW_MIN");
    assert.equal(captureContextAmountError({ amount: "9.99", currency: "MDL" }), "AMOUNT_BELOW_MIN");
    assert.equal(captureContextAmountError({ amount: "10.00", currency: "MDL" }), null);
    assert.equal(captureContextAmountError({ amount: "300.00", currency: "MDL", type: "CAPTURE" }), null);
  });
  it("0.00 — только проверка карты (AUTH); продажа на 0.00 и мусор — нет", () => {
    assert.equal(captureContextAmountError({ amount: "0.00", currency: "MDL", type: "AUTH" }), null);
    assert.equal(captureContextAmountError({ amount: "0.00", currency: "MDL" }), "ZERO_AMOUNT_NOT_AUTH");
    for (const a of ["abc", "5", "-10.00", ""]) assert.equal(captureContextAmountError({ amount: a, currency: "MDL" }), "AMOUNT_INVALID", a);
  });
  it("createCaptureContext: 5.00 → отказ до сети; 0.00 AUTH проходит проверку суммы (дальше — настройка origin)", async () => {
    const saved = { o: process.env.CS_UC_TARGET_ORIGINS, e: process.env.VERCEL_ENV, b: process.env.VERCEL_BRANCH_URL };
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      throw new Error("network must not be used");
    }) as typeof fetch;
    delete process.env.CS_UC_TARGET_ORIGINS;
    delete process.env.VERCEL_ENV;
    delete process.env.VERCEL_BRANCH_URL;
    try {
      const low = await createCaptureContext({ amount: "5.00", currency: "MDL", referenceCode: "ORD-MIN" });
      assert.deepEqual(low, { ok: false, httpStatus: 0, reason: "AMOUNT_BELOW_MIN" });
      const auth = await createCaptureContext({ amount: "0.00", currency: "MDL", referenceCode: "ORD-AV", type: "AUTH" });
      assert.deepEqual(auth, { ok: false, httpStatus: 0, reason: "CS_UC_TARGET_ORIGINS not set" }); // сумма принята
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = realFetch;
      for (const [k, v] of [["CS_UC_TARGET_ORIGINS", saved.o], ["VERCEL_ENV", saved.e], ["VERCEL_BRANCH_URL", saved.b]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
  it("способы оплаты: только ввод карты (без Apple Pay, Google Pay, Click to Pay)", () => {
    for (const storeCard of [true, false]) {
      const body = captureContextBody({ amount: "30.00", currency: "MDL", referenceCode: "ORD1", storeCard }, ["https://imoghid.md"]) as { allowedPaymentTypes: string[]; allowedCardNetworks: string[] };
      assert.deepEqual(body.allowedPaymentTypes, ["PANENTRY"]);
      assert.deepEqual(body.allowedCardNetworks, ["VISA", "MASTERCARD"]);
    }
  });
});

describe("роуты проверяют сумму до создания платежа", () => {
  it("все четыре VB-роута: minAmountError → отказ раньше formatAmount, Payment и согласия", () => {
    for (const r of ["vb-initiate", "vb-agency-initiate", "vb-single-access-initiate", "vb-overage-initiate"]) {
      const s = read(`app/api/payments/${r}/route.ts`);
      const check = s.indexOf("minAmountError(");
      assert.ok(check > 0, r);
      assert.match(s, /if \(minErr\) return/, r);
      for (const later of ["formatAmount(", "prisma.payment.create", "recordOneTimeConsent("]) {
        const i = s.indexOf(later, s.indexOf("export async function POST"));
        assert.ok(i > check, `${r}: ${later} раньше проверки суммы`);
      }
    }
  });
  it("vb-overage-initiate: сумма — доплата плана, проверенная на минимум", () => {
    const s = read("app/api/payments/vb-overage-initiate/route.ts");
    assert.match(s, /const minErr = minAmountError\(fee\);/);
    assert.match(s, /const amount = formatAmount\(fee\);/);
  });
  it("CyberSource: capture-context проверяет сумму до Payment; интент — на единственном выходе", () => {
    const s = read("app/api/payments/cs/capture-context/route.ts");
    const check = s.indexOf("minAmountError(intent.amount");
    assert.ok(check > 0 && check < s.indexOf("prisma.payment.create"));
    const pi = read("lib/payment-intent.ts");
    assert.match(pi, /const minErr = minAmountError\(r\.intent\.amount\);/);
  });
  it("lib/cybersource/payments.ts использует общую константу, своей копии нет", () => {
    const s = read("lib/cybersource/payments.ts");
    assert.doesNotMatch(s, /MIN_AMOUNT_MDL\s*=/);
    assert.match(s, /assertMinAmount/);
  });
});
