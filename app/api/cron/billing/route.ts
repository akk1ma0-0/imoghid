import { NextResponse } from "next/server";
import crypto from "node:crypto";

import { billingEnabled, runBillingCycleDetailed } from "@/lib/cybersource/billing-cycle";

// GET /api/cron/billing — цикл автосписаний CyberSource (Authorization: Bearer <CRON_SECRET>).
// В vercel.json НЕ добавлен (лимит Hobby — 2 cron-задачи): ежедневно цикл вызывается из
// check-expired-plans. Роут — для ручного запуска / будущего отдельного расписания.
// Без CS_BILLING_ENABLED=true ничего не списывает.
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const dynamic = "force-dynamic";
// Vercel Hobby без Fluid compute: максимум 60 с (бюджет биллинга внутри — BILLING_BUDGET_MS, 45 с).
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!authorized(request)) return new NextResponse("Unauthorized", { status: 401 });
  if (!billingEnabled()) return NextResponse.json({ ok: true, skipped: "CS_BILLING_ENABLED is off" });
  const { results, stoppedByTime, remaining } = await runBillingCycleDetailed();
  return NextResponse.json({ ok: true, processed: results.length, stoppedByTime, remaining, results });
}
