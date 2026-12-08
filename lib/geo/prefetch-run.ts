// Предзагрузка включённых гео-блоков одним запросом (GET /api/geo/prefetch → NDJSON).
// Участок берётся ОДИН раз на все блоки; затем блоки запускаются параллельно (Promise.allSettled) в
// порядке prefetchBlocks(): geodata.gov.md первым, gislocal.md после — у хостов свои слоты лимитера,
// так что gislocal не задерживает geodata. Каждый блок — в своём контексте замеров; строка блока
// отдаётся сразу по готовности (порядок строк = порядок завершения). Ошибка или задержка одного блока
// не блокирует остальные. Кэш-хиты приходят мгновенно и к порталам не обращаются.
// Паузы лимитера, правило доступа и кэш — те же, что у одиночного /api/geo/[block].

import type { CadKeys } from "@/lib/geo/cad-key";
import type { CachedOutcome } from "@/lib/geo/cache";
import type { GeoBlockId } from "@/lib/geo/blocks-meta";
import { isBlockEnabled, prefetchBlocks } from "@/lib/geo/enabled-blocks";
import { getParcel, type Parcel } from "@/lib/geo/parcel";
import { geoLogLine, runGeoBlockWithParcel, type GeoApiResponse } from "@/lib/geo/run";
import { newTiming, summarize, withTiming, type TimingSummary } from "@/lib/geo/timing";

export type PrefetchBlockLine = GeoApiResponse & { t: TimingSummary };
export type PrefetchDoneLine = { done: true; parcel: TimingSummary; blocks: number };
export type PrefetchLine = PrefetchBlockLine | PrefetchDoneLine;

export async function runPrefetch(
  keys: CadKeys,
  emit: (line: PrefetchLine) => void,
  opts: { blocks?: GeoBlockId[]; signal?: AbortSignal; getParcelImpl?: typeof getParcel } = {},
): Promise<void> {
  const blocks = (opts.blocks ?? prefetchBlocks()).filter(isBlockEnabled);
  const tp = newTiming();
  const p0 = performance.now();
  let parcel: CachedOutcome<Parcel>;
  try {
    parcel = await withTiming(tp, () => (opts.getParcelImpl ?? getParcel)(keys.parcelKey));
  } catch {
    parcel = { status: "unavailable", cache: "miss", fetchedAt: new Date(), reason: "exception" };
  }
  const parcelMs = performance.now() - p0;

  await Promise.allSettled(
    blocks.map(async (block) => {
      if (opts.signal?.aborted) return;
      const tb = newTiming();
      tb.parcel = parcelMs;
      const b0 = performance.now();
      const { res, log } = await withTiming(tb, () => runGeoBlockWithParcel(block, keys, parcel));
      const t = summarize(tb, performance.now() - b0);
      console.info(JSON.stringify({ ...geoLogLine(block, keys, res, log, t), via: "prefetch" }));
      if (!opts.signal?.aborted) emit({ ...res, t });
    }),
  );
  if (!opts.signal?.aborted) emit({ done: true, parcel: summarize(tp, parcelMs), blocks: blocks.length });
}

// NDJSON-кодирование строки (одна JSON-строка + перевод строки).
export function ndjsonLine(line: PrefetchLine): string {
  return `${JSON.stringify(line)}\n`;
}
