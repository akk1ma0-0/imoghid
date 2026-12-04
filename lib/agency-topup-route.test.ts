// Докупка мест агентства — только CyberSource, не за переключателем. Нужен PostgreSQL (DB_TESTS=1).
import assert from "node:assert/strict";
import { after, before, afterEach, describe, it } from "node:test";

import { TOPUP_UNAVAILABLE_MSG } from "@/lib/agency-topup-message";

const enabled = process.env.DB_TESTS === "1";

const KEYS = ["PAYMENT_PROVIDER", "CS_BETA_ONLY", "CS_BETA_EMAILS"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});
const ENVS: Array<Record<string, string | undefined>> = [
  {},
  { PAYMENT_PROVIDER: "victoriabank" },
  { PAYMENT_PROVIDER: "cybersource" },
  { PAYMENT_PROVIDER: "cybersource", CS_BETA_ONLY: "true", CS_BETA_EMAILS: "someone-else@x.md" },
  { PAYMENT_PROVIDER: "victoriabank", CS_BETA_ONLY: "true" },
];
const setEnv = (e: Record<string, string | undefined>) => {
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(e)) if (v !== undefined) process.env[k] = v;
};

describe("сообщение о недоступной докупке", () => {
  it("румынский текст с обращением в поддержку", () => {
    assert.match(TOPUP_UNAVAILABLE_MSG, /nu este disponibilă/);
    assert.match(TOPUP_UNAVAILABLE_MSG, /suportul: info@biseeth\.md/);
  });
});

describe("докупка мест: только CyberSource, без зависимости от переключателя", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let agencyPurchaseRoute: typeof import("@/lib/agency-purchase-route").agencyPurchaseRoute;
  let resolvePaymentIntent: typeof import("@/lib/payment-intent").resolvePaymentIntent;
  const run = Date.now();
  const ids = { csOwner: "", plainOwner: "", noAgency: "" };

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ agencyPurchaseRoute } = await import("@/lib/agency-purchase-route"));
    ({ resolvePaymentIntent } = await import("@/lib/payment-intent"));
    const mk = async (tag: string) => (await prisma.user.create({ data: { email: `topup-${tag}-${run}@vbtest.local`, name: tag, passwordHash: "x", plan: "BASIC" } })).id;
    ids.csOwner = await mk("cs");
    ids.plainOwner = await mk("plain");
    ids.noAgency = await mk("none");
    const start = new Date(Date.now() - 5 * 864e5);
    const end = new Date(Date.now() + 25 * 864e5);
    const csAgency = await prisma.agency.create({ data: { ownerId: ids.csOwner, seatsPaid: 3, pricePerSeatMdl: 450, planExpiresAt: end } });
    await prisma.subscription.create({
      data: {
        userId: ids.csOwner, kind: "AGENCY", plan: "HUB", agencyId: csAgency.id, status: "ACTIVE", provider: "CYBERSOURCE",
        anchorAt: start, amount: "1350.00", currency: "MDL", seats: 3, currentPeriodStart: start, currentPeriodEnd: end,
        nextChargeAt: new Date(end.getTime() - 864e5),
      },
    });
    // «Старое тестовое» агентство: агентство есть, подписки CyberSource нет.
    await prisma.agency.create({ data: { ownerId: ids.plainOwner, seatsPaid: 3, pricePerSeatMdl: 450, planExpiresAt: end } });
  });

  after(async () => {
    const all = Object.values(ids);
    await prisma.payment.deleteMany({ where: { userId: { in: all } } });
    await prisma.subscription.deleteMany({ where: { userId: { in: all } } });
    await prisma.agency.deleteMany({ where: { ownerId: { in: all } } });
    await prisma.user.deleteMany({ where: { id: { in: all } } });
    await prisma.$disconnect();
  });

  it("с подпиской агентства CyberSource → topup при любых PAYMENT_PROVIDER / CS_BETA_ONLY", async () => {
    for (const e of ENVS) {
      setEnv(e);
      assert.equal(await agencyPurchaseRoute(ids.csOwner), "topup", JSON.stringify(e));
      const r = await resolvePaymentIntent(ids.csOwner, { purpose: "AGENCY_TOPUP", seats: 1 });
      assert.equal(r.ok, true, JSON.stringify(e));
      if (r.ok) {
        assert.equal(r.intent.purpose, "AGENCY_TOPUP");
        assert.ok(r.intent.topup);
      }
    }
  });

  it("агентство без подписки CyberSource → unavailable, intent отказывает, платёж не создаётся", async () => {
    for (const e of ENVS) {
      setEnv(e);
      assert.equal(await agencyPurchaseRoute(ids.plainOwner), "unavailable", JSON.stringify(e));
      const topup = await resolvePaymentIntent(ids.plainOwner, { purpose: "AGENCY_TOPUP", seats: 1 });
      assert.equal(topup.ok, false);
      const seats = await resolvePaymentIntent(ids.plainOwner, { purpose: "AGENCY_SEATS", seats: 1 });
      assert.equal(seats.ok, false);
      if (!seats.ok) assert.equal(seats.message, TOPUP_UNAVAILABLE_MSG);
    }
    assert.equal(await prisma.payment.count({ where: { userId: ids.plainOwner } }), 0);
  });

  it("нет агентства → new (первая покупка, провайдер — по переключателю)", async () => {
    for (const e of ENVS) {
      setEnv(e);
      assert.equal(await agencyPurchaseRoute(ids.noAgency), "new");
    }
  });
});
