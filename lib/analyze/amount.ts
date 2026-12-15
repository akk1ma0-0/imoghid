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

export type PriceCurrency = "EUR" | "MDL" | "USD";

// Валюта, указанная в самой строке («69 570 EUR», «€ 69.570», «430000 lei», «$1000»), либо null.
export function detectCurrency(raw: string | null | undefined): PriceCurrency | null {
  if (!raw) return null;
  const s = String(raw);
  if (/€|(?<![a-z])euro?s?(?![a-z])/i.test(s)) return "EUR";
  if (/\$|(?<![a-z])(usd|dolari|dolar)(?![a-z])/i.test(s)) return "USD";
  if (/(?<![a-z])(mdl|lei|leu)(?![a-z])/i.test(s)) return "MDL";
  return null;
}

// Значение поля purchase_currency → EUR | MDL | USD (всё остальное → null).
export function normalizeCurrency(raw: string | null | undefined): PriceCurrency | null {
  if (!raw) return null;
  const t = String(raw).trim().toUpperCase();
  if (t === "EUR" || t === "MDL" || t === "USD") return t;
  return detectCurrency(raw);
}

// Сумма в любой из валют: «69 570 EUR» → { amount: 69570, currency: "EUR" }.
export function parseAmount(raw: string | number | null | undefined): { amount: number | null; currency: PriceCurrency | null } {
  if (typeof raw === "number") return { amount: parseMdlAmount(raw), currency: null };
  if (raw === null || raw === undefined) return { amount: null, currency: null };
  const currency = detectCurrency(raw);
  const stripped = String(raw).replace(/€|\$|(?<![a-z])(euro?s?|usd|dolari|dolar)(?![a-z])/gi, " ");
  return { amount: parseMdlAmount(stripped), currency };
}

// Каноничная строка для хранения в ExtractedField.purchase_price: только цифры (и «.» для копеек), без валюты.
export function normalizePurchasePrice(raw: string | null | undefined): string | null {
  const { amount } = parseAmount(raw);
  return amount === null ? null : String(amount);
}

// Для экрана: «1.105.000 MDL» или «—» (никогда NaN). Сырой нераспознанный текст не показываем как сумму.
export function formatMdlOrDash(raw: string | null | undefined): string {
  const n = parseMdlAmount(raw);
  return n === null ? "—" : `${n.toLocaleString("ro-MD")} MDL`;
}

// Для экрана: сумма в валюте документа («69.570 EUR»). Валюта не известна → только число (без подстановки «MDL»).
// Нераспознанное → «—» (никогда NaN). Пересчёта курса нет.
export function formatPriceOrDash(raw: string | null | undefined, currency?: string | null): string {
  const { amount, currency: inline } = parseAmount(raw);
  if (amount === null) return "—";
  const cur = normalizeCurrency(currency) ?? inline;
  return `${amount.toLocaleString("ro-MD")}${cur ? ` ${cur}` : ""}`;
}
