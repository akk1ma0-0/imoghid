// Разовые платежи CyberSource: «O accesare» (SINGLE_ACCESS) и доплата sobre-limit (OVERAGE).
// Без подписки, без MIT и без сохранения карты (tms.tokenCreate не запрашивается). Доступ выдаётся
// только после подтверждённой оплаты (fulfillPaidPayment в lib/billing.ts).
export const ONE_TIME_PURPOSES = ["SINGLE_ACCESS"] as const;
export type OneTimePurpose = (typeof ONE_TIME_PURPOSES)[number];

export function isOneTimePurpose(v: unknown): v is OneTimePurpose {
  return typeof v === "string" && (ONE_TIME_PURPOSES as readonly string[]).includes(v);
}
