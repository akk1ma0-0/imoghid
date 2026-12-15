// Площадь из текста документа («60,1», «60.10 m²») → число. Общий для сервера и UI.
export function parseArea(s: string | null | undefined): number | null {
  if (!s) return null;
  const cleaned = s.replace(",", ".").replace(/[^\d.]/g, "");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

// Расхождение больше погрешности округления (60.0 и 60.00 — не расхождение).
export function areasDiffer(a: string | null | undefined, b: string | null | undefined, eps = 0.05): boolean {
  const x = parseArea(a);
  const y = parseArea(b);
  return x !== null && y !== null && Math.abs(x - y) > eps;
}
