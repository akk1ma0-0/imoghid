import { NextResponse } from "next/server";

import { requireSession } from "@/lib/transaction-auth";
import { isDemoRequest } from "@/lib/demo-guard";
import { usageBlockResponse } from "@/lib/usage";
import { CAD_ERROR_STATUS, CAD_PUBLIC_CODE } from "@/lib/cadastru-config";
import { lookupServerTiming, newLookupTiming, runCadastruLookup } from "@/lib/cadastru-lookup";

// POST /api/cadastru/lookup { query }
//   200 { status: "record", source: "live" | "mock" | "demo", … } | { status: "picker", … }
//   400 INVALID_INPUT · 404 NOT_FOUND · 502 SOAP_FAULT · 503 UNREACHABLE · 504 TIMEOUT
//   503 UNAVAILABLE (WSSEC / UNAUTHORIZED коннектора — причина наружу не раскрывается)
//     → { status: "error", code, title, text }
//   402 / 403 / 429 — лимит тарифа (usageBlockResponse).
// Лимит резервируется только перед реальным вызовом кадастра и возвращается при неудаче
// (lib/cadastru-lookup.ts). Невалидное тело/ввод ничего не списывает.
// Бюджет с повторами (lib/cadastru-config.ts: CAD_TOTAL_BUDGET_MS = 25 с) должен укладываться сюда.
export const maxDuration = 30;

export async function POST(request: Request) {
  const sess = await requireSession();
  if ("response" in sess) return sess.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Corp invalid." }, { status: 400 });
  }
  const query = typeof body.query === "string" ? body.query : "";

  // Фазы проверки (только числа) → Server-Timing; в браузере видны в DevTools / Resource Timing.
  const timing = newLookupTiming();
  const outcome = await runCadastruLookup({
    userId: sess.userId,
    query,
    isDemo: await isDemoRequest(),
    timing,
  });
  const res = respond(outcome);
  res.headers.set("Server-Timing", lookupServerTiming(timing));
  return res;
}

function respond(outcome: Awaited<ReturnType<typeof runCadastruLookup>>): Response {
  switch (outcome.kind) {
    case "record":
      return NextResponse.json({
        status: "record",
        cadastralNo: outcome.cadastralNo,
        record: outcome.record,
        trace: outcome.trace,
        source: outcome.source,
      });
    case "picker":
      return NextResponse.json({
        status: "picker",
        building: outcome.building,
        note: outcome.note,
        trace: outcome.trace,
      });
    case "blocked":
      return usageBlockResponse(outcome.usage, "CADASTRU_CHECK");
    case "error":
      return NextResponse.json(
        { status: "error", code: CAD_PUBLIC_CODE[outcome.code], title: outcome.title, text: outcome.text },
        { status: CAD_ERROR_STATUS[outcome.code] },
      );
  }
}
