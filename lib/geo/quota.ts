// Лимиты на пользователя для поиска по адресу (kind "search") и выбора участка по карте (kind "point"):
//   • минутный — в памяти инстанса (скользящее окно, best effort на Vercel с несколькими инстансами);
//   • суточный — в БД (geo_user_quota, атомарный upsert с инкрементом), общий для всех инстансов.
// Хранятся только числа: ни текста запроса, ни координат. Сутки — по Europe/Chisinau.
// Каждый принятый запрос считается (в т.ч. попавший в кэш): лимит защищает наш сервер и общий
// ограничитель к госпорталам, а не только сами госпорталы.

import { prisma } from "@/lib/prisma";

export type QuotaKind = "search" | "point";

export const QUOTA_LIMITS: Record<QuotaKind, { perMinute: number; perDay: number }> = {
  search: { perMinute: 10, perDay: 100 },
  point: { perMinute: 20, perDay: 200 },
};

const MINUTE_MS = 60_000;
const hits = new Map<string, number[]>();

// «2026-12-05» по Europe/Chisinau.
export function chisinauDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Chisinau", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// Скользящее окно 60 с. Отказанная попытка в окно не записывается.
export function minuteOk(kind: QuotaKind, userId: string, now: number = Date.now()): boolean {
  const key = `${kind}:${userId}`;
  const arr = (hits.get(key) ?? []).filter((t) => now - t < MINUTE_MS);
  if (arr.length >= QUOTA_LIMITS[kind].perMinute) {
    hits.set(key, arr);
    return false;
  }
  arr.push(now);
  hits.set(key, arr);
  return true;
}

// Атомарный инкремент (INSERT … ON CONFLICT DO UPDATE count = count + 1) и сравнение с лимитом.
// Превысившие лимит запросы тоже увеличивают счётчик — он остаётся «потолком + попытки».
export async function dailyOk(kind: QuotaKind, userId: string, now: Date = new Date()): Promise<boolean> {
  const row = await prisma.geoUserQuota.upsert({
    where: { userId_day_kind: { userId, day: chisinauDay(now), kind } },
    create: { userId, day: chisinauDay(now), kind, count: 1 },
    update: { count: { increment: 1 } },
    select: { count: true },
  });
  return row.count <= QUOTA_LIMITS[kind].perDay;
}

export type QuotaResult = { ok: true } | { ok: false; scope: "minute" | "day" };

// Сначала дешёвая минутная проверка (отказ не трогает БД), потом суточная.
export async function checkQuota(kind: QuotaKind, userId: string, now: Date = new Date()): Promise<QuotaResult> {
  if (!minuteOk(kind, userId, now.getTime())) return { ok: false, scope: "minute" };
  if (!(await dailyOk(kind, userId, now))) return { ok: false, scope: "day" };
  return { ok: true };
}

// Очистка (cron reset-usage): строки старше двух суток не нужны — лимит считается по текущему дню.
export async function purgeGeoQuota(now: Date = new Date()): Promise<number> {
  const cutoff = chisinauDay(new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000));
  return (await prisma.geoUserQuota.deleteMany({ where: { day: { lt: cutoff } } })).count;
}

// Только для тестов: сбросить минутные счётчики.
export function resetMinuteCounters(): void {
  hits.clear();
}
