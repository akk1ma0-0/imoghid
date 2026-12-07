// Какие гео-блоки «Verificare imobil» включены — ЕДИНСТВЕННОЕ место. Читают: интерфейс (GeoBlocks.tsx),
// поток предзагрузки (/api/geo/prefetch), одиночный роут /api/geo/[block] и runGeoBlock.
// Отключённый блок: в интерфейсе не показывается, в предзагрузку не попадает, API отвечает 404
// («Bloc dezactivat»), к порталам и БД не обращается. Код блоков, обработчики, тесты и кэш остаются —
// чтобы вернуть блок, достаточно добавить его сюда (и задеплоить).
//
// Решение юриста (07.12.2026): остаются «Evaluare fiscală» (вместе с «Apartamente»), «Ce se poate
// construi» (zonare) и «Planuri urbanistice (PUZ/PUD)» (planuri). «Construcții pe lot», «Riscuri» и
// «Sol» скрыты. Без серверных зависимостей — импортируется и клиентом.

import type { GeoBlockId } from "@/lib/geo/blocks-meta";

export const ENABLED_GEO_BLOCKS: readonly GeoBlockId[] = ["evaluare", "zonare", "planuri"];

// «Apartamente» — кнопка внутри «Evaluare fiscală»: включена ровно тогда, когда включена оценка.
export function isBlockEnabled(block: GeoBlockId): boolean {
  if (block === "apartamente") return ENABLED_GEO_BLOCKS.includes("evaluare");
  return ENABLED_GEO_BLOCKS.includes(block);
}

// Порядок на экране (полный список; отключённые отфильтровываются).
const DISPLAY_ORDER: readonly GeoBlockId[] = ["evaluare", "constructii", "zonare", "planuri", "riscuri", "sol"];
export function displayedBlocks(): GeoBlockId[] {
  return DISPLAY_ORDER.filter(isBlockEnabled);
}

// Порядок запуска в предзагрузке: быстрые источники (geodata.gov.md) первыми, gislocal.md — после.
// «Apartamente» не предзагружается (большой список — по кнопке).
const PREFETCH_ORDER: readonly GeoBlockId[] = ["evaluare", "constructii", "sol", "riscuri", "zonare", "planuri"];
export function prefetchBlocks(): GeoBlockId[] {
  return PREFETCH_ORDER.filter(isBlockEnabled);
}
