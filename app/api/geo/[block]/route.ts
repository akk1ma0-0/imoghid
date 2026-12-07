import { NextResponse } from "next/server";

import { requireSession } from "@/lib/transaction-auth";
import { isDemoRequest } from "@/lib/demo-guard";
import { cadKeys } from "@/lib/geo/cad-key";
import { isGeoBlock } from "@/lib/geo/blocks-meta";
import { isBlockEnabled } from "@/lib/geo/enabled-blocks";
import { hasRecentCheck, userRateOk } from "@/lib/geo/access";
import { geoLogLine, runGeoBlock } from "@/lib/geo/run";
import { newTiming, serverTiming, summarize, withTiming } from "@/lib/geo/timing";
import "@/lib/geo/handlers";

// GET /api/geo/<block>?cad=<număr cadastral> — гео-блок «Verificare imobil» (открытые данные).
// Браузер к гос-порталам не ходит: все запросы — отсюда, через общий ограничитель и кэш.
// Доступ: успешная проверка этого объекта тем же пользователем за 30 дней (lib/geo/access.ts).
// Ответ всегда 200 со статусом ok | no_data | unavailable (кроме 400/401/403/404/429).
export const maxDuration = 25;
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ block: string }> }) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;
  const { block } = await params;
  if (!isGeoBlock(block)) return NextResponse.json({ error: "Bloc necunoscut." }, { status: 404 });
  // Отключённый блок: 404 до проверок доступа — ни БД, ни порталов.
  if (!isBlockEnabled(block)) return NextResponse.json({ error: "Bloc dezactivat." }, { status: 404 });

  const consultedAt = new Date().toISOString();
  if (await isDemoRequest()) {
    return NextResponse.json({ block, status: "unavailable", demo: true, sourceDate: null, consultedAt });
  }

  const keys = cadKeys(new URL(request.url).searchParams.get("cad") ?? "");
  if (!keys) return NextResponse.json({ error: "Număr cadastral invalid." }, { status: 400 });

  if (!(await hasRecentCheck(sess.userId, keys.parcelKey))) {
    return NextResponse.json({ error: "Verificați mai întâi obiectul în registru." }, { status: 403 });
  }
  if (!userRateOk(sess.userId)) {
    return NextResponse.json({ error: "Prea multe cereri. Încercați peste câteva minute." }, { status: 429 });
  }

  const started = performance.now();
  const timing = newTiming();
  const { res, log } = await withTiming(timing, () => runGeoBlock(block, keys));
  const t = summarize(timing, performance.now() - started);
  // Лог без персональных данных: муниципалитет (uat, 4 цифры), блок, статус, кэш, фазы — только числа.
  console.info(JSON.stringify(geoLogLine(block, keys, res, log, t)));
  return NextResponse.json(res, { headers: { "Server-Timing": serverTiming(t) } });
}
