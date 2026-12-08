import { NextResponse } from "next/server";

import { requireSession } from "@/lib/transaction-auth";
import { isDemoRequest } from "@/lib/demo-guard";
import { cadKeys } from "@/lib/geo/cad-key";
import { hasRecentCheck, userRateOk } from "@/lib/geo/access";
import { prefetchBlocks } from "@/lib/geo/enabled-blocks";
import { ndjsonLine, runPrefetch } from "@/lib/geo/prefetch-run";
import "@/lib/geo/handlers";

// GET /api/geo/prefetch?cad=<număr cadastral> — фоновая предзагрузка ВКЛЮЧЁННЫХ гео-блоков после
// успешной проверки RBI. Ответ — поток NDJSON: строка на блок по мере готовности (формат строки = ответ
// /api/geo/[block] + тайминги «t»), в конце строка { done: true }. Доступ — тот же, что у блоков
// (успешная проверка этого участка этим пользователем за 30 дней), проверяется ОДИН раз; лимит
// пользователя считается за каждый блок, как при отдельных запросах. Участок берётся один раз.
// Отменить можно, закрыв соединение: новые блоки не стартуют, уже начатые запросы к порталам
// дорабатывают и попадают в кэш.
export const maxDuration = 25;
export const dynamic = "force-dynamic";

const NDJSON_HEADERS = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Accel-Buffering": "no",
};

export async function GET(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;
  const blocks = prefetchBlocks();

  if (await isDemoRequest()) {
    const consultedAt = new Date().toISOString();
    const body = blocks.map((block) => JSON.stringify({ block, status: "unavailable", demo: true, sourceDate: null, consultedAt })).join("\n") + "\n";
    return new Response(body, { headers: NDJSON_HEADERS });
  }

  const keys = cadKeys(new URL(request.url).searchParams.get("cad") ?? "");
  if (!keys) return NextResponse.json({ error: "Număr cadastral invalid." }, { status: 400 });
  if (!(await hasRecentCheck(sess.userId, keys.parcelKey))) {
    return NextResponse.json({ error: "Verificați mai întâi obiectul în registru." }, { status: 403 });
  }
  for (let i = 0; i < blocks.length; i++) {
    if (!userRateOk(sess.userId)) return NextResponse.json({ error: "Prea multe cereri. Încercați peste câteva minute." }, { status: 429 });
  }

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        await runPrefetch(
          keys,
          (line) => {
            try {
              controller.enqueue(enc.encode(ndjsonLine(line)));
            } catch {
              // клиент ушёл — поток закрыт
            }
          },
          { blocks, signal: request.signal },
        );
      } catch {
        // runPrefetch не бросает; на всякий случай поток просто закрывается
      } finally {
        try {
          controller.close();
        } catch {
          // уже закрыт
        }
      }
    },
  });
  return new Response(stream, { headers: NDJSON_HEADERS });
}
