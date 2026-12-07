// Выполнение гео-блока: участок по номеру → обработчик блока. Любая ошибка → «unavailable»;
// участка нет в слое (снимок на 01.01.2026, бывают пробелы) → «no_data» во всех блоках.

import type { CadKeys } from "@/lib/geo/cad-key";
import type { CachedOutcome } from "@/lib/geo/cache";
import type { GeoBlockId } from "@/lib/geo/blocks-meta";
import { getParcel, type Parcel } from "@/lib/geo/parcel";
import { isBlockEnabled } from "@/lib/geo/enabled-blocks";
import { setParcelMs, type TimingSummary } from "@/lib/geo/timing";

export type BlockCtx = { keys: CadKeys; parcel: Parcel; parcelDate: string | null };
export type BlockHandler = (ctx: BlockCtx) => Promise<CachedOutcome<unknown>>;

// Обработчики подключаются по блокам (lib/geo/evaluare.ts и др.).
export const HANDLERS: Partial<Record<GeoBlockId, BlockHandler>> = {};

export type GeoApiResponse = {
  block: GeoBlockId;
  status: "ok" | "no_data" | "unavailable";
  notFound?: boolean; // участка нет в открытых данных
  demo?: boolean;
  data?: unknown;
  sourceDate: string | null;
  consultedAt: string; // ISO — когда данные получены у источника (для кэша — время запроса к источнику)
};

export type RunLog = { cache: string; reason?: string };

export async function runGeoBlock(
  block: GeoBlockId,
  keys: CadKeys,
  getParcelImpl: typeof getParcel = getParcel,
): Promise<{ res: GeoApiResponse; log: RunLog }> {
  const now = new Date();
  // Отключённый блок (lib/geo/enabled-blocks.ts) — без участка, обработчика и запросов к порталам.
  if (!isBlockEnabled(block)) return { res: { block, status: "unavailable", sourceDate: null, consultedAt: now.toISOString() }, log: { cache: "-", reason: "not_enabled" } };
  if (!HANDLERS[block]) return { res: { block, status: "unavailable", sourceDate: null, consultedAt: now.toISOString() }, log: { cache: "-", reason: "no_handler" } };
  let p: CachedOutcome<Parcel>;
  try {
    const tp = performance.now();
    p = await getParcelImpl(keys.parcelKey);
    setParcelMs(performance.now() - tp);
  } catch {
    return { res: { block, status: "unavailable", sourceDate: null, consultedAt: now.toISOString() }, log: { cache: "-", reason: "exception" } };
  }
  return runGeoBlockWithParcel(block, keys, p);
}

// Блок по уже полученному участку — общий шаг для одиночного роута и потока предзагрузки (там
// участок берётся один раз на все блоки).
export async function runGeoBlockWithParcel(
  block: GeoBlockId,
  keys: CadKeys,
  p: CachedOutcome<Parcel>,
): Promise<{ res: GeoApiResponse; log: RunLog }> {
  const now = new Date();
  if (!isBlockEnabled(block)) return { res: { block, status: "unavailable", sourceDate: null, consultedAt: now.toISOString() }, log: { cache: "-", reason: "not_enabled" } };
  const handler = HANDLERS[block];
  if (!handler) return { res: { block, status: "unavailable", sourceDate: null, consultedAt: now.toISOString() }, log: { cache: "-", reason: "no_handler" } };
  try {
    if (p.status !== "ok" || !p.data) {
      return {
        res: { block, status: p.status === "no_data" ? "no_data" : "unavailable", notFound: p.status === "no_data", sourceDate: null, consultedAt: p.fetchedAt.toISOString() },
        log: { cache: `parcel:${p.cache}`, reason: p.reason },
      };
    }
    const out = await handler({ keys, parcel: p.data, parcelDate: p.sourceDate ?? null });
    return {
      res: {
        block,
        status: out.status,
        ...(out.status === "ok" ? { data: out.data } : {}),
        sourceDate: out.sourceDate ?? null,
        consultedAt: out.fetchedAt.toISOString(),
      },
      log: { cache: out.cache, reason: out.reason },
    };
  } catch {
    return { res: { block, status: "unavailable", sourceDate: null, consultedAt: now.toISOString() }, log: { cache: "-", reason: "exception" } };
  }
}

// Строка лога гео-запроса: блок, муниципалитет (uat — первые 4 цифры номера, не сам номер),
// статус, кэш, причина и тайминги по фазам. Ни номера участка, ни данных пользователя.
export function geoLogLine(block: GeoBlockId, keys: Pick<CadKeys, "uat">, res: Pick<GeoApiResponse, "status">, log: RunLog, t: TimingSummary) {
  return { evt: "geo", block, uat: keys.uat, status: res.status, cache: log.cache, reason: log.reason, ms: t.total, t };
}
