import type { PaymentPurpose, SubscriptionPlan, UsageFeature } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { isPayablePlan, minAmountError, PLAN_PRICING } from "@/lib/payments";
import { AGENCY_MIN_SEATS, AGENCY_SEAT_FEE_MDL, overageFeeMdl, SINGLE_ACCESS_FEE_MDL } from "@/lib/plan-limits";
import { isOverageFeature } from "@/lib/one-time-payments";
import { paymentDescription } from "@/lib/payment-description";
import { personalPlanPurchaseBlock } from "@/lib/agency";
import { TOPUP_UNAVAILABLE_MSG } from "@/lib/agency-topup-message";
import { checkAgencyTopup } from "@/lib/agency-subscription-service";

// Что покупает пользователь и за сколько — только сервер решает сумму. Правила те же, что в
// vb-initiate / vb-agency-initiate (сами VB-роуты не меняются). Для CyberSource: платежи с
// автопродлением (подписка Basic/Pro, НОВОЕ агентство, докупка мест AGENCY_TOPUP) и разовые
// платежи без сохранения карты (SINGLE_ACCESS).
export type PaymentIntent = {
  purpose: Extract<PaymentPurpose, "SUBSCRIPTION" | "AGENCY_SEATS" | "AGENCY_TOPUP" | "SINGLE_ACCESS" | "OVERAGE">;
  // Разовый платёж («O accesare», sobre-limit): одна галочка, без автосписания, карта не сохраняется.
  oneTime?: true;
  overageFeature?: UsageFeature; // только OVERAGE
  plan: SubscriptionPlan;
  seats: number | null;
  ownerTakesSeat: boolean;
  amount: number; // MDL — к оплате сейчас
  description: string;
  // Только AGENCY_TOPUP: подписка, к которой докупаются места, и согласие на новую месячную сумму.
  topup?: { subscriptionId: string; newSeats: number; monthlyAmount: string; paidUntil: Date };
};

export type IntentResult = { ok: true; intent: PaymentIntent } | { ok: false; status: number; message: string };

type IntentInput = { purpose?: unknown; plan?: unknown; seats?: unknown; takeOwnerSeat?: unknown; feature?: unknown };

// Единственный выход: любой успешный интент проходит проверку минимальной суммы платежа (10 MDL,
// требование банка) — новая ветка не может её обойти. Меньше минимума → 400 по-румынски.
export async function resolvePaymentIntent(userId: string, input: IntentInput): Promise<IntentResult> {
  const r = await resolveIntent(userId, input);
  if (!r.ok) return r;
  const minErr = minAmountError(r.intent.amount);
  return minErr ? { ok: false, status: 400, message: minErr } : r;
}

async function resolveIntent(userId: string, input: IntentInput): Promise<IntentResult> {
  if (input.purpose === "SUBSCRIPTION") {
    if (!isPayablePlan(input.plan)) return { ok: false, status: 400, message: "Plan invalid." };
    const block = await personalPlanPurchaseBlock(userId);
    if (block) return { ok: false, status: 409, message: block };
    return {
      ok: true,
      intent: {
        purpose: "SUBSCRIPTION",
        plan: input.plan,
        seats: null,
        ownerTakesSeat: false,
        amount: PLAN_PRICING[input.plan].amount,
        description: `Abonament ImoGhid ${PLAN_PRICING[input.plan].label}`,
      },
    };
  }
  if (input.purpose === "AGENCY_SEATS") {
    const seats = Number(input.seats);
    const existing = await prisma.agency.findUnique({ where: { ownerId: userId }, select: { id: true } });
    if (existing) {
      return { ok: false, status: 409, message: TOPUP_UNAVAILABLE_MSG };
    }
    if (!Number.isInteger(seats) || seats < AGENCY_MIN_SEATS) {
      return { ok: false, status: 400, message: `Un pachet HUB/Agenție începe de la ${AGENCY_MIN_SEATS} locuri.` };
    }
    return {
      ok: true,
      intent: {
        purpose: "AGENCY_SEATS",
        plan: "HUB",
        seats,
        ownerTakesSeat: input.takeOwnerSeat === true || input.takeOwnerSeat === "true",
        amount: seats * AGENCY_SEAT_FEE_MDL,
        description: `HUB/Agenție — ${seats} locuri (ImoGhid)`,
      },
    };
  }
  if (input.purpose === "AGENCY_TOPUP") {
    const t = await checkAgencyTopup(userId, Number(input.seats));
    if (!t.ok) return { ok: false, status: t.status, message: t.message };
    return {
      ok: true,
      intent: {
        purpose: "AGENCY_TOPUP",
        plan: "HUB",
        seats: t.seatsToAdd,
        ownerTakesSeat: false,
        amount: Number(t.amountNow),
        description: `HUB/Agenție — ${t.seatsToAdd} ${t.seatsToAdd === 1 ? "loc nou" : "locuri noi"} (ImoGhid)`,
        topup: { subscriptionId: t.subscriptionId, newSeats: t.newSeats, monthlyAmount: t.monthlyAmount, paidUntil: t.paidUntil },
      },
    };
  }
  if (input.purpose === "SINGLE_ACCESS") {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { plan: true } });
    if (!user) return { ok: false, status: 404, message: "Utilizator negăsit." };
    const plan = user.plan ?? "BASIC"; // Payment.plan non-null; для «O accesare» — справочно
    return {
      ok: true,
      intent: {
        purpose: "SINGLE_ACCESS",
        oneTime: true,
        plan,
        seats: null,
        ownerTakesSeat: false,
        amount: SINGLE_ACCESS_FEE_MDL,
        description: paymentDescription({ plan, purpose: "SINGLE_ACCESS" }),
      },
    };
  }
  if (input.purpose === "OVERAGE") {
    if (!isOverageFeature(input.feature)) return { ok: false, status: 400, message: "Funcție invalidă pentru supra-limit." };
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { plan: true } });
    if (!user) return { ok: false, status: 404, message: "Utilizator negăsit." };
    // Сумма — от плана и функции (сервер); null → доплаты нет (Pro cadastru безлимит, нет плана).
    const fee = overageFeeMdl(user.plan, input.feature);
    if (fee == null || !user.plan) {
      return { ok: false, status: 400, message: "Doplata sobre-limit nu este disponibilă pentru această funcție/plan." };
    }
    return {
      ok: true,
      intent: {
        purpose: "OVERAGE",
        oneTime: true,
        plan: user.plan,
        seats: null,
        ownerTakesSeat: false,
        amount: fee,
        overageFeature: input.feature,
        description: paymentDescription({ plan: user.plan, purpose: "OVERAGE", overageFeature: input.feature }),
      },
    };
  }
  return { ok: false, status: 400, message: "Tip de plată invalid." };
}
