import { randomUUID } from "node:crypto";

import { CAD_ERROR_TEXT, type CadErrorCode } from "@/lib/cadastru-config";
import {
  lookupCadastru,
  resolveCadastruQuery,
  type CadBuilding,
  type CadRecord,
  type CadSource,
  type TraceStep,
} from "@/lib/cadastru-service";
import { DEMO_CADASTRU_RESULT } from "@/lib/demo-data";
import { prisma } from "@/lib/prisma";
import { releaseUsage, reserveUsage, type UsageResult } from "@/lib/usage";

// Оркестрация кадастровой проверки (роут /api/cadastru/lookup — тонкая обёртка над ней).
// Порядок, закрывающий money leak:
//   1) резолв запроса без сети — невалидный ввод и picker ничего не списывают;
//   2) резерв единицы лимита/гранта (атомарно);
//   3) вызов кадастра;
//   4) успех = получена запись → резерв остаётся списанием; иначе — возврат резерва в finally.
// Demo: только мок, без коннектора, без резерва и без записей в БД.
// requestId уходит в коннектор и в наш лог — по нему сопоставляются логи двух сторон.
// Прослеживаемость: после реального вызова коннектора пишется строка CadastruCheck
// (requestId ↔ userId ↔ кадастровый номер ↔ время ↔ исход). Запись best-effort: сбой БД ответ
// не ломает (только громкий лог). Для demo / picker / отказа по лимиту / невалидного ввода — не пишется.
// Повторы (временные сбои) делает lookupCadastru внутри; резерв лимита — один на всю проверку.

export type CadastruOutcome =
  | { kind: "record"; cadastralNo: string; record: CadRecord; trace: TraceStep[]; source: CadSource | "demo" }
  | { kind: "picker"; building: CadBuilding; note: string; trace: TraceStep[] }
  | { kind: "blocked"; usage: Extract<UsageResult, { ok: false }> }
  | { kind: "error"; code: CadErrorCode; title: string; text: string };

type LogCode = CadErrorCode | "OK" | "PICKER" | "BLOCKED" | "DEMO" | "RELEASE_FAILED" | "AUDIT_FAILED";

// Лог без персональных данных: только requestId, код и длительность — ни кадастрового
// номера, ни тела ответа, ни идентификатора пользователя.
// WSSEC / UNAUTHORIZED — сломана наша конфигурация (сертификат, токен): error + маркер алерта.
const ALERT_CODES: ReadonlySet<LogCode> = new Set(["WSSEC", "UNAUTHORIZED", "RELEASE_FAILED", "AUDIT_FAILED"]);

function logLookup(requestId: string, code: LogCode, ms: number, t?: LookupTimingSummary) {
  if (ALERT_CODES.has(code)) {
    console.error(JSON.stringify({ evt: "cadastru_lookup", requestId, code, ms, alert: "CADASTRU_CONNECTOR" }));
    return;
  }
  const line = JSON.stringify({ evt: "cadastru_lookup", requestId, code, ms, ...(t ? { t } : {}) });
  if (code === "OK" || code === "PICKER" || code === "DEMO") console.info(line);
  else console.warn(line);
}

// Фазы проверки RBI на нашей стороне (только числа): резерв лимита (БД), коннектор целиком (VPS +
// MConnect + повторы), каждая попытка, паузы между повторами, запись журнала, возврат резерва.
// Разделить VPS и MConnect без изменений на VPS нельзя — это одна «попытка».
export type LookupTiming = { usage: number; connector: number; attempts: number[]; pauses: number; audit: number; release: number; total: number };
export type LookupTimingSummary = LookupTiming;

export function newLookupTiming(): LookupTiming {
  return { usage: 0, connector: 0, attempts: [], pauses: 0, audit: 0, release: 0, total: 0 };
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function summarizeLookupTiming(t: LookupTiming): LookupTimingSummary {
  return { usage: r1(t.usage), connector: r1(t.connector), attempts: t.attempts.map(r1), pauses: r1(t.pauses), audit: r1(t.audit), release: r1(t.release), total: r1(t.total) };
}

// Server-Timing для /api/cadastru/lookup: «total;dur=…, usage;dur=…, connector;dur=…, attempt1;dur=…».
export function lookupServerTiming(t: LookupTiming): string {
  const s = summarizeLookupTiming(t);
  const parts: [string, number][] = [
    ["total", s.total],
    ["usage", s.usage],
    ["connector", s.connector],
    ...s.attempts.map((ms, i) => [`attempt${i + 1}`, ms] as [string, number]),
    ["pause", s.pauses],
    ["audit", s.audit],
    ["release", s.release],
  ];
  return parts.map(([k, v]) => `${k};dur=${v}`).join(", ");
}

export type CadastruCheckRow = {
  requestId: string;
  userId: string;
  cadastralNo: string;
  outcome: string; // "OK" | код ошибки
  source: string | null;
  attempts: number;
  ms: number;
};

async function writeCadastruCheck(row: CadastruCheckRow): Promise<void> {
  await prisma.cadastruCheck.create({ data: row });
}

function errorOutcome(code: CadErrorCode, title?: string, text?: string): CadastruOutcome {
  return {
    kind: "error",
    code,
    title: title ?? CAD_ERROR_TEXT[code].title,
    text: text ?? CAD_ERROR_TEXT[code].text,
  };
}

export async function runCadastruLookup(args: {
  userId: string;
  query: string;
  isDemo: boolean;
  addressSearch?: boolean; // переопределение ENABLE_ADDRESS_SEARCH (тесты)
  recordCheck?: (row: CadastruCheckRow) => Promise<void>; // запись журнала (тесты подменяют)
  timing?: LookupTiming; // заполняется фазами (роут отдаёт их в Server-Timing)
}): Promise<CadastruOutcome> {
  const requestId = randomUUID();
  const started = Date.now();
  const t = args.timing ?? newLookupTiming();
  const p0 = performance.now();
  const done = (code: LogCode) => {
    t.total = performance.now() - p0;
    logLookup(requestId, code, Date.now() - started, summarizeLookupTiming(t));
  };

  // 1) Резолв без сети.
  const resolved = resolveCadastruQuery(args.query, { addressSearch: args.addressSearch });
  if (resolved.kind === "error") {
    done(resolved.code);
    return errorOutcome(resolved.code, resolved.title, resolved.text);
  }
  if (resolved.kind === "picker") {
    done("PICKER");
    return { kind: "picker", building: resolved.building, note: resolved.note, trace: resolved.trace };
  }

  // Demo: мок-запись, коннектор не вызывается, лимит не трогается, в БД ничего не пишется.
  if (args.isDemo) {
    const d = DEMO_CADASTRU_RESULT;
    done("DEMO");
    return {
      kind: "record",
      cadastralNo: d.cadastralNo,
      record: { addr: d.addr, supr: d.supr, dest: d.dest, val: d.val, prop: d.prop, dr: d.dr, not: d.not, int: d.int, titulari: null },
      source: "demo",
      trace: [
        { s: "ok", title: "Număr cadastral", val: d.cadastralNo },
        { s: "ok", title: "Înregistrare demonstrativă (demo)" },
      ],
    };
  }

  // 2) Резерв.
  const u0 = performance.now();
  const reserved = await reserveUsage(args.userId, "CADASTRU_CHECK");
  t.usage = performance.now() - u0;
  if (!reserved.ok) {
    done("BLOCKED");
    return { kind: "blocked", usage: reserved };
  }

  // 3) Вызов; 4) возврат резерва при любой неудаче — в finally (в т.ч. при исключении).
  let success = false;
  try {
    const c0 = performance.now();
    const result = await lookupCadastru(resolved.cad, requestId, {
      onAttempt: (a) => t.attempts.push(a.ms),
      onPause: (ms) => (t.pauses += ms),
    });
    t.connector = performance.now() - c0;
    const j0 = performance.now();
    try {
      await (args.recordCheck ?? writeCadastruCheck)({
        requestId,
        userId: args.userId,
        cadastralNo: resolved.cad,
        outcome: result.ok ? "OK" : result.code,
        source: result.ok ? result.source : null,
        attempts: result.attempts,
        ms: Date.now() - started,
      });
    } catch {
      logLookup(requestId, "AUDIT_FAILED", Date.now() - started);
    }
    t.audit = performance.now() - j0;
    if (!result.ok) {
      done(result.code);
      return errorOutcome(result.code);
    }
    success = true;
    done("OK");
    return {
      kind: "record",
      cadastralNo: result.cadastralNo,
      record: result.record,
      trace: resolved.trace,
      source: result.source,
    };
  } finally {
    if (!success) {
      try {
        const rl0 = performance.now();
        await releaseUsage(reserved.reservation);
        t.release = performance.now() - rl0;
      } catch {
        // Не удалось вернуть резерв — ответ пользователю не ломаем, но сигналим громко.
        logLookup(requestId, "RELEASE_FAILED", Date.now() - started);
      }
    }
  }
}
