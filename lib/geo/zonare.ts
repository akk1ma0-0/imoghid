// «Ce se poate construi»: зонирование RLU (gislocal apl:s<UAT>_urban_zoning) по пересечению с
// полигоном участка. Код зоны + текст RLU, очищенный от HTML/стилей Word. Если зон несколько —
// показываем все («Terenul se află în mai multe zone»).

import { cached, type Outcome } from "@/lib/geo/cache";
import { gislocalLayers, intersecting, zoningLayerFor, type GisFeature } from "@/lib/geo/gislocal";
import { htmlToText } from "@/lib/geo/sanitize";
import { HANDLERS, type BlockCtx } from "@/lib/geo/run";
import type { GeoFetchDeps } from "@/lib/geo/http";

export type Zone = { code: string; text: string };
export type ZonareData = { zones: Zone[]; multiple: boolean; historicalNote: boolean };

const MAX_TEXT = 6000;

export const HISTORICAL_NOTE_RE = /zona istoric[ăa][^.]{0,160}nu se aplic[ăa]/i;

function zoneCode(p: Record<string, unknown>): string | null {
  for (const k of ["zona", "cod", "code", "zone", "cod_zona"]) {
    const v = p[k];
    if (typeof v === "string" && v.trim() && v.trim().length <= 20) return v.trim();
  }
  for (const [k, v] of Object.entries(p)) {
    if (k === "description" || typeof v !== "string") continue;
    if (v.trim() && v.trim().length <= 12) return v.trim();
  }
  return null;
}

export function parseZones(features: GisFeature[]): Outcome<ZonareData> {
  const seen = new Map<string, Zone>();
  for (const f of features) {
    const p = f.properties ?? {};
    const code = zoneCode(p);
    if (!code || seen.has(code)) continue;
    const text = htmlToText(typeof p.description === "string" ? p.description : "").slice(0, MAX_TEXT);
    seen.set(code, { code, text });
  }
  const zones = [...seen.values()];
  if (!zones.length) return features.length ? { status: "unavailable", reason: "zone_unparsed" } : { status: "no_data", reason: "zone_none" };
  return { status: "ok", data: { zones, multiple: zones.length > 1, historicalNote: zones.some((z) => HISTORICAL_NOTE_RE.test(z.text)) } };
}

export const ZONARE_TTL_DAYS = 7;

export async function getZonare(ctx: BlockCtx, deps: GeoFetchDeps = {}) {
  return cached<ZonareData>("zonare", ctx.parcel.key, ZONARE_TTL_DAYS, async () => {
    const layers = await gislocalLayers(deps);
    if (layers.status !== "ok" || !layers.data) return { status: "unavailable", reason: layers.reason ?? "layers" };
    const layer = zoningLayerFor(ctx.keys.uat, layers.data.names);
    if (!layer) return { status: "no_data", reason: "zone_no_layer" };
    const feats = await intersecting(layer, ctx.parcel.ring, deps);
    if (!feats) return { status: "unavailable", reason: "zone_query" };
    return parseZones(feats);
  });
}

HANDLERS.zonare = (ctx) => getZonare(ctx);
