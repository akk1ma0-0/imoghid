// Разовые платежи CyberSource («O accesare»): без токена карты, без подписки; доступ — только после
// подтверждённой оплаты. Сеть не используется (CyberSource не вызывается). Часть тестов — на БД
// (DB_TESTS=1), остальные — чистые.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { captureContextBody } from "@/lib/cybersource/checkout";
import type { TxnFacts } from "@/lib/cybersource/cit-validation";
import { isOneTimePurpose, isOverageFeature } from "@/lib/one-time-payments";
import { csOneTimeConsentError } from "@/lib/service-consent";
import { SERVICE_CONSENT_VERSION } from "@/lib/recurring-consent";

describe("captureContextBody — storeCard", () => {
  const base = { amount: "30.00", currency: "MDL", referenceCode: "ORD1" };
  it("storeCard:false → в completeMandate нет tms (токен карты не создаётся)", () => {
    const body = captureContextBody({ ...base, storeCard: false }, ["https://imoghid.md"]) as { completeMandate: Record<string, unknown> };
    assert.equal("tms" in body.completeMandate, false);
    assert.equal(JSON.stringify(body).includes("tokenCreate"), false);
    assert.equal(body.completeMandate.type, "CAPTURE");
    assert.equal(body.completeMandate.consumerAuthentication, "3DS");
  });
  it("по умолчанию и storeCard:true → токены customer + paymentInstrument (подписка, смена карты)", () => {
    for (const a of [base, { ...base, storeCard: true }]) {
      const body = captureContextBody(a, ["https://imoghid.md"]) as { completeMandate: { tms: { tokenCreate: boolean; tokenTypes: string[] } } };
      assert.deepEqual(body.completeMandate.tms, { tokenCreate: true, tokenTypes: ["customer", "paymentInstrument"] });
    }
  });
});

describe("разовый платёж: согласие и тип", () => {
  it("isOneTimePurpose: только SINGLE_ACCESS", () => {
    assert.equal(isOneTimePurpose("SINGLE_ACCESS"), true);
    assert.equal(isOneTimePurpose("OVERAGE"), true);
    for (const p of ["SUBSCRIPTION", "AGENCY_SEATS", "AGENCY_TOPUP", "CARD_VERIFICATION", undefined, 1]) assert.equal(isOneTimePurpose(p), false);
  });
  it("isOverageFeature: только DOSAR_ANALYSIS и CADASTRU_CHECK", () => {
    assert.equal(isOverageFeature("DOSAR_ANALYSIS"), true);
    assert.equal(isOverageFeature("CADASTRU_CHECK"), true);
    for (const f of ["CREATOR_HUB", "OBIECTE_CREATE", "", undefined]) assert.equal(isOverageFeature(f), false);
  });
  it("одна галочка: нужны agreedToTerms и актуальная версия; agreedToRecurring не требуется", () => {
    assert.equal(csOneTimeConsentError({ agreedToTerms: true, serviceConsentVersion: SERVICE_CONSENT_VERSION }), null);
    assert.equal(csOneTimeConsentError({ agreedToTerms: false, serviceConsentVersion: SERVICE_CONSENT_VERSION })?.status, 400);
    assert.equal(csOneTimeConsentError({ serviceConsentVersion: SERVICE_CONSENT_VERSION })?.status, 400);
    assert.equal(csOneTimeConsentError({ agreedToTerms: true, serviceConsentVersion: "old" })?.status, 409);
    assert.equal(csOneTimeConsentError({ agreedToTerms: true })?.status, 409);
  });
});

const enabled = process.env.DB_TESTS === "1";

describe("SINGLE_ACCESS через CyberSource (БД)", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let recordCitSuccess: typeof import("@/lib/cybersource/cit").recordCitSuccess;
  let completeCitPayment: typeof import("@/lib/cybersource/cit").completeCitPayment;
  let fulfillPaidPayment: typeof import("@/lib/billing").fulfillPaidPayment;
  const run = Date.now();
  const email = `onetime-test-${run}@vbtest.local`;
  let userId = "";
  let n = 0;

  const facts = (over: Partial<TxnFacts> = {}): TxnFacts => ({
    id: `TXN_OT_${run}`,
    isPayment: true,
    referenceCode: null,
    amount: "30.00",
    currency: "MDL",
    outcome: "approved",
    customerId: null,
    paymentInstrumentId: null,
    networkTransactionId: `NTI_${run}`,
    approvalCode: "654321",
    rrn: "633014917854",
    processorCode: "00",
    cardLast4: "1111",
    cardBrand: "VISA",
    expMonth: 12,
    expYear: 2030,
    ...over,
  });

  async function newPayment(extra: Record<string, unknown> = {}) {
    const p = await prisma.payment.create({
      data: {
        order: `${run}${++n}${Math.floor(Math.random() * 1e5)}`,
        userId,
        payerEmail: email,
        payerName: "Onetime Test",
        payerPhone: "+37369000000",
        payerIp: "203.0.113.7",
        description: "O accesare — acces unic (1 verificare + 1 dosar + 1 obiect)",
        plan: "BASIC",
        amount: "30.00",
        currency: "MDL",
        purpose: "SINGLE_ACCESS",
        provider: "CYBERSOURCE",
        initiator: "CUSTOMER",
        ...extra,
      },
    });
    await prisma.recurringConsent.create({ data: { userId, paymentId: p.id, textVersion: "ONE_TIME", serviceTextVersion: SERVICE_CONSENT_VERSION, amount: "30.00", currency: "MDL" } });
    return p;
  }
  const grants = () => prisma.singleAccessGrant.count({ where: { userId } });

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ recordCitSuccess, completeCitPayment } = await import("@/lib/cybersource/cit"));
    ({ fulfillPaidPayment } = await import("@/lib/billing"));
    userId = (await prisma.user.create({ data: { email, name: "Onetime Test", passwordHash: "x" } })).id;
  });

  after(async () => {
    const payments = await prisma.payment.findMany({ where: { userId }, select: { id: true } });
    await prisma.singleAccessGrant.deleteMany({ where: { userId } });
    await prisma.recurringConsent.deleteMany({ where: { userId } });
    await prisma.paymentOperation.deleteMany({ where: { paymentId: { in: payments.map((p) => p.id) } } });
    await prisma.payment.deleteMany({ where: { userId } });
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.paymentMethod.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("resolvePaymentIntent(SINGLE_ACCESS): 30 MDL, oneTime, без плана — справочно BASIC", async () => {
    const { resolvePaymentIntent } = await import("@/lib/payment-intent");
    const r = await resolvePaymentIntent(userId, { purpose: "SINGLE_ACCESS" });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.intent.purpose, "SINGLE_ACCESS");
      assert.equal(r.intent.oneTime, true);
      assert.equal(r.intent.amount, 30);
      assert.equal(r.intent.plan, "BASIC");
      assert.equal(r.intent.topup, undefined);
    }
  });

  it("resolvePaymentIntent(OVERAGE): сумма от плана и функции, oneTime; без плана / без доплаты / чужая функция → отказ", async () => {
    const { resolvePaymentIntent } = await import("@/lib/payment-intent");
    const noPlan = await resolvePaymentIntent(userId, { purpose: "OVERAGE", feature: "DOSAR_ANALYSIS" });
    assert.equal(noPlan.ok, false);
    await prisma.user.update({ where: { id: userId }, data: { plan: "BASIC" } });
    const r = await resolvePaymentIntent(userId, { purpose: "OVERAGE", feature: "DOSAR_ANALYSIS" });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.intent.purpose, "OVERAGE");
      assert.equal(r.intent.oneTime, true);
      assert.equal(r.intent.amount, 15);
      assert.equal(r.intent.overageFeature, "DOSAR_ANALYSIS");
      assert.match(r.intent.description, /^Supra-limit/);
    }
    assert.equal((await resolvePaymentIntent(userId, { purpose: "OVERAGE", feature: "CREATOR_HUB" })).ok, false);
    await prisma.user.update({ where: { id: userId }, data: { plan: "PRO" } });
    assert.equal((await resolvePaymentIntent(userId, { purpose: "OVERAGE", feature: "CADASTRU_CHECK" })).ok, false); // Pro cadastru безлимит
    await prisma.user.update({ where: { id: userId }, data: { plan: null } });
  });

  it("OVERAGE после подъёма до 10 MDL: Basic cadastru 10, HUB dosar 10, HUB cadastru — доплаты нет (безлимит)", async () => {
    const { resolvePaymentIntent } = await import("@/lib/payment-intent");
    const amountOf = async (feature: string) => {
      const r = await resolvePaymentIntent(userId, { purpose: "OVERAGE", feature });
      return r.ok ? r.intent.amount : r.status;
    };
    await prisma.user.update({ where: { id: userId }, data: { plan: "BASIC" } });
    assert.equal(await amountOf("CADASTRU_CHECK"), 10);
    await prisma.user.update({ where: { id: userId }, data: { plan: "HUB" } });
    assert.equal(await amountOf("DOSAR_ANALYSIS"), 10);
    assert.equal(await amountOf("CADASTRU_CHECK"), 400); // HUB cadastru безлимит — доплаты нет
    await prisma.user.update({ where: { id: userId }, data: { plan: null } });
  });

  it("интент меньше 10 MDL → отказ 400 «Suma minimă de plată este 10 MDL.» (единый выход resolvePaymentIntent)", async () => {
    const { resolvePaymentIntent } = await import("@/lib/payment-intent");
    const { OVER_LIMIT_FEE_MDL } = await import("@/lib/plan-limits");
    const saved = OVER_LIMIT_FEE_MDL.BASIC.CADASTRU_CHECK;
    OVER_LIMIT_FEE_MDL.BASIC.CADASTRU_CHECK = 5; // как было до 2026-12-08
    try {
      await prisma.user.update({ where: { id: userId }, data: { plan: "BASIC" } });
      const r = await resolvePaymentIntent(userId, { purpose: "OVERAGE", feature: "CADASTRU_CHECK" });
      assert.deepEqual(r, { ok: false, status: 400, message: "Suma minimă de plată este 10 MDL." });
    } finally {
      OVER_LIMIT_FEE_MDL.BASIC.CADASTRU_CHECK = saved;
      await prisma.user.update({ where: { id: userId }, data: { plan: null } });
    }
  });

  it("PENDING: платёж создан, оплаты нет → грантов нет", async () => {
    const p = await newPayment();
    assert.equal(p.status, "PENDING");
    assert.equal(await grants(), 0);
  });

  it("оплата подтверждена: данные транзакции записаны, 3 гранта, ни подписки, ни токена; RRN и payer-поля на месте", async () => {
    const p = await newPayment();
    const now = new Date();
    const rec = await recordCitSuccess(p.id, facts({ id: `TXN_OK_${run}`, customerId: "CUST_X", paymentInstrumentId: "PI_X" }), now);
    assert.equal(rec.subscriptionId, null);
    // даже если бы токен пришёл, подписка и карта не создаются
    assert.equal(await prisma.subscription.count({ where: { userId } }), 0);
    assert.equal(await prisma.paymentMethod.count({ where: { userId } }), 0);
    const fresh = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    await fulfillPaidPayment({ ...fresh, userId }, rec.periodStart, "[test]", { periodEnd: rec.periodEnd });
    const paid = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(paid.status, "PAID");
    assert.equal(paid.rrn, "633014917854");
    assert.equal(paid.approval, "654321");
    assert.equal(paid.cardLast4, "1111");
    assert.equal(paid.payerName, "Onetime Test");
    assert.equal(paid.payerPhone, "+37369000000");
    assert.equal(paid.payerIp, "203.0.113.7");
    assert.match(paid.description ?? "", /^O accesare/);
    assert.equal(await grants(), 3);
    // план не активирован
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).planActivatedAt, null);

    // Двойной complete: уже PAID → already_paid, без обращения к CyberSource и без новых грантов.
    const again = await completeCitPayment({ paymentId: p.id, actorUserId: userId });
    assert.deepEqual(again, { status: "already_paid" });
    assert.deepEqual(await completeCitPayment({ paymentId: p.id, actorUserId: userId }), { status: "already_paid" });
    assert.equal(await grants(), 3);
  });

  it("повторный recordCitSuccess того же платежа ничего не дублирует", async () => {
    const before = await prisma.paymentMethod.count({ where: { userId } });
    const p = await newPayment();
    await recordCitSuccess(p.id, facts({ id: `TXN_R1_${run}` }), new Date());
    await recordCitSuccess(p.id, facts({ id: `TXN_R1_${run}` }), new Date());
    assert.equal(await prisma.paymentMethod.count({ where: { userId } }), before);
    assert.equal(await prisma.subscription.count({ where: { userId } }), 0);
  });

  it("отказ банка (FAILED): complete → failed, грантов не прибавилось", async () => {
    const before = await grants();
    const p = await newPayment({ status: "FAILED", declineReason: "DECLINED" });
    const r = await completeCitPayment({ paymentId: p.id, actorUserId: userId });
    assert.equal(r.status, "failed");
    assert.equal(await grants(), before);
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "FAILED");
  });

  it("UNKNOWN, который уже обрабатывает другой вызов (клейм) → processing, грантов нет", async () => {
    const before = await grants();
    const p = await newPayment({ status: "UNKNOWN", completionStartedAt: new Date() });
    assert.deepEqual(await completeCitPayment({ paymentId: p.id, actorUserId: userId }), { status: "processing" });
    assert.equal(await grants(), before);
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "UNKNOWN");
  });

  it("чужой платёж → not_found", async () => {
    const p = await newPayment();
    assert.deepEqual(await completeCitPayment({ paymentId: p.id, actorUserId: "someone-else" }), { status: "not_found" });
  });
});

describe("OVERAGE через CyberSource (БД)", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let recordCitSuccess: typeof import("@/lib/cybersource/cit").recordCitSuccess;
  let completeCitPayment: typeof import("@/lib/cybersource/cit").completeCitPayment;
  let fulfillPaidPayment: typeof import("@/lib/billing").fulfillPaidPayment;
  const run = Date.now();
  const email = `overage-test-${run}@vbtest.local`;
  let userId = "";
  let n = 0;
  const facts = (): TxnFacts => ({
    id: `TXN_OV_${run}`, isPayment: true, referenceCode: null, amount: "15.00", currency: "MDL", outcome: "approved",
    customerId: null, paymentInstrumentId: null, networkTransactionId: `NTI_OV_${run}`, approvalCode: "111222",
    rrn: "633014917999", processorCode: "00", cardLast4: "4444", cardBrand: "MASTERCARD", expMonth: null, expYear: null,
  });
  async function newPayment(extra: Record<string, unknown> = {}) {
    const p = await prisma.payment.create({
      data: {
        order: `${run}${++n}${Math.floor(Math.random() * 1e5)}`, userId, payerEmail: email, payerName: "Overage Test", payerPhone: "+37369111111",
        payerIp: "203.0.113.8", description: "Supra-limit — examinarea dosarului (Plan Basic)", plan: "BASIC", amount: "15.00", currency: "MDL",
        purpose: "OVERAGE", overageFeature: "DOSAR_ANALYSIS", provider: "CYBERSOURCE", initiator: "CUSTOMER", ...extra,
      },
    });
    await prisma.recurringConsent.create({ data: { userId, paymentId: p.id, textVersion: "ONE_TIME", serviceTextVersion: SERVICE_CONSENT_VERSION, amount: "15.00", currency: "MDL" } });
    return p;
  }
  // «Грант» sobre-limit = оплаченный и не потраченный Payment (lib/usage.ts).
  const openGrants = () => prisma.payment.count({ where: { userId, purpose: "OVERAGE", status: "PAID", overageConsumedAt: null } });

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ recordCitSuccess, completeCitPayment } = await import("@/lib/cybersource/cit"));
    ({ fulfillPaidPayment } = await import("@/lib/billing"));
    userId = (await prisma.user.create({ data: { email, name: "Overage Test", passwordHash: "x", plan: "BASIC" } })).id;
  });
  after(async () => {
    const payments = await prisma.payment.findMany({ where: { userId }, select: { id: true } });
    await prisma.recurringConsent.deleteMany({ where: { userId } });
    await prisma.paymentOperation.deleteMany({ where: { paymentId: { in: payments.map((p) => p.id) } } });
    await prisma.payment.deleteMany({ where: { userId } });
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.paymentMethod.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("PENDING → доступа нет; после подтверждения PAID — один неиспользованный грант, план и подписки не тронуты", async () => {
    const p = await newPayment();
    assert.equal(await openGrants(), 0);
    const now = new Date();
    const rec = await recordCitSuccess(p.id, facts(), now);
    assert.equal(rec.subscriptionId, null);
    assert.equal(await openGrants(), 0); // данные транзакции записаны, но PAID ещё нет
    const fresh = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    await fulfillPaidPayment({ ...fresh, userId }, rec.periodStart, "[test]", { periodEnd: rec.periodEnd });
    const paid = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(paid.status, "PAID");
    assert.equal(paid.rrn, "633014917999");
    assert.equal(paid.approval, "111222");
    assert.equal(paid.cardLast4, "4444");
    assert.equal(paid.payerName, "Overage Test");
    assert.equal(paid.payerIp, "203.0.113.8");
    assert.equal(paid.overageFeature, "DOSAR_ANALYSIS");
    assert.equal(await openGrants(), 1);
    assert.equal(await prisma.subscription.count({ where: { userId } }), 0);
    assert.equal(await prisma.paymentMethod.count({ where: { userId } }), 0);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(u.plan, "BASIC");
    assert.equal(u.planActivatedAt, null);
    // двойной complete — already_paid, грант один
    assert.deepEqual(await completeCitPayment({ paymentId: p.id, actorUserId: userId }), { status: "already_paid" });
    assert.deepEqual(await completeCitPayment({ paymentId: p.id, actorUserId: userId }), { status: "already_paid" });
    assert.equal(await openGrants(), 1);
  });

  it("отказ (FAILED) и UNKNOWN с клеймом → гранта нет", async () => {
    const before = await openGrants();
    const failed = await newPayment({ status: "FAILED", declineReason: "DECLINED" });
    assert.equal((await completeCitPayment({ paymentId: failed.id, actorUserId: userId })).status, "failed");
    const unknown = await newPayment({ status: "UNKNOWN", completionStartedAt: new Date() });
    assert.deepEqual(await completeCitPayment({ paymentId: unknown.id, actorUserId: userId }), { status: "processing" });
    await newPayment(); // PENDING
    assert.equal(await openGrants(), before);
  });
});
