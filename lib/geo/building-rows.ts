// Строки карточки строения в блоке «Evaluare fiscală» (чистая функция — без React, чтобы тестировать).
// Пустые поля не показываются; «Valoarea estimată» — только если значение есть.

import type { EvalBuilding, Utilities } from "@/lib/geo/evaluare";

export const lei = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("ro-RO")} lei`);

export function utilityRows(u: Utilities): [string, string][] {
  const out: [string, string][] = [];
  if (u.energie) out.push(["Energie electrică", u.energie]);
  if (u.apa) out.push(["Apeduct / apă", u.apa]);
  if (u.canalizare) out.push(["Canalizare", u.canalizare]);
  if (u.gaz) out.push(["Gaz", u.gaz]);
  return out;
}

export function buildingRows(b: EvalBuilding): [string, string][] {
  const rows: [string, string][] = [];
  if (b.destinatie) rows.push(["Destinația conform RBI", b.destinatie]);
  if (b.tipUtilizare) rows.push(["Tipul de utilizare", b.tipUtilizare]);
  if (b.suprafata) rows.push(["Suprafața totală, m.p.", b.suprafata]);
  if (b.an) rows.push(["Anul construcției", b.an]);
  if (b.etaje) rows.push(["Nr. etaje", b.etaje]);
  if (b.materialPereti) rows.push(["Materialul pereților", b.materialPereti]);
  if (b.stare) rows.push(["Starea", b.stare]);
  rows.push(...utilityRows(b.utilitati));
  if (b.incalzire) rows.push(["Încălzire", b.incalzire]);
  if (b.gradFinalizare) rows.push(["Gradul de finalizare", b.gradFinalizare]);
  if (b.valoare != null) rows.push(["Valoarea estimată", lei(b.valoare)]);
  return rows;
}
