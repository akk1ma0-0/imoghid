// Кадастровый номер → ключи для слоёв открытых данных и порядок осей EPSG:4026.
//
// В слоях geodata.gov.md номер хранится без точек, сегмент участка дополнен нулями до 4 цифр:
//   0100421.0105 → 01004210105;  0100109.159 → 01001090159 (проверено на cadastru_data:terenuri).
// Строения — «<участок>.<NN>», помещения — «<участок>.<NN>.<NNN>» (точки между ними сохраняются).
//
// Оси EPSG:4026 (MOLDREF99 / Moldova TM):
//   • GeoJSON (WFS 1.1.0, outputFormat=application/json) отдаёт [E, N];
//   • CQL_FILTER (WFS 1.1.0) ждёт POINT(N E) / POLYGON((N E, …)) — с E,N находится чужой участок;
//   • WMS 1.1.1 SRS=EPSG:4026 — BBOX всегда minE,minN,maxE,maxN.
// Всё проверено живыми запросами (scripts/geo-probe, 2026-12-04).

import { CAD_NUMBER_RE, normalizeCadastralNumber } from "@/lib/cadastru-config";

export type CadKeys = {
  input: string; // номер, как его ввёл пользователь (нормализованный)
  parcelKey: string; // 11 цифр: сектор (7) + участок (4)
  buildingKey: string | null; // «<parcelKey>.<NN>» — если в номере есть строение
  unitKey: string | null; // «<parcelKey>.<NN>.<NNN>» — если в номере есть помещение
  sector: string; // первые 7 цифр
  uat: string; // первые 4 цифры — код UAT (имена слоёв gislocal: s0100_…, s0300_…)
};

export function cadKeys(raw: string): CadKeys | null {
  const input = normalizeCadastralNumber(raw);
  if (!CAD_NUMBER_RE.test(input)) return null;
  const [sector, parcel, building, unit] = input.split(".");
  if (!parcel) return null; // только сектор — участок не определён
  const parcelKey = `${sector}${parcel.padStart(4, "0")}`;
  return {
    input,
    parcelKey,
    buildingKey: building ? `${parcelKey}.${building}` : null,
    unitKey: building && unit ? `${parcelKey}.${building}.${unit}` : null,
    sector,
    uat: sector.slice(0, 4),
  };
}

// Объект принадлежит участку: сам участок — точное совпадение; строения и помещения — префикс «<ключ>.».
export function belongsToParcel(code: string | null | undefined, parcelKey: string): boolean {
  const c = (code ?? "").trim();
  return c === parcelKey || c.startsWith(`${parcelKey}.`);
}

export type EN = [number, number]; // [восток, север] — как в GeoJSON EPSG:4026

const r2 = (v: number) => Math.round(v * 100) / 100;

// CQL (WFS 1.1.0, EPSG:4026): порядок N E.
export function cqlPoint(p: EN): string {
  return `POINT(${r2(p[1])} ${r2(p[0])})`;
}

export function cqlPolygon(ring: EN[]): string {
  if (ring.length < 4) throw new Error("polygon ring too short");
  const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring : [...ring, ring[0]];
  return `POLYGON((${closed.map((p) => `${r2(p[1])} ${r2(p[0])}`).join(", ")}))`;
}

// WMS 1.1.1, SRS=EPSG:4026: BBOX = minE,minN,maxE,maxN вокруг точки.
export function wmsBbox(p: EN, half: number): string {
  return [p[0] - half, p[1] - half, p[0] + half, p[1] + half].map(r2).join(",");
}

// Защита от полного скана: каждый WFS-запрос обязан иметь непустой фильтр.
export function requireFilter(cql: string): string {
  if (!cql || !cql.trim()) throw new Error("WFS request without filter is not allowed");
  return cql;
}

// Строковый литерал CQL: только цифры и точки (номер уже прошёл маску) — без инъекций.
export function cqlCodeLiteral(code: string): string {
  if (!/^[0-9.]+$/.test(code)) throw new Error("invalid cadastral code literal");
  return `'${code}'`;
}

// Префикс для LIKE: '<цифры и точки>%'.
export function cqlPrefixLike(prefix: string): string {
  if (!/^[0-9.]+$/.test(prefix)) throw new Error("invalid cadastral prefix");
  return `'${prefix}%'`;
}
