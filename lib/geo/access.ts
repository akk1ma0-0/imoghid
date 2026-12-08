// Доступ к гео-блокам: тот же пользователь успешно проверил этот объект через RBI за последние
// 30 дней. Сравнение — по участку (номер участка без точек), так что проверка квартиры или
// строения открывает гео-блоки её участка. Гео-блоки лимит и оплату не расходуют.

import { prisma } from "@/lib/prisma";
import { cadKeys } from "@/lib/geo/cad-key";

export const GEO_ACCESS_DAYS = 30;

export async function hasRecentCheck(userId: string, parcelKey: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - GEO_ACCESS_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.cadastruCheck.findMany({
    where: { userId, outcome: "OK", createdAt: { gte: since }, cadastralNo: { startsWith: parcelKey.slice(0, 7) } },
    select: { cadastralNo: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.some((r) => cadKeys(r.cadastralNo)?.parcelKey === parcelKey);
}

// Простое ограничение частоты на пользователя (в памяти инстанса — best effort; основная защита —
// проверка выше и общий ограничитель к хостам).
const WINDOW_MS = 10 * 60 * 1000;
export const USER_MAX_REQUESTS = 60;
const hits = new Map<string, number[]>();

export function userRateOk(userId: string, now: number = Date.now()): boolean {
  const arr = (hits.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= USER_MAX_REQUESTS) {
    hits.set(userId, arr);
    return false;
  }
  arr.push(now);
  hits.set(userId, arr);
  return true;
}
