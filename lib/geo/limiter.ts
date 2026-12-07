// Общий (для всех инстансов функций) ограничитель частоты запросов к гео-порталам — на Postgres.
// Слот выдаётся одним атомарным UPDATE: следующий запрос к хосту не раньше чем через spacing.
// После сброса соединения хост блокируется (бэкофф), и запросы к нему не уходят вовсе.

import { prisma } from "@/lib/prisma";
import { timed } from "@/lib/geo/timing";

export type GeoHost = "gislocal.md" | "geodata.gov.md" | "soluri.gov.md";

// gislocal.md блокирует IP на 2–3 минуты уже после ~18 запросов с паузой 1,2 с (разведка 04.12.2026).
export const HOST_SPACING_MS: Record<GeoHost, number> = {
  "gislocal.md": 1500,
  "geodata.gov.md": 500,
  "soluri.gov.md": 1000,
};
export const HOST_BACKOFF_MS = 3 * 60 * 1000;
export const MAX_SLOT_WAIT_MS = 8000;

export type SlotResult = { ok: true; waitMs: number } | { ok: false; reason: "blocked" | "busy" };

export async function reserveSlot(host: GeoHost, maxWaitMs = MAX_SLOT_WAIT_MS): Promise<SlotResult> {
  return timed("slotDb", () => reserveSlotDb(host, maxWaitMs));
}

async function reserveSlotDb(host: GeoHost, maxWaitMs: number): Promise<SlotResult> {
  const secs = HOST_SPACING_MS[host] / 1000;
  await prisma.$executeRaw`INSERT INTO "geo_host_state" ("host", "nextSlotAt") VALUES (${host}, now()) ON CONFLICT ("host") DO NOTHING`;
  const rows = await prisma.$queryRaw<{ waitms: number }[]>`
    UPDATE "geo_host_state"
       SET "nextSlotAt" = GREATEST("nextSlotAt", now()) + make_interval(secs => ${secs}::double precision)
     WHERE "host" = ${host} AND ("blockedUntil" IS NULL OR "blockedUntil" <= now())
 RETURNING GREATEST(0, EXTRACT(EPOCH FROM ("nextSlotAt" - make_interval(secs => ${secs}::double precision) - now())) * 1000)::float8 AS waitms`;
  if (rows.length === 0) return { ok: false, reason: "blocked" };
  const waitMs = Math.ceil(Number(rows[0].waitms));
  if (waitMs > maxWaitMs) return { ok: false, reason: "busy" };
  return { ok: true, waitMs };
}

export async function blockHost(host: GeoHost, ms = HOST_BACKOFF_MS): Promise<void> {
  const secs = ms / 1000;
  await prisma.$executeRaw`
    INSERT INTO "geo_host_state" ("host", "nextSlotAt", "blockedUntil") VALUES (${host}, now(), now() + make_interval(secs => ${secs}::double precision))
    ON CONFLICT ("host") DO UPDATE SET "blockedUntil" = now() + make_interval(secs => ${secs}::double precision)`;
}
