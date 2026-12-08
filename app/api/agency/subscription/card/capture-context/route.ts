import { NextResponse } from "next/server";

import { verifyRecaptchaRequest } from "@/lib/recaptcha";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/transaction-auth";
import { generateOrder, paymentCurrency } from "@/lib/payments";
import { consentMeta } from "@/lib/http-meta";
import { payerSnapshot } from "@/lib/payer-snapshot";
import { paymentDescription } from "@/lib/payment-description";
import { RECURRING_CONSENT_VERSION } from "@/lib/recurring-consent";
import { agencyNextChargeAmount, findOwnAgencySubscription } from "@/lib/agency-subscription-service";
import { cooldownLeftMs } from "@/lib/subscription-rules";
import { buildBillTo } from "@/lib/cybersource/bill-to";
import { createCaptureContext } from "@/lib/cybersource/checkout";

// POST /api/agency/subscription/card/capture-context { agreedToRecurring, consentVersion }
// Смена карты агентской подписки: проверка новой карты на 0.00 (как у личной подписки);
// завершение — общий /api/subscription/card/complete. Согласие — на сумму следующего списания
// (с учётом запланированного уменьшения), иначе биллинг остановил бы списание.
const COOLDOWN_MS = 20_000;

export async function POST(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const captchaBlock = await verifyRecaptchaRequest(request, body);
  if (captchaBlock) return captchaBlock;
  if (!body || body.agreedToRecurring !== true) {
    return NextResponse.json({ error: "Bifați acordul pentru plata lunară automată." }, { status: 400 });
  }
  if (body.consentVersion !== RECURRING_CONSENT_VERSION) {
    return NextResponse.json({ error: "Textul acordului s-a actualizat. Reîncărcați pagina." }, { status: 409 });
  }
  const sub = await findOwnAgencySubscription(sess.userId);
  if (!sub) return NextResponse.json({ error: "Agenția nu are un abonament cu reînnoire automată." }, { status: 404 });
  const last = await prisma.payment.findFirst({
    where: { subscriptionId: sub.id, purpose: "CARD_VERIFICATION" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (cooldownLeftMs(last?.createdAt ?? null, COOLDOWN_MS, new Date()) > 0) {
    return NextResponse.json({ error: "Încercați din nou peste câteva secunde." }, { status: 429 });
  }
  const recurringAmount = await agencyNextChargeAmount(sub);
  if (!recurringAmount) return NextResponse.json({ error: "Abonamentul nu poate fi actualizat acum. Contactați-ne." }, { status: 409 });
  const currency = sub.currency ?? paymentCurrency();
  const user = await prisma.user.findUnique({ where: { id: sess.userId }, select: { email: true, name: true, phone: true } });

  const payment = await prisma.payment.create({
    data: {
      order: generateOrder(),
      userId: sess.userId,
      payerEmail: user?.email ?? null,
      ...payerSnapshot({
        user: user ?? { name: null, phone: null },
        request,
        description: paymentDescription({ plan: "HUB", cardVerification: true }),
      }),
      plan: "HUB",
      amount: "0.00",
      currency,
      purpose: "CARD_VERIFICATION",
      provider: "CYBERSOURCE",
      initiator: "CUSTOMER",
      subscriptionId: sub.id,
    },
    select: { id: true, order: true },
  });
  const meta = consentMeta(request);
  await prisma.recurringConsent.create({
    data: { userId: sess.userId, paymentId: payment.id, textVersion: RECURRING_CONSENT_VERSION, amount: recurringAmount, currency, ip: meta.ip, userAgent: meta.userAgent },
  });

  const cc = await createCaptureContext({ amount: "0.00", currency, referenceCode: payment.order, type: "AUTH", billTo: buildBillTo({ name: user?.name ?? null, email: user?.email ?? null, phone: user?.phone ?? null }) });
  if (!cc.ok) {
    await prisma.payment.update({ where: { id: payment.id }, data: { status: "FAILED", declineReason: `CAPTURE_CONTEXT_${cc.httpStatus}`.slice(0, 120) } });
    return NextResponse.json({ error: "Actualizarea cardului nu poate fi inițiată acum. Încercați mai târziu." }, { status: 502 });
  }
  return NextResponse.json({
    paymentId: payment.id,
    captureContext: cc.captureContext,
    clientLibrary: cc.clientLibrary,
    clientLibraryIntegrity: cc.clientLibraryIntegrity,
    amount: recurringAmount,
    currency,
  });
}
