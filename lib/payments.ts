import type { SubscriptionPlan } from "@prisma/client";

// Валюта платежей (ISO 4217) — общая для всех провайдеров. PAYMENT_CURRENCY, по умолчанию MDL;
// невалидное значение (не 3 латинские буквы) → MDL, чтобы не отправить банку мусор.
export function paymentCurrency(): string {
  const v = (process.env.PAYMENT_CURRENCY ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(v) ? v : "MDL";
}

// Минимальная сумма платежа — требование банка (Victoriabank): меньше 10 MDL платёжные системы могут
// отклонить. Единая константа для всех провайдеров и потоков (CIT, MIT, VB, докупка мест). Проверка
// карты на 0.00 (Account Verification, completeMandate AUTH) — не платёж, под минимум не подпадает.
export const MIN_AMOUNT_MDL = 10;
export const MIN_AMOUNT_MESSAGE = `Suma minimă de plată este ${MIN_AMOUNT_MDL} MDL.`;

export class MinAmountError extends Error {
  constructor(amount: number) {
    super(`Сумма ${amount} меньше минимальной (${MIN_AMOUNT_MDL} MDL) или не положительна`);
    this.name = "MinAmountError";
  }
}

// Сумма платежа допустима: конечное положительное число; в MDL — не меньше MIN_AMOUNT_MDL.
// Иначе — MinAmountError. Для другой валюты (PAYMENT_CURRENCY) минимум банка не известен.
export function assertMinAmount(amount: number, currency: string = paymentCurrency()): void {
  if (!Number.isFinite(amount) || amount <= 0) throw new MinAmountError(amount);
  if (currency === "MDL" && amount < MIN_AMOUNT_MDL) throw new MinAmountError(amount);
}

// Для роутов: null — сумма допустима, иначе текст отказа (румынский) для ответа 400.
export function minAmountError(amount: number, currency: string = paymentCurrency()): string | null {
  try {
    assertMinAmount(amount, currency);
    return null;
  } catch (e) {
    if (e instanceof MinAmountError) return MIN_AMOUNT_MESSAGE;
    throw e;
  }
}

// Тарифы (MDL). Тексты описания — временные плейсхолдеры (поправим позже).
export const PLAN_PRICING = {
  BASIC: { amount: 300, label: "Basic", descRo: "Plan de bază pentru agenți" },
  PRO: { amount: 500, label: "Pro", descRo: "Plan avansat cu toate instrumentele" },
} as const;

export function isPayablePlan(v: unknown): v is "BASIC" | "PRO" {
  return v === "BASIC" || v === "PRO";
}

export function planAmount(plan: "BASIC" | "PRO"): number {
  return PLAN_PRICING[plan].amount;
}

// Уникальный числовой ORDER (min 6 цифр). epoch-ms + 4 случайные цифры (17 цифр).
export function generateOrder(): string {
  return `${Date.now()}${Math.floor(1000 + Math.random() * 9000)}`;
}

export function planFromString(v: string): SubscriptionPlan | null {
  return v === "BASIC" || v === "PRO" ? (v as SubscriptionPlan) : null;
}
