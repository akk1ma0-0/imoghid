// Участок по номеру: geodata.gov.md cadastru_data:terenuri (WFS 1.1.0, GeoJSON, EPSG:4026).
// Только точное совпадение codcadastral; без фильтра запрос не уходит.

import { cqlCodeLiteral, requireFilter, type EN } from "@/lib/geo/cad-key";
import { cached, type Outcome } from "@/lib/geo/cache";
import { geoFetch, parseJson, type GeoFetchDeps } from "@/lib/geo/http";
import { interiorPoint, outerRing, simplifyRing } from "@/lib/geo/polygon";
import { htmlToText } from "@/lib/geo/sanitize";

export const GEODATA_CADASTRU_WFS = "https://geodata.gov.md/geoserver/cadastru_data/wfs";

export type Parcel = {
  key: string; // 11 цифр
  ring: EN[]; // упрощённое внешнее кольцо, [E, N]
  point: EN; // точка внутри участка
  landuse: string | null;
  property: string | null;
  area: string | null; // «0.15 ha»
};

export function wfsUrl(base: string, typeName: string, cql: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({
    service: "WFS",
    version: "1.1.0",
    request: "GetFeature",
    typeName,
    outputFormat: "application/json",
    maxFeatures: "50",
    ...extra,
    CQL_FILTER: requireFilter(cql),
  });
  return `${base}?${q.toString()}`;
}

type Feature = { geometry?: { type: string; coordinates: unknown } | null; properties?: Record<string, unknown> };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

// «Date actuale la: 01.01.2026» из HTML-описания участка.
export function actualDate(descr: unknown): string | null {
  const m = /Date actuale la\s*:?\s*(\d{2}\.\d{2}\.\d{4})/i.exec(htmlToText(typeof descr === "string" ? descr : ""));
  return m ? m[1] : null;
}

export function parseParcelResponse(text: string, key: string): Outcome<Parcel> {
  const json = parseJson(text) as { features?: Feature[] } | null;
  if (!json || !Array.isArray(json.features)) return { status: "unavailable", reason: "parcel_bad_json" };
  const f = json.features.find((x) => str(x.properties?.codcadastral) === key);
  if (!f) return { status: "no_data", reason: "parcel_not_found" };
  const ring = outerRing(f.geometry);
  const point = ring ? interiorPoint(ring) : null;
  if (!ring || !point) return { status: "unavailable", reason: "parcel_bad_geometry" };
  return {
    status: "ok",
    sourceDate: actualDate(f.properties?.description),
    data: {
      key,
      ring: simplifyRing(ring).map(([e, n]) => [Math.round(e * 100) / 100, Math.round(n * 100) / 100] as EN),
      point: [Math.round(point[0] * 100) / 100, Math.round(point[1] * 100) / 100],
      landuse: str(f.properties?.landuse),
      property: str(f.properties?.typeproperty),
      area: str(f.properties?.aria),
    },
  };
}

export const PARCEL_TTL_DAYS = 30;

export async function getParcel(key: string, deps: GeoFetchDeps = {}) {
  return cached<Parcel>("parcel", key, PARCEL_TTL_DAYS, async () => {
    const r = await geoFetch(wfsUrl(GEODATA_CADASTRU_WFS, "cadastru_data:terenuri", `codcadastral=${cqlCodeLiteral(key)}`, { maxFeatures: "2" }), deps);
    if (!r.ok) return { status: "unavailable", reason: `parcel_${r.kind}` };
    return parseParcelResponse(r.text, key);
  });
}
