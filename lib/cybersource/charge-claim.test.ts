// Идемпотентность автосписания на реальной БД: параллельные запуски для одной попытки создают
// ровно одну строку Payment (unique subscriptionId+periodStart+attemptNo) — второй получает
// duplicate и в CyberSource ничего не шлёт. Нужен PostgreSQL → включается только при DB_TESTS=1
// (локальная БД из .env), в обычном `npm test` пропускается.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { after, before, describe, it, mock } from "node:test";

const enabled = process.env.DB_TESTS === "1";

describe("claimChargeAttempt — параллельный запуск", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let claimChargeAttempt: typeof import("@/lib/cybersource/payments").claimChargeAttempt;
  let userId = "";
  let subscriptionId = "";
  const periodStart = new Date("2026-12-03T15:00:00Z");
  const email = `claim-test-${Date.now()}@vbtest.local`;

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ claimChargeAttempt } = await import("@/lib/cybersource/payments"));
    const u = await prisma.user.create({ data: { email, name: "Claim Test", passwordHash: "x" } });
    userId = u.id;
    const s = await prisma.subscription.create({
      data: { userId, kind: "PERSONAL", plan: "BASIC", currentPeriodStart: new Date("2026-11-03T15:00:00Z"), currentPeriodEnd: periodStart },
    });
    subscriptionId = s.id;
  });

  after(async () => {
    await prisma.payment.deleteMany({ where: { subscriptionId } });
    await prisma.subscription.deleteMany({ where: { id: subscriptionId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  const input = (attemptNo: number) => ({
    userId,
    payerEmail: email,
    plan: "BASIC" as const,
    subscriptionId,
    periodStart,
    attemptNo,
    amount: 300,
    customerId: "CUSTOMER_TEST",
  });

  it("5 параллельных клеймов одной попытки → 1 строка, остальные duplicate", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => claimChargeAttempt(input(1))));
    assert.equal(results.filter((r) => r.kind === "claimed").length, 1);
    assert.equal(results.filter((r) => r.kind === "duplicate").length, 4);
    assert.equal(await prisma.payment.count({ where: { subscriptionId, periodStart, attemptNo: 1 } }), 1);
    const row = await prisma.payment.findFirst({ where: { subscriptionId, attemptNo: 1 } });
    assert.equal(row?.provider, "CYBERSOURCE");
    assert.equal(row?.initiator, "MERCHANT");
    assert.equal(row?.amount, "300.00");
  });

  it("N параллельных chargeSavedCard одного ключа → транспорт CyberSource вызван ровно один раз", async () => {
    const { chargeSavedCard } = await import("@/lib/cybersource/payments");
    const ENV = ["CS_ENV", "CS_MERCHANT_ID", "CS_KEY_ID", "CS_SHARED_SECRET"] as const;
    const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    process.env.CS_ENV = "test";
    process.env.CS_MERCHANT_ID = "test_merchant";
    process.env.CS_KEY_ID = "00000000-0000-0000-0000-000000000000";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let calls = 0;
    // Подменённый транспорт: ответ «AUTHORIZED» с задержкой — параллельные вызовы успевают к клейму.
    mock.method(https, "request", ((_o: unknown, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) =>
      Object.assign(new EventEmitter(), {
        write: () => {},
        destroy: () => {},
        end: () => {
          calls++;
          setTimeout(() => {
            const res = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} as Record<string, string> });
            cb(res);
            res.emit("data", Buffer.from(JSON.stringify({ id: "TX-RACE", status: "AUTHORIZED" })));
            res.emit("end");
          }, 50);
        },
      })) as unknown as typeof https.request);
    mock.method(console, "info", () => {});
    mock.method(console, "warn", () => {});
    try {
      const N = 6;
      // Отдельный период — не пересекается со строками других тестов этого файла.
      const racePeriod = new Date("2027-01-03T15:00:00Z");
      const results = await Promise.all(Array.from({ length: N }, () => chargeSavedCard({ ...input(1), periodStart: racePeriod })));
      assert.equal(calls, 1, "в CyberSource ушёл ровно один запрос");
      assert.equal(results.filter((r) => r.kind === "sent").length, 1);
      assert.equal(results.filter((r) => r.kind === "duplicate").length, N - 1);
      assert.equal(await prisma.payment.count({ where: { subscriptionId, periodStart: racePeriod } }), 1);
    } finally {
      mock.restoreAll();
      for (const k of ENV) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it("следующая попытка (attemptNo 2) — новая строка", async () => {
    const r = await claimChargeAttempt(input(2));
    assert.equal(r.kind, "claimed");
    assert.equal(await prisma.payment.count({ where: { subscriptionId, periodStart } }), 2);
  });

  it("MIT: снимок плательщика (имя, телефон, описание), payerIp = null", async () => {
    const r = await claimChargeAttempt({ ...input(7), payerName: "Claim Test", payerPhone: "+37369000002" });
    assert.equal(r.kind, "claimed");
    const row = await prisma.payment.findFirst({ where: { subscriptionId, attemptNo: 7 } });
    assert.equal(row?.payerName, "Claim Test");
    assert.equal(row?.payerPhone, "+37369000002");
    assert.equal(row?.payerIp, null);
    assert.equal(row?.description, "Abonament ImoGhid — Plan Basic");
  });
});
