import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/transaction-auth";
import { checkServiceConsent, recordOneTimeConsent } from "@/lib/service-consent";
import { generateOrder, minAmountError } from "@/lib/payments";
import { payerSnapshot } from "@/lib/payer-snapshot";
import { paymentDescription } from "@/lib/payment-description";
import { AGENCY_SEAT_FEE_MDL, AGENCY_MIN_SEATS } from "@/lib/plan-limits";
import { TOPUP_UNAVAILABLE_MSG } from "@/lib/agency-topup-message";
import { buildPaymentFormHtml, formatAmount, vbConfig } from "@/lib/vb-egateway";

// POST /api/payments/vb-agency-initiate { seats } — покупка мест HUB/Agenție (450 MDL/место).
// Только новое агентство: минимум 3 места по дефолтной цене (докупка — только CyberSource, здесь 409).
// Сумма считается ТОЛЬКО на сервере.
// Создаёт Payment(purpose=AGENCY_SEATS, seats); само агентство создаёт/продлевает callback.
export async function POST(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;

  const c = vbConfig();
  const hasKey = process.env.MERCHANT_PRIVATE_KEY_PATH || process.env.MERCHANT_PRIVATE_KEY;
  if (!c.terminal || !c.merchant || !hasKey) {
    return NextResponse.json(
      { error: "Plățile nu sunt configurate (lipsesc credențialele VictoriaBank)." },
      { status: 503 },
    );
  }

  const form = await request.formData().catch(() => null);
  const seats = form ? Number(form.get("seats")) : NaN;

  // Докупка мест к существующему агентству через VictoriaBank больше не поддерживается: она идёт
  // только через CyberSource (AGENCY_TOPUP). Этот роут — только для нового агентства.
  const existing = await prisma.agency.findUnique({ where: { ownerId: sess.userId }, select: { id: true } });
  if (existing) return NextResponse.json({ error: TOPUP_UNAVAILABLE_MSG }, { status: 409 });
  if (!Number.isInteger(seats) || seats < AGENCY_MIN_SEATS) {
    return NextResponse.json({ error: `Un pachet HUB/Agenție începe de la ${AGENCY_MIN_SEATS} locuri.` }, { status: 400 });
  }

  // Владелец отметил «беру место себе» → callback создаст self-membership + plan=HUB.
  const ownerTakesSeat = form ? String(form.get("takeOwnerSeat") ?? "") === "true" : false;

  // Согласие с условиями оплаты/возврата — обязательно (SIP), как и у остальных платежей.
  const consent = checkServiceConsent(form);
  if (!consent.ok) return consent.response;

  const user = await prisma.user.findUnique({
    where: { id: sess.userId },
    select: { email: true, name: true, phone: true },
  });
  if (!user) return NextResponse.json({ error: "Utilizator negăsit." }, { status: 404 });

  const minErr = minAmountError(seats * AGENCY_SEAT_FEE_MDL); // минимум 10 MDL (требование банка)
  if (minErr) return NextResponse.json({ error: minErr }, { status: 400 });
  const amount = formatAmount(seats * AGENCY_SEAT_FEE_MDL);

  // Уникальный ORDER (одна повторная попытка на коллизию). purpose=AGENCY_SEATS + seats.
  // plan=HUB — справочно (это оплата тарифа HUB); активацию/создание агентства делает callback.
  let order = generateOrder();
  let paymentId = "";
  for (let i = 0; i < 2; i++) {
    try {
      const created = await prisma.payment.create({
        data: {
          order,
          userId: sess.userId,
          payerEmail: user.email, // снимок для хранения операции после удаления аккаунта
          ...payerSnapshot({ user, request, description: paymentDescription({ plan: "HUB", purpose: "AGENCY_SEATS", seats }) }),
          plan: "HUB",
          amount,
          currency: c.currency,
          purpose: "AGENCY_SEATS",
          seats,
          ownerTakesSeat,
        },
      });
      paymentId = created.id;
      break;
    } catch {
      if (i === 1) {
        return NextResponse.json({ error: "Eroare la inițierea plății." }, { status: 500 });
      }
      order = generateOrder();
    }
  }

  await recordOneTimeConsent({ request, userId: sess.userId, paymentId, amount, currency: c.currency });

  const origin = new URL(request.url).origin;
  const html = buildPaymentFormHtml({
    order,
    amount,
    desc: `HUB/Agenție — ${seats} locuri (ImoGhid)`,
    email: user.email,
    backref: `${origin}/payment-result`,
  });

  return new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
