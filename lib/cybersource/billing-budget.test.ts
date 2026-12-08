// Бюджет времени runBillingCycle на реальной БД: исчерпан после первой подписки → вторая не
// начата, в результате признак остановки и число оставшихся. Сеть не используется: подписки с
// billingHold (действие «hold» — без запросов и побочных эффектов). Нужен PostgreSQL → DB_TESTS=1.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const enabled = process.env.DB_TESTS === "1";

describe("runBillingCycle: бюджет времени", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let bc: typeof import("@/lib/cybersource/billing-cycle");
  const run = Date.now();
  const userIds: string[] = [];
  const subIds: string[] = [];

  // Две подписки с очень ранним nextChargeAt (2001/2002 год): сортировка по nextChargeAt ставит их
  // первыми, limit: 2 выбирает именно их, чужие строки БД не мешают.
  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    bc = await import("@/lib/cybersource/billing-cycle");
    for (const [i, year] of [2001, 2002].entries()) {
      const u = await prisma.user.create({ data: { email: `budget-${i}-${run}@vbtest.local`, name: `Budget ${i}`, passwordHash: "x", plan: "BASIC" } });
      userIds.push(u.id);
      const s = await prisma.subscription.create({
        data: {
          userId: u.id,
          kind: "PERSONAL",
          plan: "BASIC",
          provider: "CYBERSOURCE",
          status: "ACTIVE",
          amount: "300.00",
          currency: "MDL",
          billingHold: "PRICE_CHANGED",
          currentPeriodStart: new Date(`${year}-01-01T00:00:00Z`),
          currentPeriodEnd: new Date(`${year}-02-01T00:00:00Z`),
          nextChargeAt: new Date(`${year}-01-31T00:00:00Z`),
        },
      });
      subIds.push(s.id);
    }
  });

  after(async () => {
    await prisma.subscription.deleteMany({ where: { id: { in: subIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("константа бюджета — 45 с (под maxDuration 60 с)", () => {
    assert.equal(bc.BILLING_BUDGET_MS, 45_000);
  });

  it("бюджет исчерпан после первой подписки: вторая не начата, stoppedByTime и remaining=1", async () => {
    let t = 0;
    // Часы идут на 2 с за каждый вызов: вызов 1 — старт запуска, вызов 2 — проверка перед второй
    // подпиской (первая не проверяется); прошло 2 с ≥ бюджета 1,5 с → остановка.
    const clock = () => (t += 2000);
    const r = await bc.runBillingCycleDetailed({ limit: 2, budgetMs: 1500, clock });
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].subscriptionId, subIds[0]);
    assert.equal(r.stoppedByTime, true);
    assert.equal(r.remaining, 1);
  });

  it("бюджета хватает: обе подписки обработаны, stoppedByTime=false, remaining=0", async () => {
    const r = await bc.runBillingCycleDetailed({ limit: 2, budgetMs: 60_000, clock: () => 0 });
    assert.deepEqual(r.results.map((x) => x.subscriptionId), subIds);
    assert.equal(r.stoppedByTime, false);
    assert.equal(r.remaining, 0);
  });

  it("первая подписка обрабатывается даже при нулевом бюджете (начатую не прерываем, пустой запуск не нужен)", async () => {
    const r = await bc.runBillingCycleDetailed({ limit: 2, budgetMs: 0, clock: () => 0 });
    assert.equal(r.results.length, 1);
    assert.equal(r.stoppedByTime, true);
    assert.equal(r.remaining, 1);
  });

  it("runBillingCycle по-прежнему возвращает массив результатов", async () => {
    const r = await bc.runBillingCycle({ limit: 2, clock: () => 0 });
    assert.ok(Array.isArray(r));
    assert.equal(r.length, 2);
    assert.match(r[0].result, /^hold:/);
  });
});
