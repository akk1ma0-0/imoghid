import { NextResponse } from "next/server";

import { requireSession } from "@/lib/transaction-auth";
import { isDemoRequest } from "@/lib/demo-guard";
import { runSearch } from "@/lib/geo/search-run";

// GET /api/geo/search?q=<adresă> — поиск адреса → кандидаты { adresă, număr cadastral al terenului }
// (открытые данные geodata.gov.md). Доступ — любому авторизованному пользователю (это поиск ДО
// платной проверки RBI; сам поиск лимит проверок не расходует). Лимиты: 10/мин и 100/сутки на
// пользователя (lib/geo/quota.ts), общий ограничитель geodata и кэш — как у гео-блоков.
// Текст запроса и пользователь в логи не попадают. Проверку RBI поиск НЕ запускает.
export const maxDuration = 25;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;

  if (await isDemoRequest()) {
    return NextResponse.json({ status: "unavailable", demo: true, sourceDate: null, consultedAt: new Date().toISOString() });
  }

  const q = new URL(request.url).searchParams.get("q") ?? "";
  const r = await runSearch(sess.userId, q);
  return NextResponse.json(r.body, { status: r.http });
}
