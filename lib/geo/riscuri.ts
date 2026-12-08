// «Riscuri»: сейсмика по всей стране (geodata atlase:zone, баллы) и, для мун. Кишинёв, gislocal:
// инженерная геология (зона A/B/… + текст), насыпной грунт (глубина), охраняемая зона центра.
// Наводнения не делаем (растры риска отвечают неоднозначно — см. отчёт разведки).

import { cached, type Outcome } from "@/lib/geo/cache";
import { gfiUrl } from "@/lib/geo/evaluare";
import { intersecting, type GisFeature } from "@/lib/geo/gislocal";
import { geoFetch, parseJson, type GeoFetchDeps } from "@/lib/geo/http";
import { htmlToText } from "@/lib/geo/sanitize";
import { HANDLERS, type BlockCtx } from "@/lib/geo/run";

export const GEODATA_WMS = "https://geodata.gov.md/geoserver/ows";

export type GeoZone = { code: string; text: string };
export type RiscuriData = {
  seismic: number | null; // баллы (MSK-64), null — не удалось получить
  chisinau: boolean; // доступны ли слои gislocal для этой местности
  geology: GeoZone[] | null; // null — не удалось получить; [] — нет данных в точке
  fillSoilMaxDepthM: number | null; // null — нет насыпных грунтов (или не удалось)
  historicalCentre: { inside: boolean; text: string | null } | null;
  partial: boolean; // часть источников не ответила
};

export function parseSeismic(text: string): number | null {
  const json = parseJson(text) as { features?: { id?: string; properties?: Record<string, unknown> }[] } | null;
  if (!json || !Array.isArray(json.features)) return null;
  for (const f of json.features) {
    if (!String(f.id ?? "").startsWith("zone.")) continue;
    const v = Number(f.properties?.valoarea);
    if (Number.isFinite(v) && v > 0 && v <= 12) return v;
  }
  return null;
}

export function parseGeology(feats: GisFeature[]): GeoZone[] {
  const seen = new Map<string, GeoZone>();
  for (const f of feats) {
    const code = typeof f.properties?.code === "string" ? f.properties.code.trim() : "";
    if (!code || seen.has(code)) continue;
    seen.set(code, { code, text: htmlToText(typeof f.properties?.description === "string" ? f.properties.description : "").slice(0, 3000) });
  }
  return [...seen.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export function parseFillSoil(feats: GisFeature[]): number | null {
  const d = feats.map((f) => Number(f.properties?.depth_m)).filter((x) => Number.isFinite(x) && x > 0);
  return d.length ? Math.max(...d) : null;
}

export function parseHistorical(feats: GisFeature[]): { inside: boolean; text: string | null } {
  if (!feats.length) return { inside: false, text: null };
  const t = htmlToText(typeof feats[0].properties?.description === "string" ? feats[0].properties.description : "");
  return { inside: true, text: t ? t.slice(0, 600) : null };
}

export const RISCURI_TTL_DAYS = 30;

export async function getRiscuri(ctx: BlockCtx, deps: GeoFetchDeps = {}) {
  return cached<RiscuriData>("riscuri", ctx.parcel.key, RISCURI_TTL_DAYS, async (): Promise<Outcome<RiscuriData>> => {
    let partial = false;
    const s = await geoFetch(gfiUrl(GEODATA_WMS, ["atlase:zone"], ctx.parcel.point, 2, 3), deps);
    const seismic = s.ok ? parseSeismic(s.text) : null;
    if (seismic == null) partial = true;

    const chisinau = ctx.keys.uat === "0100";
    let geology: GeoZone[] | null = null;
    let fill: number | null = null;
    let hist: { inside: boolean; text: string | null } | null = null;
    if (chisinau) {
      const g = await intersecting("s0100_geology", ctx.parcel.ring, deps);
      geology = g ? parseGeology(g) : null;
      const fs = await intersecting("s0100_fill_soil", ctx.parcel.ring, deps);
      fill = fs ? parseFillSoil(fs) : null;
      const h = await intersecting("s0100_historical_centre", ctx.parcel.ring, deps);
      hist = h ? parseHistorical(h) : null;
      if (!g || !fs || !h) partial = true;
    }
    if (seismic == null && (!chisinau || (geology == null && hist == null))) return { status: "unavailable", reason: "risc_all_failed" };
    // Частичный результат (часть источников не ответила) кэшируется только на сутки.
    return { status: "ok", data: { seismic, chisinau, geology, fillSoilMaxDepthM: fill, historicalCentre: hist, partial }, ...(partial ? { ttlDays: 1 } : {}) };
  });
}

HANDLERS.riscuri = (ctx) => getRiscuri(ctx);
