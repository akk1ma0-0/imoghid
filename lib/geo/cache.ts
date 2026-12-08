// Кэш разобранных ответов гео-порталов (таблица geo_cache). Хранится только итоговый JSON — без
// сырого HTML. «unavailable» (ошибка, таймаут, непонятный ответ) не кэшируется: следующий клик
// попробует снова.

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { timed } from "@/lib/geo/timing";

export type GeoStatus = "ok" | "no_data" | "unavailable";

export type Outcome<T> = {
  status: GeoStatus;
  data?: T;
  sourceDate?: string | null; // дата актуальности от источника, если он её указывает
  reason?: string; // только для логов (без персональных данных)
  ttlDays?: number; // переопределить срок кэша (например, 1 день для частичного результата)
};

export type CachedOutcome<T> = Outcome<T> & { cache: "hit" | "miss"; fetchedAt: Date };

const DAY = 24 * 60 * 60 * 1000;
export const NO_DATA_TTL_DAYS = 1;
// Сколько хранить истёкшие строки до удаления (cron reset-usage).
export const GEO_CACHE_PURGE_AFTER_DAYS = 7;

export async function readCache<T>(block: string, key: string, now: Date = new Date()): Promise<CachedOutcome<T> | null> {
  const row = await timed("cacheRead", () => prisma.geoCache.findUnique({ where: { block_key: { block, key } } }));
  if (!row || row.expiresAt <= now) return null;
  return {
    status: row.status === "ok" ? "ok" : "no_data",
    data: (row.payload ?? undefined) as T | undefined,
    sourceDate: row.sourceDate,
    cache: "hit",
    fetchedAt: row.fetchedAt,
  };
}

export async function writeCache<T>(block: string, key: string, out: Outcome<T>, ttlDays: number, now: Date = new Date()): Promise<void> {
  if (out.status === "unavailable") return;
  const base = out.ttlDays ?? ttlDays;
  const days = out.status === "no_data" ? Math.min(base, NO_DATA_TTL_DAYS) : base;
  const data = {
    status: out.status,
    payload: (out.data ?? undefined) as Prisma.InputJsonValue | undefined,
    sourceDate: out.sourceDate ?? null,
    fetchedAt: now,
    expiresAt: new Date(now.getTime() + days * DAY),
  };
  await timed("cacheWrite", () => prisma.geoCache.upsert({ where: { block_key: { block, key } }, create: { block, key, ...data }, update: data }));
}

// Кэш-хит — без запроса наружу; промах — fetcher и запись (кроме unavailable).
export async function cached<T>(
  block: string,
  key: string,
  ttlDays: number,
  fetcher: () => Promise<Outcome<T>>,
  now: Date = new Date(),
): Promise<CachedOutcome<T>> {
  const hit = await readCache<T>(block, key, now);
  if (hit) return hit;
  let out: Outcome<T>;
  try {
    out = await fetcher();
  } catch {
    out = { status: "unavailable", reason: "exception" };
  }
  await writeCache(block, key, out, ttlDays, now).catch(() => {});
  return { ...out, cache: "miss", fetchedAt: now };
}

export async function purgeGeoCache(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - GEO_CACHE_PURGE_AFTER_DAYS * DAY);
  return (await prisma.geoCache.deleteMany({ where: { expiresAt: { lt: cutoff } } })).count;
}
