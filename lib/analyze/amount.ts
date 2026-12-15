// Сумма в MDL из текста документа → число. Используется и сервером (нормализация purchase_price),
// и UI (показ «Prețul din contract»), чтобы на экране не появлялось «NaN».
// Понимает: «1105000», «1.105.000», «1 105 000», «430 000,00», «1,105,000.50», «1 105 000 MDL», «430000 lei».
// Всё остальное (мусор, пустая строка, текст, ноль) → null.

const CURRENCY_TAIL = /(?:\s*de)?\s*(?:mdl|lei|leu|l)\.?\s*$/i;
const CURRENCY_HEAD = /^\s*(?:mdl|lei|leu)\.?\s*/i;

export function parseMdlAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;

  let s = String(raw).trim().replace(CURRENCY_TAIL, "").replace(CURRENCY_HEAD, "");
  s = s.replace(/[\s  ']/g, "");
  if (!s) return null;

  let n: number;
  if (/^\d+$/.test(s)) {
    n = Number(s);
  } else if (/^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(s)) {
    // только разделители тысяч: «1.105.000», «1,105,000», «1.105»
    n = Number(s.replace(/[.,]/g, ""));
  } else {
    // десятичная часть (1–2 цифры) + целая: «430000,5», «1105000.00», «1.105.000,00», «1,105,000.50»
    const m = s.match(/^(.+)([.,])(\d{1,2})$/);
    if (!m) return null;
    const [, intPart, decSep, dec] = m;
    const other = decSep === "." ? "," : ".";
    const intOk = /^\d+$/.test(intPart) || new RegExp(`^\\d{1,3}(?:\\${other}\\d{3})+$`).test(intPart);
    if (!intOk) return null;
    n = Number(`${intPart.split(other).join("")}.${dec}`);
  }
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Каноничная строка для хранения в ExtractedField.purchase_price: только цифры (и «.» для копеек).
export function normalizePurchasePrice(raw: string | null | undefined): string | null {
  const n = parseMdlAmount(raw);
  return n === null ? null : String(n);
}

// Для экрана: «1.105.000 MDL» или «—» (никогда NaN). Сырой нераспознанный текст не показываем как сумму.
export function formatMdlOrDash(raw: string | null | undefined): string {
  const n = parseMdlAmount(raw);
  return n === null ? "—" : `${n.toLocaleString("ro-MD")} MDL`;
}
