// «Sol»: soluri.gov.md (MapServer) слой SolulAreal, GetFeatureInfo GML → JSON на сервере:
// тип почвы и балл бонитета. В городе и на части территории данных нет → no_data. Рельеф не делаем.

import { cached, type Outcome } from "@/lib/geo/cache";
import { gfiUrl } from "@/lib/geo/evaluare";
import { geoFetch, type GeoFetchDeps } from "@/lib/geo/http";
import { decodeEntities } from "@/lib/geo/sanitize";
import { HANDLERS, type BlockCtx } from "@/lib/geo/run";

export const SOLURI_WMS = "https://soluri.gov.md/en/default/wms/public";

export type Soil = { name: string; bonitet: number | null; code: string | null };
export type SolData = { soils: Soil[] };

const tag = (block: string, name: string): string | null => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(block);
  const v = m ? decodeEntities(m[1]).trim() : "";
  return v || null;
};

export function parseSoil(xml: string): Outcome<SolData> {
  if (!/<msGMLOutput\b/.test(xml)) return { status: "unavailable", reason: "soil_bad_gml" };
  const out: Soil[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<SolulAreal_feature>([\s\S]*?)<\/SolulAreal_feature>/g)) {
    const name = tag(m[1], "c_soilname") ?? tag(m[1], "soilname");
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const b = Number(tag(m[1], "c_soilbal") ?? tag(m[1], "soilbal"));
    out.push({ name, bonitet: Number.isFinite(b) && b > 0 ? Math.round(b) : null, code: tag(m[1], "codname") });
  }
  return out.length ? { status: "ok", data: { soils: out } } : { status: "no_data", reason: "soil_none" };
}

export const SOL_TTL_DAYS = 30;

export async function getSol(ctx: BlockCtx, deps: GeoFetchDeps = {}) {
  return cached<SolData>("sol", ctx.parcel.key, SOL_TTL_DAYS, async () => {
    const r = await geoFetch(gfiUrl(SOLURI_WMS, ["SolulAreal"], ctx.parcel.point, 2, 3, "application/vnd.ogc.gml"), deps);
    if (!r.ok) return { status: "unavailable", reason: `soil_${r.kind}` };
    return parseSoil(r.text);
  });
}

HANDLERS.sol = (ctx) => getSol(ctx);
