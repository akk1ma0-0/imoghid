// «Оплачено, но не продлено» и сверка зависших попыток автосписания — на реальной БД.
// CyberSource не вызывается: транспорт (https.request) подменён и считает запросы; письма без SMTP
// уходят в dev-лог «[DEV] Bon electronic» — по нему считаем чеки. Все данные вымышленные.
// Нужен PostgreSQL → только при DB_TESTS=1.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import type { Subscription } from "@prisma/client";

const enabled = process.env.DB_TESTS === "1";

type Reply = { status: number; json: unknown };

describe("автосписание: оплачено, но не продлено; зависшие попытки", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let bc: typeof import("@/lib/cybersource/billing-cycle");
  let bp: typeof import("@/lib/billing-period");
  let PLAN_PRICING: typeof import("@/lib/payments").PLAN_PRICING;
  const run = Date.now();
  let seq = 0;
  const userIds: string[] = [];
  const ENV = ["CS_ENV", "CS_MERCHANT_ID", "CS_KEY_ID", "CS_SHARED_SECRET", "ZOHO_SMTP_USER", "ZOHO_SMTP_PASS"] as const;
  const savedEnv: Record<string, string | undefined> = {};

  // Подменённый транспорт CyberSource: ответ по пути запроса, счётчик запросов.
  let requests: string[] = [];
  let replyFor: (path: string) => Reply = () => ({ status: 500, json: {} });
  let receipts = 0;

  const order = () => `${run}${++seq}${Math.floor(Math.random() * 1e4)}`.slice(0, 30);
  const H = 3600 * 1000;
  const M = 60 * 1000;

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    bc = await import("@/lib/cybersource/billing-cycle");
    bp = await import("@/lib/billing-period");
    ({ PLAN_PRICING } = await import("@/lib/payments"));
    for (const k of ENV) savedEnv[k] = process.env[k];
    process.env.CS_ENV = "test";
    process.env.CS_MERCHANT_ID = "test_merchant";
    process.env.CS_KEY_ID = "00000000-0000-0000-0000-000000000000";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    delete process.env.ZOHO_SMTP_USER; // чеки — только в dev-лог, никаких писем
    delete process.env.ZOHO_SMTP_PASS;
  });

  after(async () => {
    await prisma.payment.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.subscription.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.paymentMethod.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.agency.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    for (const k of ENV) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await prisma.$disconnect();
  });

  beforeEach(() => {
    requests = [];
    receipts = 0;
    replyFor = () => ({ status: 500, json: {} });
    mock.method(https, "request", ((opts: { path: string }, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) => {
      const req = Object.assign(new EventEmitter(), {
        write: () => {},
        destroy: () => {},
        end: () => {
          requests.push(opts.path);
          const r = replyFor(opts.path);
          setImmediate(() => {
            const res = Object.assign(new EventEmitter(), { statusCode: r.status, headers: {} as Record<string, string> });
            cb(res);
            res.emit("data", Buffer.from(JSON.stringify(r.json)));
            res.emit("end");
          });
        },
      });
      return req;
    }) as unknown as typeof https.request);
    const origLog = console.log;
    mock.method(console, "log", (...a: unknown[]) => {
      if (typeof a[0] === "string" && a[0].startsWith("[DEV] Bon electronic")) receipts++;
      else origLog(...a);
    });
    for (const m of ["info", "warn", "error"] as const) mock.method(console, m, () => {});
  });

  afterEach(() => mock.restoreAll());

  const APPROVED_PAYMENT: Reply = { status: 201, json: { id: "TX-APPROVED", status: "AUTHORIZED", processorInformation: { approvalCode: "123456" } } };
  const SEARCH_APPROVED: Reply = {
    status: 201,
    json: { _embedded: { transactionSummaries: [{ id: "TX-FOUND", applicationInformation: { applications: [{ name: "ics_auth", rCode: "1" }] } }] } },
  };
  const SEARCH_EMPTY: Reply = { status: 201, json: { count: 0 } };

  // Личная подписка Basic: период [start, end), списание уже наступило.
  async function personalSub(tag: string, over: { status?: "ACTIVE" | "PAST_DUE"; failedAttempts?: number; withCard?: boolean } = {}) {
    const now = Date.now();
    const end = new Date(now - 2 * H);
    const start = new Date(end.getTime() - 30 * 24 * H);
    const u = await prisma.user.create({
      data: { email: `paidrec-${tag}-${run}@vbtest.local`, name: `Rec ${tag}`, passwordHash: "x", plan: "BASIC", planActivatedAt: start, planExpiresAt: end },
    });
    userIds.push(u.id);
    const pm = over.withCard
      ? await prisma.paymentMethod.create({ data: { userId: u.id, tmsCustomerId: `CUST-${tag}-${run}`, tmsPaymentInstrumentId: `PI-${tag}-${run}`, cardLast4: "1111", cardBrand: "Visa" } })
      : null;
    const sub = await prisma.subscription.create({
      data: {
        userId: u.id,
        kind: "PERSONAL",
        plan: "BASIC",
        provider: "CYBERSOURCE",
        status: over.status ?? "ACTIVE",
        anchorAt: start,
        amount: PLAN_PRICING.BASIC.amount.toFixed(2),
        currency: "MDL",
        currentPeriodStart: start,
        currentPeriodEnd: end,
        nextChargeAt: bp.chargeDueFor(end),
        failedAttempts: over.failedAttempts ?? 0,
        paymentMethodId: pm?.id ?? null,
      },
    });
    return { userId: u.id, sub };
  }

  async function mitPayment(sub: Subscription, over: { status: "PAID" | "PENDING" | "UNKNOWN"; attemptNo?: number; periodStart?: Date; ageMs?: number }) {
    return prisma.payment.create({
      data: {
        order: order(),
        userId: sub.userId,
        plan: sub.plan,
        amount: sub.amount ?? "0.00",
        currency: "MDL",
        purpose: sub.kind === "AGENCY" ? "AGENCY_SEATS" : "SUBSCRIPTION",
        seats: sub.kind === "AGENCY" ? sub.seats : null,
        status: over.status,
        provider: "CYBERSOURCE",
        initiator: "MERCHANT",
        subscriptionId: sub.id,
        periodStart: over.periodStart ?? sub.currentPeriodEnd,
        attemptNo: over.attemptNo ?? sub.failedAttempts + 1,
        createdAt: new Date(Date.now() - (over.ageMs ?? 0)),
      },
    });
  }

  const reload = (id: string) => prisma.subscription.findUniqueOrThrow({ where: { id } });

  async function assertExtended(sub: Subscription) {
    const s = await reload(sub.id);
    const newEnd = bp.nextPeriodEnd(sub.anchorAt ?? sub.currentPeriodStart, sub.currentPeriodEnd);
    assert.equal(s.currentPeriodStart.getTime(), sub.currentPeriodEnd.getTime());
    assert.equal(s.currentPeriodEnd.getTime(), newEnd.getTime());
    assert.equal(s.failedAttempts, 0);
    assert.equal(s.status, "ACTIVE");
    return newEnd;
  }

  it("PAID за текущий период, подписка не продлена: runBillingCycle продлевает без запросов в CS; повтор — already_extended без второго чека", async () => {
    const { userId, sub } = await personalSub("cron");
    const paid = await mitPayment(sub, { status: "PAID" });
    const stale = await bc.billingTestHooks.loadSub(sub.id); // снимок параллельного запуска до продления
    const [r1] = await bc.runBillingCycle({ subscriptionId: sub.id });
    assert.equal(r1.result, "charged");
    const newEnd = await assertExtended(sub);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(u.planExpiresAt?.getTime(), newEnd.getTime());
    assert.equal(requests.length, 0);
    assert.equal(receipts, 1);

    // Повтор со старым снимком (параллельный/устаревший запуск): без второго продления и чека.
    const r2 = await bc.billingTestHooks.applySuccess(stale, paid.id, new Date());
    assert.equal(r2, "already_extended");
    assert.equal((await reload(sub.id)).currentPeriodEnd.getTime(), newEnd.getTime());
    const [r3] = await bc.runBillingCycle({ subscriptionId: sub.id });
    assert.notEqual(r3.result, "charged");
    assert.equal(receipts, 1);
    assert.equal(requests.length, 0);
  });

  it("PAID за текущий период (PAST_DUE): chargeSubscriptionNow продлевает, запросов в CS нет", async () => {
    const { userId, sub } = await personalSub("paynow", { status: "PAST_DUE", failedAttempts: 1, withCard: true });
    await mitPayment(sub, { status: "PAID", attemptNo: 2 });
    assert.equal(await bc.chargeSubscriptionNow(sub.id), "charged");
    const newEnd = await assertExtended(sub);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).planExpiresAt?.getTime(), newEnd.getTime());
    assert.equal(requests.length, 0);
    assert.equal(receipts, 1);
  });

  it("PAID за другой период (не равен currentPeriodEnd) не продлевает подписку", async () => {
    const { sub } = await personalSub("otherperiod");
    await mitPayment(sub, { status: "PAID", periodStart: sub.currentPeriodStart });
    const [r] = await bc.runBillingCycle({ subscriptionId: sub.id });
    assert.notEqual(r.result, "charged");
    const s = await reload(sub.id);
    assert.equal(s.currentPeriodEnd.getTime(), sub.currentPeriodEnd.getTime());
    assert.equal(receipts, 0);
  });

  it("duplicate:PAID (параллельный запуск списал между проверкой и клеймом) → продление, а не «processing»", async () => {
    const { sub } = await personalSub("dup", { status: "PAST_DUE", failedAttempts: 1, withCard: true });
    await mitPayment(sub, { status: "PAID", attemptNo: 2 });
    // Окно гонки: наш запуск прочитал «PAID нет» до того, как параллельный записал PAID.
    // Делегат модели — обычное свойство клиента: подменяем его прокси, который на запрос
    // «PAID за период» отвечает «нет», остальное пропускает в настоящий делегат.
    const real = prisma.payment;
    let paidLookups = 0;
    const findFirst = (args: { where?: { status?: unknown } }) => {
      if (args?.where?.status === "PAID") {
        paidLookups++;
        return Promise.resolve(null);
      }
      return real.findFirst(args as never);
    };
    Object.defineProperty(prisma, "payment", { value: new Proxy(real, { get: (t, k) => (k === "findFirst" ? findFirst : Reflect.get(t, k)) }), configurable: true, writable: true });
    let r: string;
    try {
      r = await bc.chargeSubscriptionNow(sub.id);
    } finally {
      Object.defineProperty(prisma, "payment", { value: real, configurable: true, writable: true });
    }
    assert.equal(paidLookups, 1, "проверка PAID в шаге 0 была и ничего не нашла");
    assert.equal(r, "charged");
    await assertExtended(sub);
    assert.equal(requests.length, 0, "в CyberSource ничего не ушло");
    assert.equal(receipts, 1);
  });

  it("агентская подписка: PAID за текущий период → продление и Agency.planExpiresAt = новый конец; повтор без второго чека", async () => {
    const now = Date.now();
    const end = new Date(now - 2 * H);
    const start = new Date(end.getTime() - 30 * 24 * H);
    const u = await prisma.user.create({ data: { email: `paidrec-ag-${run}@vbtest.local`, name: "Rec Ag", passwordHash: "x", plan: "BASIC" } });
    userIds.push(u.id);
    const agency = await prisma.agency.create({ data: { ownerId: u.id, seatsPaid: 3, pricePerSeatMdl: 450, planExpiresAt: end } });
    const sub = await prisma.subscription.create({
      data: {
        userId: u.id,
        kind: "AGENCY",
        plan: "HUB",
        agencyId: agency.id,
        provider: "CYBERSOURCE",
        status: "ACTIVE",
        anchorAt: start,
        amount: "1350.00",
        currency: "MDL",
        seats: 3,
        currentPeriodStart: start,
        currentPeriodEnd: end,
        nextChargeAt: bp.chargeDueFor(end),
      },
    });
    await mitPayment(sub, { status: "PAID" });
    const [r1] = await bc.runBillingCycle({ subscriptionId: sub.id });
    assert.equal(r1.result, "charged");
    const newEnd = await assertExtended(sub);
    assert.equal((await prisma.agency.findUniqueOrThrow({ where: { id: agency.id } })).planExpiresAt?.getTime(), newEnd.getTime());
    assert.equal(requests.length, 0);
    assert.equal(receipts, 1);
    const [r2] = await bc.runBillingCycle({ subscriptionId: sub.id });
    assert.notEqual(r2.result, "charged");
    assert.equal(receipts, 1);
  });

  describe("зависший захват (PENDING/UNKNOWN)", () => {
    it("пороги: in_flight 15 мин, «не найдено» 6 ч", () => {
      assert.equal(bc.IN_FLIGHT_MS, 15 * M);
      assert.equal(bc.NOT_FOUND_GIVE_UP_MS, 6 * H);
    });

    it("PENDING моложе 15 мин → in_flight, без запроса", async () => {
      const { sub } = await personalSub("inflight");
      await mitPayment(sub, { status: "PENDING", ageMs: 5 * M });
      const [r] = await bc.runBillingCycle({ subscriptionId: sub.id });
      assert.equal(r.result, "in_flight");
      assert.equal(requests.length, 0);
    });

    it("PENDING старше 15 мин → сверка; найдено approved → продление", async () => {
      const { sub } = await personalSub("recapproved");
      const p = await mitPayment(sub, { status: "PENDING", ageMs: 20 * M });
      replyFor = (path) => (path.startsWith("/tss/v2/searches") ? SEARCH_APPROVED : { status: 500, json: {} });
      const [r] = await bc.runBillingCycle({ subscriptionId: sub.id });
      assert.equal(r.result, "charged");
      assert.deepEqual(requests, ["/tss/v2/searches"]);
      assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "PAID");
      await assertExtended(sub);
    });

    it("не найдено, моложе 6 ч → waiting_index (без новой попытки)", async () => {
      const { sub } = await personalSub("waiting");
      const p = await mitPayment(sub, { status: "UNKNOWN", ageMs: 5 * H });
      replyFor = () => SEARCH_EMPTY;
      const [r] = await bc.runBillingCycle({ subscriptionId: sub.id });
      assert.equal(r.result, "waiting_index");
      assert.deepEqual(requests, ["/tss/v2/searches"]);
      assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "UNKNOWN");
      assert.equal((await reload(sub.id)).failedAttempts, 0);
    });

    it("не найдено, старше 6 ч → FAILED и следующая попытка (attemptNo 2) по расписанию", async () => {
      const { sub } = await personalSub("giveup", { withCard: true });
      const p = await mitPayment(sub, { status: "UNKNOWN", ageMs: 7 * H });
      replyFor = () => SEARCH_EMPTY;
      const [r] = await bc.runBillingCycle({ subscriptionId: sub.id });
      assert.equal(r.result, "soft_failed_retry_scheduled");
      assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status, "FAILED");
      const s = await reload(sub.id);
      assert.equal(s.failedAttempts, 1);
      assert.equal(s.status, "PAST_DUE");
      assert.equal(s.nextChargeAt?.getTime(), bp.attemptDueAt(sub.currentPeriodEnd, 2)?.getTime());

      // Следующая попытка: новая строка attemptNo 2, ровно один запрос оплаты.
      requests = [];
      replyFor = (path) => (path.startsWith("/pts/v2/payments") ? APPROVED_PAYMENT : { status: 500, json: {} });
      const later = new Date(Math.max(Date.now(), (s.nextChargeAt?.getTime() ?? 0) + 1000));
      const [r2] = await bc.runBillingCycle({ subscriptionId: sub.id, now: later });
      assert.equal(r2.result, "charged");
      assert.deepEqual(requests, ["/pts/v2/payments"]);
      const second = await prisma.payment.findFirstOrThrow({ where: { subscriptionId: sub.id, attemptNo: 2 } });
      assert.equal(second.status, "PAID");
    });
  });
});
