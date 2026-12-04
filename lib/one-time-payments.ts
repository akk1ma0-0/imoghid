// Разовые платежи CyberSource: «O accesare» (SINGLE_ACCESS) и доплата sobre-limit (OVERAGE).
// Без подписки, без MIT и без сохранения карты (tms.tokenCreate не запрашивается). Доступ выдаётся
// только после подтверждённой оплаты (fulfillPaidPayment в lib/billing.ts).
export const ONE_TIME_PURPOSES = ["SINGLE_ACCESS", "OVERAGE"] as const;
export type OneTimePurpose = (typeof ONE_TIME_PURPOSES)[number];

export function isOneTimePurpose(v: unknown): v is OneTimePurpose {
  return typeof v === "string" && (ONE_TIME_PURPOSES as readonly string[]).includes(v);
}

// Фичи, для которых предусмотрена доплата sobre-limit (TARIFE.pdf: только dosar + cadastru).
export const OVERAGE_FEATURES = ["DOSAR_ANALYSIS", "CADASTRU_CHECK"] as const;
export type OverageFeature = (typeof OVERAGE_FEATURES)[number];

export function isOverageFeature(v: unknown): v is OverageFeature {
  return typeof v === "string" && (OVERAGE_FEATURES as readonly string[]).includes(v);
}
