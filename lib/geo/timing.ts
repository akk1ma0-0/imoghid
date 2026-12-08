// Замеры гео-запросов по фазам — без изменения сигнатур: коллектор живёт в AsyncLocalStorage, точки
// замера (cache.ts, limiter.ts, http.ts, run.ts) пишут в него, если он есть, и молчат, если нет.
// Фазы: чтение/запись кэша (БД), запросы лимитера к БД, реальная пауза лимитера, каждый внешний запрос
// (публичное имя хоста, время, HTTP-код, размер), участок; «other» — остаток (разбор и логика).
// В лог и Server-Timing попадают ТОЛЬКО числа и имена хостов — ни номера, ни данных пользователя.
// Только сервер (node:async_hooks).

import { AsyncLocalStorage } from "node:async_hooks";

export type ExtSpan = { host: string; ms: number; status: number; kb: number };
export type GeoTiming = { cacheRead: number; cacheWrite: number; slotDb: number; slotWait: number; ext: ExtSpan[]; parcel: number | null };
type Phase = "cacheRead" | "cacheWrite" | "slotDb" | "slotWait";

const als = new AsyncLocalStorage<GeoTiming>();

export function newTiming(): GeoTiming {
  return { cacheRead: 0, cacheWrite: 0, slotDb: 0, slotWait: 0, ext: [], parcel: null };
}

export function withTiming<T>(t: GeoTiming, fn: () => Promise<T>): Promise<T> {
  return als.run(t, fn);
}

export function addPhase(p: Phase, ms: number): void {
  const t = als.getStore();
  if (t) t[p] += ms;
}

export function addExt(s: ExtSpan): void {
  als.getStore()?.ext.push(s);
}

export function setParcelMs(ms: number): void {
  const t = als.getStore();
  if (t) t.parcel = ms;
}

export async function timed<T>(p: Phase, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    addPhase(p, performance.now() - t0);
  }
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const HOST_KEY: Record<string, string> = { "geodata.gov.md": "geodata", "gislocal.md": "gislocal", "soluri.gov.md": "soluri" };
export const hostKey = (h: string) => HOST_KEY[h] ?? "other";

export type TimingSummary = {
  total: number;
  cache_read: number;
  cache_write: number;
  slot_db: number;
  slot_wait: number;
  ext_n: number;
  ext_geodata: number;
  ext_gislocal: number;
  ext_soluri: number;
  parcel: number | null; // справочно: время получения участка (его фазы уже учтены выше)
  other: number; // разбор, логика, накладные — остаток
  ext: { h: string; ms: number; st: number; kb: number }[]; // каждый внешний запрос по порядку (только лог)
};

export function summarize(t: GeoTiming, totalMs: number): TimingSummary {
  const byHost = { geodata: 0, gislocal: 0, soluri: 0 } as Record<string, number>;
  let extSum = 0;
  for (const e of t.ext) {
    const k = hostKey(e.host);
    byHost[k] = (byHost[k] ?? 0) + e.ms;
    extSum += e.ms;
  }
  const accounted = t.cacheRead + t.cacheWrite + t.slotDb + t.slotWait + extSum;
  return {
    total: r1(totalMs),
    cache_read: r1(t.cacheRead),
    cache_write: r1(t.cacheWrite),
    slot_db: r1(t.slotDb),
    slot_wait: r1(t.slotWait),
    ext_n: t.ext.length,
    ext_geodata: r1(byHost.geodata ?? 0),
    ext_gislocal: r1(byHost.gislocal ?? 0),
    ext_soluri: r1(byHost.soluri ?? 0),
    parcel: t.parcel == null ? null : r1(t.parcel),
    other: r1(Math.max(0, totalMs - accounted)),
    ext: t.ext.map((e) => ({ h: hostKey(e.host), ms: r1(e.ms), st: e.status, kb: r1(e.kb) })),
  };
}

// Server-Timing: суммы по фазам («total;dur=1234.5, cache_read;dur=3.1, …»). prefix — для нескольких
// блоков в одном ответе (не используется потоком: там тайминги идут в строке блока).
export function serverTiming(s: TimingSummary, prefix = ""): string {
  const parts: [string, number | null][] = [
    ["total", s.total],
    ["cache_read", s.cache_read],
    ["cache_write", s.cache_write],
    ["slot_db", s.slot_db],
    ["slot_wait", s.slot_wait],
    ["ext_geodata", s.ext_geodata],
    ["ext_gislocal", s.ext_gislocal],
    ["ext_soluri", s.ext_soluri],
    ["parcel", s.parcel],
    ["other", s.other],
  ];
  return parts
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${prefix}${k};dur=${v}`)
    .join(", ");
}
