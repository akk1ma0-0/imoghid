// Поиск по адресу: geodata.gov.md cadastru_data:adresa_point (поле gfullname_up — верхний регистр,
// без диакритики) → точки адресов (EPSG:4026) → один запрос cadastru_data:terenuri по пересечению
// точек с участками → номера участков. Результат — только адрес и кадастровый номер участка;
// владельцев, назначения и прочего «description» участка не читаем и не храним.
//
// Запросы: 2 на поиск (адреса + участки), оба с фильтром (requireFilter), через общий ограничитель
// и кэш (geo_cache, ключ — нормализованные слова). Текст запроса пользователя нигде не логируется.

import { cqlPoint, type EN } from "@/lib/geo/cad-key";
import { cached, type CachedOutcome, type Outcome } from "@/lib/geo/cache";
import { geoFetch, parseJson, type GeoFetchDeps } from "@/lib/geo/http";
import { GEODATA_CADASTRU_WFS, actualDate, wfsUrl } from "@/lib/geo/parcel";
import { outerRing, pointInRing } from "@/lib/geo/polygon";

export const ADDRESS_MAX_RESULTS = 10;
export const ADDRESS_TTL_DAYS = 30;
export const ADDRESS_MAX_QUERY_LEN = 80;
const MAX_WORDS = 4;
const MAX_WORD_LEN = 30;
const MAX_PARCELS_PER_ADDRESS = 3;

// Служебные слова улиц и населённых пунктов (в данных они в «gfullname_up» сокращены по-разному).
const STOP_WORDS = new Set([
  "STR", "STRADA", "STRADELA", "BD", "BLD", "BUL", "BULEVARDUL", "SOS", "SOSEAUA", "ALEEA", "PIATA", "PTA",
  "TUP", "TRECEREA", "FUNDATURA", "NR", "NUMARUL", "MUN", "MUNICIPIUL", "OR", "ORASUL", "SAT", "SATUL", "COM",
  "COMUNA", "RAION", "RAIONUL", "NUL",
]);

const HOUSE_RE = /^\d{1,4}[A-Z]?(\/\d{1,4}[A-Z]?)?$/;
const WORD_RE = /^[A-Z0-9]{2,30}$/;

export type NormalizedQuery = { words: string[]; house: string | null };
export type NormalizeFail = "empty" | "too_long" | "cyrillic" | "too_vague";
export type NormalizeResult = { ok: true; q: NormalizedQuery; key: string } | { ok: false; reason: NormalizeFail };

// Нормализация: регистр, диакритика (ă â î ș ț и cedilla-варианты ş ţ — после NFD), пунктуация,
// служебные слова, порядок слов не важен. Номер дома — последний токен вида 99 / 99A / 99/2 / 99/D
// (или токен после «nr»). Кириллицу не транслитерируем — просим латиницу.
export function normalizeAddressQuery(raw: string): NormalizeResult {
  const text = (raw ?? "").trim();
  if (!text) return { ok: false, reason: "empty" };
  if (text.length > ADDRESS_MAX_QUERY_LEN) return { ok: false, reason: "too_long" };
  if (/[Ѐ-ӿ]/.test(text)) return { ok: false, reason: "cyrillic" };

  let s = text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  s = s.replace(/[^A-Z0-9/]+/g, " ");
  s = s.replace(/(\d+[A-Z]?)\s*\/\s*(?=[0-9A-Z])/g, "$1/"); // «64 / 1» → «64/1»
  const raw_tokens = s.split(" ").filter(Boolean);
  const tokens: string[] = [];
  for (const t of raw_tokens) {
    if (HOUSE_RE.test(t) || !t.includes("/")) tokens.push(t);
    else tokens.push(...t.split("/").filter(Boolean)); // «A/B» в названии — отдельные слова
  }

  let houseIdx = -1;
  for (let i = 0; i < tokens.length - 1; i++) {
    if ((tokens[i] === "NR" || tokens[i] === "NUMARUL") && HOUSE_RE.test(tokens[i + 1])) houseIdx = i + 1;
  }
  if (houseIdx < 0) {
    // Последний токен-номер: «Decebal 99» и «Ion Creangă 5, Chișinău». Улица с числом в названии
    // («27 Iulie») без номера дома будет принята за номер дома — ограничение, поиск вернёт «не найдено».
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (HOUSE_RE.test(tokens[i])) {
        houseIdx = i;
        break;
      }
    }
  }
  const house = houseIdx >= 0 ? tokens[houseIdx] : null;

  const words: string[] = [];
  tokens.forEach((t, i) => {
    if (i === houseIdx || STOP_WORDS.has(t) || t.length < 2 || t.includes("/")) return;
    if (!words.includes(t)) words.push(t);
  });
  if (words.some((w) => w.length > MAX_WORD_LEN)) return { ok: false, reason: "too_long" };
  const kept = words.slice(0, MAX_WORDS);
  if (kept.length === 0 || !kept.some((w) => w.length >= 3)) return { ok: false, reason: "too_vague" };

  const key = `${[...kept].sort().join(" ")}|${house ?? ""}`;
  return { ok: true, q: { words: kept, house }, key };
}

// CQL по gfullname_up. Литералы собираются ТОЛЬКО из проверенных токенов [A-Z0-9] и номера дома
// (цифры, одна буква, «/») — кавычки, %, _ и скобки в литерал попасть не могут. Номер дома ищется
// по хвосту адреса: «% 99» (дом 99) и «% 99/%» (99/2, 99/D); с «/» во вводе — только точное.
export function buildAddressCql(q: NormalizedQuery): string {
  if (q.words.length === 0) throw new Error("address query without words is not allowed");
  const parts = q.words.map((w) => {
    if (!WORD_RE.test(w)) throw new Error("invalid address word");
    return `gfullname_up LIKE '%${w}%'`;
  });
  if (q.house !== null) {
    if (!HOUSE_RE.test(q.house)) throw new Error("invalid house number");
    parts.push(
      q.house.includes("/") || /[A-Z]$/.test(q.house)
        ? `gfullname_up LIKE '% ${q.house}'`
        : `(gfullname_up LIKE '% ${q.house}' OR gfullname_up LIKE '% ${q.house}/%')`,
    );
  }
  return parts.join(" AND ");
}

// Код участка из слоя (11 цифр: 7 — сектор, 4 — участок) → номер для проверки RBI: XXXXXXX.XXXX.
// RBI принимает и 4-значный, и укороченный вид (проверено вручную), поэтому подставляем как в слое.
export function rbiParcelNumber(codcadastral: string | null | undefined): string | null {
  const c = (codcadastral ?? "").trim();
  return /^\d{11}$/.test(c) ? `${c.slice(0, 7)}.${c.slice(7)}` : null;
}

export type AddrPoint = { address: string; point: EN };
export type Candidate = { address: string; cad: string | null };
export type AddressSearchData = { items: Candidate[]; total: number | null };

// Координаты EPSG:4026 по Молдове — сотни тысяч метров; значения-градусы (сервер проигнорировал
// srsName) отбрасываем, иначе точки попали бы мимо участков.
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 50_000 && v < 500_000;

// Ответ adresa_point (srsName EPSG:4026, координаты [E, N]): только адрес и точка.
export function parseAddressResponse(text: string): { total: number | null; items: AddrPoint[] } | null {
  const json = parseJson(text) as {
    features?: { geometry?: { type?: string; coordinates?: unknown } | null; properties?: Record<string, unknown> }[];
    numberMatched?: unknown;
  } | null;
  if (!json || !Array.isArray(json.features)) return null;
  const items: AddrPoint[] = [];
  const seen = new Set<string>();
  for (const f of json.features) {
    const name = typeof f.properties?.gfullname === "string" ? f.properties.gfullname.trim().slice(0, 200) : "";
    const c = f.geometry?.type === "Point" && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
    if (!name || !c || !finite(c[0]) || !finite(c[1])) continue;
    const k = `${name}|${c[0]}|${c[1]}`;
    if (seen.has(k)) continue;
    seen.add(k);
    items.push({ address: name, point: [c[0], c[1]] });
  }
  const total = typeof json.numberMatched === "number" && Number.isFinite(json.numberMatched) ? json.numberMatched : null;
  return { total, items };
}

// Ответ terenuri → для каждой точки участки, внутри которых она лежит (точка-в-полигоне по внешнему
// контуру). Читаем только codcadastral, геометрию и дату актуальности; остальное отбрасываем.
export function matchParcels(text: string, points: AddrPoint[]): { byPoint: string[][]; sourceDate: string | null } | null {
  const json = parseJson(text) as { features?: { geometry?: { type: string; coordinates: unknown } | null; properties?: Record<string, unknown> }[] } | null;
  if (!json || !Array.isArray(json.features)) return null;
  const parcels: { code: string; ring: EN[] }[] = [];
  let sourceDate: string | null = null;
  for (const f of json.features) {
    const code = typeof f.properties?.codcadastral === "string" ? f.properties.codcadastral.trim() : "";
    const ring = outerRing(f.geometry);
    if (!/^\d{11}$/.test(code) || !ring) continue;
    parcels.push({ code, ring });
    sourceDate ??= actualDate(f.properties?.description);
  }
  const byPoint = points.map((p) => {
    const codes = parcels.filter((x) => pointInRing(p.point, x.ring)).map((x) => x.code);
    return [...new Set(codes)].sort().slice(0, MAX_PARCELS_PER_ADDRESS);
  });
  return { byPoint, sourceDate };
}

export function buildCandidates(points: AddrPoint[], byPoint: string[][]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  points.forEach((p, i) => {
    const codes = byPoint[i] ?? [];
    const cads = codes.length ? codes.map((c) => rbiParcelNumber(c)) : [null];
    for (const cad of cads) {
      const k = `${p.address}|${cad ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ address: p.address, cad });
    }
  });
  return out.slice(0, ADDRESS_MAX_RESULTS);
}

// Поиск без кэша: 2 запроса (адреса → участки). Адреса сортируются по gfullname_up на стороне
// сервера, чтобы при >10 совпадений первым шёл точный номер дома («99» раньше «99/2», «99/B»).
// Один запрос с неизвестным ответом → unavailable.
export async function lookupAddress(q: NormalizedQuery, deps: GeoFetchDeps = {}): Promise<Outcome<AddressSearchData>> {
  const r1 = await geoFetch(
    wfsUrl(GEODATA_CADASTRU_WFS, "cadastru_data:adresa_point", buildAddressCql(q), { maxFeatures: String(ADDRESS_MAX_RESULTS), srsName: "EPSG:4026", sortBy: "gfullname_up" }),
    deps,
  );
  if (!r1.ok) return { status: "unavailable", reason: `addr_${r1.kind}` };
  const a = parseAddressResponse(r1.text);
  if (!a) return { status: "unavailable", reason: "addr_bad_json" };
  if (a.items.length === 0) return { status: "no_data", reason: "addr_none" };

  const cql = a.items.map((p) => `INTERSECTS(geom, ${cqlPoint(p.point)})`).join(" OR ");
  const r2 = await geoFetch(wfsUrl(GEODATA_CADASTRU_WFS, "cadastru_data:terenuri", cql, { maxFeatures: "50" }), deps);
  if (!r2.ok) return { status: "unavailable", reason: `addr_parcel_${r2.kind}` };
  const m = matchParcels(r2.text, a.items);
  if (!m) return { status: "unavailable", reason: "addr_parcel_bad_json" };
  return { status: "ok", sourceDate: m.sourceDate, data: { items: buildCandidates(a.items, m.byPoint), total: a.total } };
}

export async function searchAddress(key: string, q: NormalizedQuery, deps: GeoFetchDeps = {}): Promise<CachedOutcome<AddressSearchData>> {
  return cached<AddressSearchData>("addr", key, ADDRESS_TTL_DAYS, () => lookupAddress(q, deps));
}
