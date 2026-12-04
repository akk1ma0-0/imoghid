import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { recordAdminAction } from "@/lib/audit";
import { csConfig, CsConfigError } from "@/lib/cybersource/client";
import { runBillingCycleDetailed } from "@/lib/cybersource/billing-cycle";

// POST /api/admin/cs-billing-run { subscriptionId?, forceNow? } — принудительный запуск цикла
// автосписаний. Только ADMIN и только тестовая среда CyberSource (CS_ENV=test); флаг
// CS_BILLING_ENABLED здесь не нужен. forceNow (с subscriptionId) ставит nextChargeAt = сейчас —
// списание за следующий период выполнится в этом же запуске (сценарии приёмки банка).
export const dynamic = "force-dynamic";
// Vercel Hobby без Fluid compute: максимум 60 с (бюджет биллинга внутри — BILLING_BUDGET_MS, 45 с).
export const maxDuration = 60;

export async function POST(request: Request) {
  const guard = await requireAdmin();
  if ("response" in guard) return guard.response;
  try {
    if (csConfig().env !== "test") {
      return NextResponse.json({ error: "Disponibil doar în mediul de test CyberSource." }, { status: 403 });
    }
  } catch (e) {
    if (e instanceof CsConfigError) return NextResponse.json({ error: "CyberSource nu este configurat." }, { status: 503 });
    throw e;
  }
  const body = (await request.json().catch(() => ({}))) as { subscriptionId?: unknown; forceNow?: unknown };
  const subscriptionId = typeof body.subscriptionId === "string" ? body.subscriptionId : undefined;
  await recordAdminAction({ actorId: guard.userId, action: "CS_BILLING_RUN", meta: { forceNow: body.forceNow === true, single: !!subscriptionId } });
  if (body.forceNow === true) {
    if (!subscriptionId) return NextResponse.json({ error: "forceNow cere subscriptionId." }, { status: 400 });
    const upd = await prisma.subscription.updateMany({
      where: { id: subscriptionId, provider: "CYBERSOURCE", status: { in: ["ACTIVE", "PAST_DUE"] } },
      data: { nextChargeAt: new Date() },
    });
    if (upd.count === 0) return NextResponse.json({ error: "Abonament activ CyberSource negăsit." }, { status: 404 });
  }
  const { results, stoppedByTime, remaining } = await runBillingCycleDetailed({ subscriptionId });
  return NextResponse.json({ ok: true, stoppedByTime, remaining, results });
}
