import { NextResponse } from "next/server";
import crypto from "node:crypto";

import { prisma } from "@/lib/prisma";
import { currentPeriod } from "@/lib/plan-limits";
import { CAD_CHECK_RETENTION_MONTHS } from "@/lib/cadastru-config";
import { purgeAuditJournals } from "@/lib/audit-purge";
import { purgeGeoCache } from "@/lib/geo/cache";
import { purgeGeoQuota } from "@/lib/geo/quota";

// GET /api/cron/reset-usage — ежедневный сброс истёкших счётчиков использования (Vercel Cron).
// Периоды у пользователей индивидуальны (откатной месяц от planActivatedAt), поэтому сброс —
// по каждой записи UsageCounter с periodEnd <= now: обнуляем count и сдвигаем период на текущий.
// Подстраховка: consumeUsage/getUsage и так само-сбрасывают при истёкшем периоде — cron лишь
// поддерживает таблицу в актуальном состоянии.
//
// Защита: Authorization: Bearer <CRON_SECRET> (как в check-expired-plans).
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const now = new Date();
  const stale = await prisma.usageCounter.findMany({
    where: { periodEnd: { lte: now } },
    select: {
      id: true,
      user: { select: { planActivatedAt: true, createdAt: true } },
    },
  });

  let reset = 0;
  for (const c of stale) {
    const anchor = c.user.planActivatedAt ?? c.user.createdAt;
    const { start, end } = currentPeriod(anchor, now);
    await prisma.usageCounter.update({
      where: { id: c.id },
      data: { count: 0, periodStart: start, periodEnd: end },
    });
    reset++;
  }

  // Очистка журнала кадастровых проверок: строки старше срока хранения (12 мес.).
  // Отдельный try — сбой очистки не должен ломать сброс счётчиков.
  let purgedChecks = 0;
  try {
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - CAD_CHECK_RETENTION_MONTHS);
    purgedChecks = (await prisma.cadastruCheck.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;
  } catch (e) {
    console.error("[cron] reset-usage: cadastru_checks purge failed", e instanceof Error ? e.message : e);
  }

  // Журналы аудита (audit_events, usage_events) старше 12 мес. — каждая таблица в своём try внутри.
  let purgedAudit: Record<string, number> = {};
  try {
    purgedAudit = await purgeAuditJournals(now);
  } catch (e) {
    console.error("[cron] reset-usage: audit purge failed", e instanceof Error ? e.message : e);
  }

  // Кэш гео-блоков (geo_cache): строки, истёкшие больше 7 дней назад. Отдельный try.
  let purgedGeo = 0;
  try {
    purgedGeo = await purgeGeoCache(now);
  } catch (e) {
    console.error("[cron] reset-usage: geo cache purge failed", e instanceof Error ? e.message : e);
  }

  // Суточные счётчики поиска/карты (geo_user_quota): дни старше двух суток. Отдельный try.
  let purgedQuota = 0;
  try {
    purgedQuota = await purgeGeoQuota(now);
  } catch (e) {
    console.error("[cron] reset-usage: geo quota purge failed", e instanceof Error ? e.message : e);
  }

  console.log(
    `[cron] reset-usage: reset ${reset} expired usage counter(s), purged ${purgedChecks} old cadastru check(s), audit ${JSON.stringify(purgedAudit)}, geo cache ${purgedGeo}, geo quota ${purgedQuota}`,
  );
  return NextResponse.json({ ok: true, reset, purgedChecks, purgedAudit, purgedGeo, purgedQuota, at: now.toISOString() });
}
