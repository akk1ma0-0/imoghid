import { NextResponse } from "next/server";

import { verifyRecaptchaRequest } from "@/lib/recaptcha";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/transaction-auth";
import { generateOrder, minAmountError, paymentCurrency } from "@/lib/payments";
import { clientIp } from "@/lib/http-meta";
import { payerSnapshot } from "@/lib/payer-snapshot";
import { paymentDescription } from "@/lib/payment-description";
import { isCyberSourceEnabledFor } from "@/lib/payment-provider";
import { resolvePaymentIntent } from "@/lib/payment-intent";
import { isOneTimePurpose } from "@/lib/one-time-payments";
import { AGENCY_TOPUP_CONSENT_VERSION, ONE_TIME_CONSENT_VERSION, RECURRING_CONSENT_VERSION, SERVICE_CONSENT_VERSION } from "@/lib/recurring-consent";
import { csConsentError, csOneTimeConsentError } from "@/lib/service-consent";
import { hasOwnAgencyCsSubscription } from "@/lib/agency-subscription-service";
import { buildBillTo } from "@/lib/cybersource/bill-to";
import { createCaptureContext } from "@/lib/cybersource/checkout";
import { checkPersonalCheckout, hasOwnCsSubscription } from "@/lib/plan-change-service";

// POST /api/payments/cs/capture-context
//   { purpose, plan?, seats?, takeOwnerSeat?, agreedToTerms, agreedToRecurring, consentVersion, serviceConsentVersion }
// → { paymentId, captureContext, clientLibrary, clientLibraryIntegrity, amount, currency }.
// Создаёт Payment (PENDING, CYBERSOURCE, CUSTOMER, payerEmail) и запись согласия (версия текста,
// сумма, ip, user-agent), затем capture context Unified Checkout. Сумма — только сервер.
export async function POST(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;

  const user = await prisma.user.findUnique({ where: { id: sess.userId }, select: { email: true, name: true, phone: true, role: true } });
  if (!user) return NextResponse.json({ error: "Utilizator negăsit." }, { status: 404 });
  // Владелец подписки CyberSource (личной или агентской) может сменить план / докупить места и вне
  // бета-списка (иначе кнопка вела бы в тупик).
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Cerere invalidă." }, { status: 400 });
  const captchaBlock = await verifyRecaptchaRequest(request, body);
  if (captchaBlock) return captchaBlock;
  // Разовые платежи (O accesare, sobre-limit): без подписок и сохранения карты — открыты тем же
  // переключателем, что и первая оплата подписки.
  const oneTime = isOneTimePurpose(body.purpose);
  if (oneTime) {
    if (!isCyberSourceEnabledFor(user)) return NextResponse.json({ error: "Plata cu cardul nu este disponibilă." }, { status: 403 });
  } else if (!isCyberSourceEnabledFor(user) && !(await hasOwnCsSubscription(sess.userId)) && !(await hasOwnAgencyCsSubscription(sess.userId))) {
    return NextResponse.json({ error: "Plata cu cardul salvat nu este disponibilă." }, { status: 403 });
  }

  // Подписки: обе галочки + версии текстов. Разовые: только единая галочка оплаты (serviceConsentVersion).
  const expectedVersion = oneTime ? ONE_TIME_CONSENT_VERSION : body.purpose === "AGENCY_TOPUP" ? AGENCY_TOPUP_CONSENT_VERSION : RECURRING_CONSENT_VERSION;
  const consentErr = oneTime ? csOneTimeConsentError(body) : csConsentError(body, expectedVersion);
  if (consentErr) return NextResponse.json({ error: consentErr.error }, { status: consentErr.status });

  const resolved = await resolvePaymentIntent(sess.userId, body);
  if (!resolved.ok) return NextResponse.json({ error: resolved.message }, { status: resolved.status });
  const { intent } = resolved;

  // Одна активная подписка на тип. Личная: Basic → Pro — эта оплата заменит текущую подписку
  // (Payment.replacesSubscriptionId, замена — в cit.ts после успеха); тот же план или понижение —
  // отказ (понижение идёт без оплаты, со следующего периода). Агентская — по-прежнему одна.
  let replacesSubscriptionId: string | null = null;
  if (intent.purpose === "SUBSCRIPTION") {
    const pc = await checkPersonalCheckout(sess.userId, intent.plan);
    if (!pc.ok) return NextResponse.json({ error: pc.message }, { status: pc.status });
    replacesSubscriptionId = pc.replacesSubscriptionId;
  } else if (intent.purpose === "AGENCY_SEATS") {
    const active = await prisma.subscription.findFirst({
      where: { userId: sess.userId, kind: "AGENCY", status: { in: ["ACTIVE", "PAST_DUE"] } },
      select: { id: true },
    });
    if (active) return NextResponse.json({ error: "Aveți deja un abonament cu reînnoire automată." }, { status: 409 });
  }

  // Докупка мест: оплата сейчас — пропорция, согласие — на новую месячную сумму; платёж сразу
  // привязан к подписке (выдача мест — в cit.ts, биллинг ждёт её исхода).
  const currency = paymentCurrency();
  // Оплата (сумма > 0) — не меньше 10 MDL (требование банка). Проверка карты на 0.00 идёт другими
  // роутами (subscription/card) и здесь не встречается.
  const minErr = minAmountError(intent.amount, currency);
  if (minErr) return NextResponse.json({ error: minErr }, { status: 400 });
  const amount = intent.amount.toFixed(2);
  const consentAmount = intent.topup ? intent.topup.monthlyAmount : amount;
  // Сумма докупки считается по дням — на границе суток могла измениться после показа страницы.
  // Клиент дал согласие на показанную сумму, поэтому при расхождении просим обновить страницу.
  if (intent.topup && typeof body.expectedAmount === "string" && body.expectedAmount !== amount) {
    return NextResponse.json({ error: "Suma de plată s-a actualizat. Reîncărcați pagina." }, { status: 409 });
  }
  const payment = await prisma.payment.create({
    data: {
      order: generateOrder(),
      userId: sess.userId,
      payerEmail: user.email,
      ...payerSnapshot({
        user,
        request,
        description: paymentDescription({ plan: intent.plan, purpose: intent.purpose, seats: intent.seats, overageFeature: intent.overageFeature }),
      }),
      plan: intent.plan,
      amount,
      currency,
      purpose: intent.purpose,
      seats: intent.seats,
      overageFeature: intent.overageFeature ?? null,
      ownerTakesSeat: intent.ownerTakesSeat,
      provider: "CYBERSOURCE",
      initiator: "CUSTOMER",
      replacesSubscriptionId,
      subscriptionId: intent.topup?.subscriptionId ?? null,
    },
    select: { id: true, order: true },
  });
  await prisma.recurringConsent.create({
    data: {
      userId: sess.userId,
      paymentId: payment.id,
      textVersion: expectedVersion,
      serviceTextVersion: SERVICE_CONSENT_VERSION,
      amount: consentAmount,
      currency,
      ip: clientIp(request),
      userAgent: (request.headers.get("user-agent") ?? "").slice(0, 500) || null,
    },
  });

  // Разовый платёж — без токенов TMS: карта не сохраняется, MIT/подписки нет.
  const cc = await createCaptureContext({ amount, currency, referenceCode: payment.order, storeCard: !intent.oneTime, billTo: buildBillTo(user) });
  if (!cc.ok) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: "FAILED", declineReason: `CAPTURE_CONTEXT_${cc.httpStatus}${cc.reason ? `_${cc.reason}` : ""}`.slice(0, 120) },
    });
    return NextResponse.json({ error: "Plata nu poate fi inițiată acum. Încercați mai târziu." }, { status: 502 });
  }
  return NextResponse.json({
    paymentId: payment.id,
    captureContext: cc.captureContext,
    clientLibrary: cc.clientLibrary,
    clientLibraryIntegrity: cc.clientLibraryIntegrity,
    amount,
    currency,
  });
}
