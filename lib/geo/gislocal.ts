// gislocal.md (WFS apl): список слоёв, колонка геометрии слоя и запрос «объекты, пересекающие участок».
// Пересечение — по полигону участка (CQL INTERSECTS, EPSG:4026, порядок N E), не по одной точке.
// Ограничитель: не чаще 1 запроса в 1,5 с на все инстансы, бэкофф 3 мин после сброса соединения.

import { cqlPolygon, type EN } from "@/lib/geo/cad-key";
import { cached, type CachedOutcome } from "@/lib/geo/cache";
import { geoFetch, parseJson, type GeoFetchDeps } from "@/lib/geo/http";
import { wfsUrl } from "@/lib/geo/parcel";

export const GISLOCAL_WFS = "https://gislocal.md/geoserver/apl/wfs";
// Служебные данные gislocal почти не меняются: список слоёв (полный GetCapabilities — самый тяжёлый
// запрос) — 7 дней (было 1), колонка геометрии слоя — 30 дней (было 7). Данные блоков — свои TTL.
export const GISLOCAL_LAYERS_TTL_DAYS = 7;
export const GISLOCAL_GEOMCOL_TTL_DAYS = 30;

// ── Список слоёв (раз в сутки; храним только имена) ──
export function parseLayerNames(xml: string): string[] {
  return [...xml.matchAll(/<(?:wfs:)?Name>\s*apl:([A-Za-z0-9_]+)\s*<\/(?:wfs:)?Name>/g)].map((m) => m[1]);
}

export async function gislocalLayers(deps: GeoFetchDeps = {}): Promise<CachedOutcome<{ names: string[] }>> {
  return cached<{ names: string[] }>("layers", "gislocal-apl", GISLOCAL_LAYERS_TTL_DAYS, async () => {
    const q = new URLSearchParams({ service: "WFS", version: "1.1.0", request: "GetCapabilities" });
    const r = await geoFetch(`${GISLOCAL_WFS}?${q.toString()}`, deps);
    if (!r.ok) return { status: "unavailable", reason: `layers_${r.kind}` };
    const names = parseLayerNames(r.text);
    return names.length ? { status: "ok", data: { names } } : { status: "unavailable", reason: "layers_empty" };
  });
}

// Слой зонирования по коду UAT (первые 4 цифры номера): s0100_urban_zoning, s0300_urban_zoning, …
export function zoningLayerFor(uat: string, names: string[]): string | null {
  for (const n of [`s${uat}_urban_zoning`, `s${uat}_urban_zoning1`]) if (names.includes(n)) return n;
  return null;
}

// ── Колонка геометрии (DescribeFeatureType; у разных слоёв может отличаться) ──
export function parseGeomColumn(xsd: string): string | null {
  const m = /<xsd:element[^>]*name="([A-Za-z0-9_]+)"[^>]*type="gml:[A-Za-z]*PropertyType"/.exec(xsd);
  return m ? m[1] : null;
}

export async function geomColumn(layer: string, deps: GeoFetchDeps = {}): Promise<string | null> {
  const o = await cached<{ col: string }>("geomcol", `gislocal:${layer}`, GISLOCAL_GEOMCOL_TTL_DAYS, async () => {
    const q = new URLSearchParams({ service: "WFS", version: "1.1.0", request: "DescribeFeatureType", typeName: `apl:${layer}` });
    const r = await geoFetch(`${GISLOCAL_WFS}?${q.toString()}`, deps);
    if (!r.ok) return { status: "unavailable", reason: `geomcol_${r.kind}` };
    const col = parseGeomColumn(r.text);
    return col ? { status: "ok", data: { col } } : { status: "unavailable", reason: "geomcol_unknown" };
  });
  return o.status === "ok" ? o.data?.col ?? null : null;
}

export type GisFeature = { properties?: Record<string, unknown> };

// Объекты слоя, пересекающие полигон участка. null — сбой (unavailable); [] — ничего нет.
export async function intersecting(layer: string, ring: EN[], deps: GeoFetchDeps = {}): Promise<GisFeature[] | null> {
  const col = await geomColumn(layer, deps);
  if (!col) return null;
  const r = await geoFetch(wfsUrl(GISLOCAL_WFS, `apl:${layer}`, `INTERSECTS(${col}, ${cqlPolygon(ring)})`, { maxFeatures: "20" }), deps);
  if (!r.ok) return null;
  const json = parseJson(r.text) as { features?: GisFeature[] } | null;
  return json && Array.isArray(json.features) ? json.features : null;
}
