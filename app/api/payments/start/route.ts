import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/transaction-auth";
import { isCyberSourceEnabledFor } from "@/lib/payment-provider";
import { hasOwnCsSubscription } from "@/lib/plan-change-service";
import { agencyPurchaseRoute } from "@/lib/agency-purchase-route";
import { POST as vbInitiate } from "@/app/api/payments/vb-initiate/route";
import { POST as vbAgencyInitiate } from "@/app/api/payments/vb-agency-initiate/route";
import { POST as vbSingleAccessInitiate } from "@/app/api/payments/vb-single-access-initiate/route";
import { POST as vbOverageInitiate } from "@/app/api/payments/vb-overage-initiate/route";

// POST /api/payments/start — единая точка входа кнопок оплаты подписки, мест агентства, «O accesare» и sobre-limit.
//   purpose=SUBSCRIPTION (plan) | AGENCY_SEATS (seats, takeOwnerSeat) | SINGLE_ACCESS | OVERAGE (feature) + agreedToTerms.
// CyberSource (PAYMENT_PROVIDER=cybersource; при CS_BETA_ONLY=true — только ADMIN и CS_BETA_EMAILS) →
// 303 на /app/checkout. Иначе — прежний поток VictoriaBank: форма передаётся как есть в
// существующие обработчики vb-initiate / vb-agency-initiate (их код не меняется).
// Докупка мест к существующему агентству — ТОЛЬКО CyberSource и не за переключателем: есть агентская
// подписка CyberSource → /app/checkout (purpose AGENCY_TOPUP, пропорция остатка периода); нет →
// /app/agency?topup=unavailable (сообщение + поддержка), VictoriaBank не используется.
export async function POST(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Cerere invalidă." }, { status: 400 });
  const purpose = String(form.get("purpose") ?? "");
  if (purpose !== "SUBSCRIPTION" && purpose !== "AGENCY_SEATS" && purpose !== "SINGLE_ACCESS" && purpose !== "OVERAGE") {
    return NextResponse.json({ error: "Tip de plată invalid." }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: sess.userId }, select: { email: true, role: true } });
  if (!user) return NextResponse.json({ error: "Utilizator negăsit." }, { status: 404 });

  let cyberSource = isCyberSourceEnabledFor(user);
  // Личная подписка CyberSource уже есть → смена плана только через CyberSource (страница оплаты:
  // Basic → Pro — оплата с заменой подписки; Pro → Basic / тот же план — пояснение). Иначе оплата
  // через VictoriaBank создала бы второй план поверх подписки, которая продолжает списываться.
  if (purpose === "SUBSCRIPTION" && !cyberSource && (await hasOwnCsSubscription(sess.userId))) cyberSource = true;
  let checkoutPurpose: string = purpose;
  if (purpose === "AGENCY_SEATS") {
    const route = await agencyPurchaseRoute(sess.userId);
    // Агентство есть, подписки CyberSource нет → докупка недоступна: без VictoriaBank и без платежа.
    if (route === "unavailable") return NextResponse.redirect(new URL("/app/agency?topup=unavailable", request.url), 303);
    // Докупка — всегда CyberSource, независимо от PAYMENT_PROVIDER и CS_BETA_ONLY.
    if (route === "topup") {
      cyberSource = true;
      checkoutPurpose = "AGENCY_TOPUP";
    }
  }

  // «O accesare»: разовый платёж. CS включён → страница оплаты без сохранения карты; иначе — прежний VB.
  // Доплата sobre-limit (OVERAGE, поле feature) — так же.
  if (purpose === "SINGLE_ACCESS" || purpose === "OVERAGE") {
    cyberSource = isCyberSourceEnabledFor(user);
  }

  if (cyberSource) {
    const q = new URLSearchParams({ purpose: checkoutPurpose });
    for (const k of ["plan", "seats", "takeOwnerSeat", "feature"]) {
      const v = form.get(k);
      if (typeof v === "string" && v) q.set(k, v);
    }
    return NextResponse.redirect(new URL(`/app/checkout?${q.toString()}`, request.url), 303);
  }

  // Прежний поток: тот же метод, заголовки (Accept — для HTML-ответа об ошибке) и поля формы.
  const headers = new Headers(request.headers);
  headers.delete("content-type"); // новый boundary выставит FormData
  headers.delete("content-length");
  form.delete("purpose");
  const forwarded = new Request(request.url, { method: "POST", headers, body: form });
  if (purpose === "SINGLE_ACCESS") return vbSingleAccessInitiate(forwarded);
  if (purpose === "OVERAGE") return vbOverageInitiate(forwarded);
  return purpose === "SUBSCRIPTION" ? vbInitiate(forwarded) : vbAgencyInitiate(forwarded);
}
