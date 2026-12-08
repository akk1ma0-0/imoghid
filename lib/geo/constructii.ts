// Construcții pe lot: geodata.gov.md cadastru_data:cladiri (WFS 1.1.0, GeoJSON, EPSG:4026),
// фильтр codcadastral LIKE '<участок>.%' (только строения этого участка). Детали (год, этажность,
// назначение) — из кэша оценки, если блок оценки уже загружали; сами по себе не запрашиваются.

import { belongsToParcel, cqlPrefixLike, type EN } from "@/lib/geo/cad-key";
import { cached, readCache, type CachedOutcome, type Outcome } from "@/lib/geo/cache";
import { geoFetch, parseJson, type GeoFetchDeps } from "@/lib/geo/http";
import { GEODATA_CADASTRU_WFS, wfsUrl } from "@/lib/geo/parcel";
import { interiorPoint, outerRing } from "@/lib/geo/polygon";
import { HANDLERS, type BlockCtx } from "@/lib/geo/run";

export type Constructie = {
  cad: string; // 01004210105.01
  nr: string | null; // «01»
  aria: string | null; // «232 m2»
  areaM2: number | null;
  point: EN | null; // точка внутри контура (для запроса оценки по строению)
};
export type ConstructiiData = { buildings: Constructie[] };

// Детали из оценки (если есть в кэше).
export type ConstructieView = Constructie & { an?: string | null; etaje?: string | null; destinatie?: string | null; tipUtilizare?: string | null };

type Feature = { geometry?: { type: string; coordinates: unknown } | null; properties?: Record<string, unknown> };

export function parseConstructii(text: string, parcelKey: string): Outcome<ConstructiiData> {
  const json = parseJson(text) as { features?: Feature[] } | null;
  if (!json || !Array.isArray(json.features)) return { status: "unavailable", reason: "cladiri_bad_json" };
  const out: Constructie[] = [];
  for (const f of json.features) {
    const cad = typeof f.properties?.codcadastral === "string" ? f.properties.codcadastral.trim() : "";
    if (!cad.startsWith(`${parcelKey}.`) || !belongsToParcel(cad, parcelKey)) continue;
    const aria = typeof f.properties?.aria === "string" ? f.properties.aria.trim() : null;
    const ring = outerRing(f.geometry);
    const p = ring ? interiorPoint(ring) : null;
    const m = aria ? /^([\d.,]+)\s*m2$/i.exec(aria) : null;
    out.push({
      cad,
      nr: typeof f.properties?.nr_constructiei === "string" ? f.properties.nr_constructiei.trim() || null : null,
      aria,
      areaM2: m ? Number(m[1].replace(",", ".")) : null,
      point: p ? [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100] : null,
    });
  }
  out.sort((a, b) => a.cad.localeCompare(b.cad, "en", { numeric: true }));
  return out.length ? { status: "ok", data: { buildings: out } } : { status: "no_data", reason: "cladiri_none" };
}

export const CONSTRUCTII_TTL_DAYS = 30;

export async function getConstructii(ctx: BlockCtx, deps: GeoFetchDeps = {}): Promise<CachedOutcome<ConstructiiData>> {
  return cached<ConstructiiData>("constructii", ctx.parcel.key, CONSTRUCTII_TTL_DAYS, async () => {
    const r = await geoFetch(wfsUrl(GEODATA_CADASTRU_WFS, "cadastru_data:cladiri", `codcadastral LIKE ${cqlPrefixLike(`${ctx.parcel.key}.`)}`), deps);
    if (!r.ok) return { status: "unavailable", reason: `cladiri_${r.kind}` };
    const o = parseConstructii(r.text, ctx.parcel.key);
    return { ...o, sourceDate: ctx.parcelDate };
  });
}

type EvalStored = { evaluare: { buildings: { cad: string; an: string | null; etaje: string | null; destinatie: string | null; tipUtilizare: string | null }[] } };

export function withEvalDetails(list: Constructie[], ev: EvalStored | undefined): ConstructieView[] {
  const by = new Map((ev?.evaluare.buildings ?? []).map((b) => [b.cad, b]));
  return list.map((c) => {
    const d = by.get(c.cad);
    return d ? { ...c, an: d.an, etaje: d.etaje, destinatie: d.destinatie, tipUtilizare: d.tipUtilizare } : c;
  });
}

HANDLERS.constructii = async (ctx) => {
  const o = await getConstructii(ctx);
  if (o.status !== "ok" || !o.data) return o;
  const ev = await readCache<EvalStored>("evaluare", ctx.parcel.key).catch(() => null);
  return { ...o, data: { buildings: withEvalDetails(o.data.buildings, ev?.status === "ok" ? ev.data : undefined) } };
};
