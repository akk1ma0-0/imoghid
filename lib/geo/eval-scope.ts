// К чему относятся данные блока «Evaluare fiscală» относительно введённого номера (здание/квартира) и
// тексты для интерфейса (румынский) — единый список строк для проверки Людмилой. Без серверных
// зависимостей: импортируется клиентским GeoBlocks.tsx.

import type { EvaluareData } from "@/lib/geo/evaluare";
import { formatCadKey } from "@/lib/geo/format";

export const EVAL_SCOPE_TEXTS = {
  unitTitle: "Apartamentul verificat",
  unitType: "Tipul încăperii",
  unitArea: "Suprafața conform RBI, m.p.",
  unitFloor: "Etajul amplasării",
  unitValue: "Valoarea estimată",
  wholeBuilding: "Întreaga clădire",
  wholeBuildingNote: "Datele de mai jos se referă la întreaga clădire, nu doar la apartament.",
  unitMissing:
    "Valoarea estimată a apartamentului nu figurează separat în datele publice; mai jos sunt datele întregii clădiri.",
  otherBuilding: (building: string) =>
    `Clădirea ${building} nu figurează în datele de evaluare găsite pentru acest teren. Mai jos sunt alte construcții de pe teren, nu obiectul verificat.`,
  highlight: "obiectul verificat",
} as const;

export type EvalScope =
  | { kind: "none" } // номер без здания или здание без квартиры (и здание найдено)
  | { kind: "unit"; buildingCad: string } // квартира найдена в оценке
  | { kind: "whole_building"; buildingCad: string } // здание найдено, квартиры отдельно нет
  | { kind: "other_building"; buildingCad: string }; // здания из номера нет в данных — показаны другие постройки

export function evalScope(d: EvaluareData): EvalScope {
  const t = d.target;
  if (!t) return { kind: "none" };
  if (!t.buildingFound) return { kind: "other_building", buildingCad: t.buildingCad };
  if (!t.unitCad) return { kind: "none" };
  return d.unit ? { kind: "unit", buildingCad: t.buildingCad } : { kind: "whole_building", buildingCad: t.buildingCad };
}

// Здание из номера среди показанных (для подписи «Întreaga clădire»).
export function isTargetBuilding(scope: EvalScope, buildingCad: string): boolean {
  return (scope.kind === "unit" || scope.kind === "whole_building") && scope.buildingCad === buildingCad;
}

export function otherBuildingText(scope: Extract<EvalScope, { kind: "other_building" }>): string {
  return EVAL_SCOPE_TEXTS.otherBuilding(formatCadKey(scope.buildingCad));
}

// Введённая квартира — первой строкой (остальной порядок сохраняется).
export function targetFirst<T extends { cad: string }>(list: readonly T[], highlight: string | null): T[] {
  const i = highlight ? list.findIndex((u) => u.cad === highlight) : -1;
  return i > 0 ? [list[i], ...list.slice(0, i), ...list.slice(i + 1)] : [...list];
}
