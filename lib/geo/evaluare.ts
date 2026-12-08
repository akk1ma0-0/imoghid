// Evaluare fiscală + Apartamente: geodata.gov.md/geoserver/contestare/wms, GetFeatureInfo по точке
// внутри участка. Ответ — только готовый HTML попапа (codcadastral + html): разбираем его здесь в
// поля и храним в кэше уже JSON. Контакты SCT, ссылку на форму оспаривания и прочий текст не
// сохраняем. Показываются только объекты нашего участка: участок — точное совпадение номера,
// строения и помещения — префикс «<участок>.». Соседний участок → no_data.
//
// Масштаб: слои отвечают на GetFeatureInfo только на очень крупном масштабе (≈1:150). BBOX ±2 м
// при 101×101 px — работает; ±5 м при 11 px — пустой ответ (проверено 04.12.2026).

import { belongsToParcel, wmsBbox, type CadKeys, type EN } from "@/lib/geo/cad-key";
import { cached, type CachedOutcome, type Outcome } from "@/lib/geo/cache";
import { geoFetch, parseJson, type GeoFetchDeps } from "@/lib/geo/http";
import { htmlToLines } from "@/lib/geo/sanitize";
import { HANDLERS, type BlockCtx } from "@/lib/geo/run";
import type { Constructie } from "@/lib/geo/constructii";

export const CONTESTARE_WMS = "https://geodata.gov.md/geoserver/contestare/wms";
export const CONTESTARE_LAYERS = [
  "S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9",
  "mv_ps2", "mv_ps3", "mv_ps4", "mv_ps5", "mv_ps6", "mv_ps7", "mv_ps8", "mv_ps9", "P10",
  "mv_t_gis_p_not_eval", "mv_t_gis_s_not_eval",
] as const;
const NOT_EVAL = /^mv_t_gis_[ps]_not_eval$/;

export type Utilities = { energie: string | null; apa: string | null; canalizare: string | null; gaz: string | null };

export type EvalParcel = {
  cad: string;
  neevaluat: boolean;
  adresa: string | null;
  suprafataHa: string | null;
  modUtilizare: string | null;
  drumAcces: string | null;
  utilitati: Utilities;
  valoare: number | null;
};

export type EvalBuilding = {
  cad: string;
  neevaluat: boolean;
  isBlock: boolean; // S1 — bloc cu apartamente
  adresa: string | null;
  destinatie: string | null;
  tipUtilizare: string | null;
  suprafata: string | null; // m.p.
  an: string | null;
  etaje: string | null;
  materialPereti: string | null;
  stare: string | null;
  utilitati: Utilities;
  incalzire: string | null;
  gradFinalizare: string | null;
  valoare: number | null;
  unitsCount: number;
};

export type EvalUnit = { cad: string; tip: string | null; suprafata: number | null; etaj: string | null; valoare: number | null };

// Адресат запроса (если в номере есть здание): найдено ли это здание в данных оценки и введённая квартира.
export type EvalTarget = { buildingCad: string; unitCad: string | null; buildingFound: boolean };
export type EvaluareData = { parcel: EvalParcel | null; buildings: EvalBuilding[]; unitsCount: number; target?: EvalTarget; unit?: EvalUnit | null };
export type ApartamenteData = { units: EvalUnit[] };
export type Stored = { evaluare: EvaluareData; apartamente: ApartamenteData };

// ── Разбор HTML ──

export function normLabel(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*:\s*$/, "")
    .trim();
}

type Section = { cad: string; fields: Map<string, string>; updated: string | null };

const CAD_IN_LINE = /(\d{10,11}(?:\.\d{1,4}){0,2})/;

// Секции <details>: номер объекта (первая строка с номером) и пары «Метка: значение» до блока
// контактов. Строки после «Date de contact» не читаются вовсе.
export function parseSections(html: string): Section[] {
  const out: Section[] = [];
  for (const part of html.split(/<details\b[^>]*>/i).slice(1)) {
    const lines = htmlToLines(part);
    const head = lines.find((l) => CAD_IN_LINE.test(l));
    const cad = head ? CAD_IN_LINE.exec(head)![1] : null;
    if (!cad) continue;
    const fields = new Map<string, string>();
    let updated: string | null = null;
    for (const line of lines) {
      if (/^date de contact/i.test(normLabel(line))) break;
      const i = line.indexOf(":");
      if (i <= 0) continue;
      const label = normLabel(line.slice(0, i));
      const value = line.slice(i + 1).trim();
      if (label === "data actualizarii") {
        const m = /(\d{2}\.\d{2}\.\d{4})/.exec(value);
        if (m) updated = m[1];
        continue;
      }
      if (!value || fields.has(label)) continue;
      fields.set(label, value);
    }
    out.push({ cad, fields, updated });
  }
  return out;
}

const pick = (f: Map<string, string>, ...labels: string[]): string | null => {
  for (const l of labels) {
    const v = f.get(l);
    if (v !== undefined) {
      const t = v.trim();
      return t === "" || t === "-" ? null : t;
    }
  }
  return null;
};

export function parseNumber(v: string | null): number | null {
  if (!v) return null;
  const s = v.replace(/[\s ]/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

const level = (cad: string) => (cad.match(/\./g) ?? []).length; // 0 участок, 1 строение, 2 помещение

function utilities(f: Map<string, string>): Utilities {
  return {
    energie: pick(f, "existenta sursei de energie electrica", "complet electrificata"),
    apa: pick(f, "existenta apeductului", "apeduct", "apa"),
    canalizare: pick(f, "existenta canalizarii", "canalizare"),
    gaz: pick(f, "existenta gazoductului", "gaz"),
  };
}

function toParcel(s: Section, neevaluat: boolean): EvalParcel {
  const f = s.fields;
  return {
    cad: s.cad,
    neevaluat,
    adresa: pick(f, "adresa", "adresa/locul amplasarii"),
    suprafataHa: pick(f, "suprafata conform rbi, ha"),
    modUtilizare: pick(f, "modul de utilizare real", "tipul de utilizare a terenului", "modul de utilizare"),
    drumAcces: pick(f, "drum de acces", "drumul de acces"),
    utilitati: utilities(f),
    valoare: parseNumber(pick(f, "valoarea estimata, lei")),
  };
}

function toBuilding(s: Section, neevaluat: boolean, isBlock: boolean): EvalBuilding {
  const f = s.fields;
  return {
    cad: s.cad,
    neevaluat,
    isBlock,
    adresa: pick(f, "adresa", "adresa/locul amplasarii"),
    destinatie: pick(f, "destinatia conform rbi"),
    tipUtilizare: pick(f, "tipul de utilizare", "modul de utilizare", "clasificator"),
    suprafata: pick(f, "suprafata totala interioara, m.p.", "suprafata conform rbi, m.p."),
    an: pick(f, "anul constructiei"),
    etaje: pick(f, "numarul de etaje"),
    materialPereti: pick(f, "materialul peretilor"),
    stare: pick(f, "starea blocului locativ", "starea constructiei", "starea tehnica"),
    utilitati: utilities(f),
    incalzire: pick(f, "tipul de incalzire"),
    gradFinalizare: pick(f, "gradul de finalizare"),
    valoare: parseNumber(pick(f, "valoarea estimata, lei")),
    unitsCount: 0,
  };
}

function toUnit(s: Section): EvalUnit {
  const f = s.fields;
  return {
    cad: s.cad,
    tip: pick(f, "tipul incaperii"),
    suprafata: parseNumber(pick(f, "suprafata conform rbi, m.p.")),
    etaj: pick(f, "etajul amplasarii"),
    valoare: parseNumber(pick(f, "valoarea estimata, lei")),
  };
}

type GfiFeature = { id?: string; properties?: Record<string, unknown> };

export function layerOf(f: GfiFeature): string {
  return String(f.id ?? "").split(".")[0];
}

// Ответ GetFeatureInfo (JSON) → данные нашего участка. Объекты чужих номеров отбрасываются.
export function parseEvaluare(text: string, parcelKey: string): Outcome<Stored> {
  const json = parseJson(text) as { features?: GfiFeature[] } | null;
  if (!json || !Array.isArray(json.features)) return { status: "unavailable", reason: "eval_bad_json" };

  let parcel: EvalParcel | null = null;
  const buildings = new Map<string, EvalBuilding>();
  const units = new Map<string, EvalUnit>();
  let updated: string | null = null;
  let parsedAny = false;

  for (const f of json.features) {
    const layer = layerOf(f);
    const props = f.properties ?? {};
    const code = typeof props.codcadastral === "string" ? props.codcadastral.trim() : null;
    if (code && !belongsToParcel(code, parcelKey)) continue; // слой соседнего участка
    const html = typeof props.html === "string" ? props.html : "";
    const notEval = NOT_EVAL.test(layer);
    const sections = html ? parseSections(html) : [];
    if (html && sections.length === 0 && !notEval) continue; // непонятный HTML — не используем
    if (sections.length) parsedAny = true;

    if (notEval && sections.length === 0 && code) {
      parsedAny = true;
      if (level(code) === 0 && !parcel) parcel = toParcel({ cad: code, fields: new Map(), updated: null }, true);
      else if (level(code) === 1 && !buildings.has(code)) buildings.set(code, toBuilding({ cad: code, fields: new Map(), updated: null }, true, false));
      continue;
    }
    for (const s of sections) {
      if (!belongsToParcel(s.cad, parcelKey)) continue;
      updated ??= s.updated;
      const lv = level(s.cad);
      if (lv === 0 && !parcel) parcel = toParcel(s, notEval);
      else if (lv === 1 && !buildings.has(s.cad)) buildings.set(s.cad, toBuilding(s, notEval, layer === "S1"));
      else if (lv === 2 && !units.has(s.cad)) units.set(s.cad, toUnit(s));
    }
  }

  if (!parsedAny && json.features.length > 0 && !parcel && buildings.size === 0) {
    // Ответ был, но ни один HTML не разобрался и ничего нашего нет — различаем «сломанный HTML».
    const anyOurs = json.features.some((f) => {
      const c = f.properties?.codcadastral;
      return typeof c === "string" ? belongsToParcel(c, parcelKey) : true;
    });
    if (anyOurs) return { status: "unavailable", reason: "eval_bad_html" };
  }

  const unitList = [...units.values()].sort((a, b) => a.cad.localeCompare(b.cad, "en", { numeric: true }));
  for (const b of buildings.values()) b.unitsCount = unitList.filter((u) => u.cad.startsWith(`${b.cad}.`)).length;
  if (!parcel && buildings.size === 0 && unitList.length === 0) return { status: "no_data", reason: "eval_no_match" };
  return {
    status: "ok",
    sourceDate: updated,
    data: {
      evaluare: { parcel, buildings: [...buildings.values()].sort((a, b) => a.cad.localeCompare(b.cad, "en", { numeric: true })), unitsCount: unitList.length },
      apartamente: { units: unitList },
    },
  };
}

export function gfiUrl(base: string, layers: readonly string[], point: EN, half = 2, featureCount = 20, infoFormat = "application/json"): string {
  const q = new URLSearchParams({
    service: "WMS",
    version: "1.1.1",
    request: "GetFeatureInfo",
    srs: "EPSG:4026",
    bbox: wmsBbox(point, half),
    width: "101",
    height: "101",
    x: "50",
    y: "50",
    info_format: infoFormat,
    feature_count: String(featureCount),
    layers: layers.join(","),
    query_layers: layers.join(","),
  });
  return `${base}?${q.toString()}`;
}

export const EVALUARE_TTL_DAYS = 7;

export function mergeFeatureCollections(a: string, b: string): string {
  const fa = (parseJson(a) as { features?: unknown[] } | null)?.features ?? [];
  const fb = (parseJson(b) as { features?: unknown[] } | null)?.features ?? [];
  return JSON.stringify({ type: "FeatureCollection", features: [...fa, ...fb] });
}

async function largestBuildingPoint(ctx: BlockCtx, deps: GeoFetchDeps): Promise<EN | null> {
  const { getConstructii } = await import("@/lib/geo/constructii");
  const c = await getConstructii(ctx, deps);
  const list = (c.status === "ok" ? c.data?.buildings ?? [] : []).filter((b) => b.point);
  list.sort((x, y) => (y.areaM2 ?? 0) - (x.areaM2 ?? 0));
  return list[0]?.point ?? null;
}

// Ключ кэша: участок или «участок|здание», если в номере есть здание (07.12.2026: GetFeatureInfo в точке
// участка возвращал другое здание участка — разные здания одного участка не должны затирать друг друга).
export function evalCacheKey(parcelKey: string, buildingKey: string | null): string {
  return buildingKey ? `${parcelKey}|${buildingKey.slice(parcelKey.length + 1)}` : parcelKey;
}

// Точка внутри контура здания из cladiri (или null, если здания нет / нет контура).
export function buildingPointOf(list: readonly Constructie[] | undefined, buildingKey: string): EN | null {
  return list?.find((b) => b.cad === buildingKey)?.point ?? null;
}

// Адресат — после кэша: одна запись на здание обслуживает любую квартиру в нём.
export function withTarget(s: Stored, keys: CadKeys): EvaluareData {
  if (!keys.buildingKey) return s.evaluare;
  return {
    ...s.evaluare,
    target: { buildingCad: keys.buildingKey, unitCad: keys.unitKey, buildingFound: s.evaluare.buildings.some((b) => b.cad === keys.buildingKey) },
    unit: keys.unitKey ? s.apartamente.units.find((u) => u.cad === keys.unitKey) ?? null : null,
  };
}

// Номер со зданием: запрос в точке ЭТОГО здания (cladiri, кэш 30 дней). Здания нет в cladiri или в
// ответе оценки → прежний путь по участку (интерфейс предупредит, что показаны другие постройки).
export async function getEvaluare(ctx: BlockCtx, deps: GeoFetchDeps = {}): Promise<CachedOutcome<Stored>> {
  const bKey = ctx.keys.buildingKey;
  return cached<Stored>("evaluare", evalCacheKey(ctx.parcel.key, bKey), EVALUARE_TTL_DAYS, async () => {
    if (bKey) {
      const { getConstructii } = await import("@/lib/geo/constructii");
      const c = await getConstructii(ctx, deps);
      const p = buildingPointOf(c.status === "ok" ? c.data?.buildings : undefined, bKey);
      if (p) {
        const rb = await geoFetch(gfiUrl(CONTESTARE_WMS, CONTESTARE_LAYERS, p), deps);
        if (!rb.ok) return { status: "unavailable", reason: `evalb_${rb.kind}` };
        const ob = parseEvaluare(rb.text, ctx.parcel.key);
        if (ob.status === "unavailable" || ob.data?.evaluare.buildings.some((b) => b.cad === bKey)) return ob;
      }
    }
    return evaluareByParcel(ctx, deps);
  });
}

// Прежний путь: точка участка, при отсутствии строений — одна попытка в точке самого большого строения.
async function evaluareByParcel(ctx: BlockCtx, deps: GeoFetchDeps): Promise<Outcome<Stored>> {
  const r = await geoFetch(gfiUrl(CONTESTARE_WMS, CONTESTARE_LAYERS, ctx.parcel.point), deps);
  if (!r.ok) return { status: "unavailable", reason: `eval_${r.kind}` };
  const first = parseEvaluare(r.text, ctx.parcel.key);
  if (first.status === "unavailable" || (first.data?.evaluare.buildings.length ?? 0) > 0) return first;
  // Точка участка не попала ни в одно строение (а в HTML участка строений нет): один доп. запрос
  // в точке самого большого строения участка (контуры — из блока «Construcții»).
  const point = await largestBuildingPoint(ctx, deps);
  if (!point) return first;
  const r2 = await geoFetch(gfiUrl(CONTESTARE_WMS, CONTESTARE_LAYERS, point), deps);
  if (!r2.ok) return first.status === "ok" ? first : { status: "unavailable", reason: `eval2_${r2.kind}` };
  return parseEvaluare(mergeFeatureCollections(r.text, r2.text), ctx.parcel.key);
}

HANDLERS.evaluare = async (ctx) => {
  const o = await getEvaluare(ctx);
  return { ...o, data: o.data && withTarget(o.data, ctx.keys) };
};
HANDLERS.apartamente = async (ctx) => {
  const o = await getEvaluare(ctx);
  if (o.status === "ok" && (o.data?.apartamente.units.length ?? 0) === 0) return { ...o, status: "no_data", data: undefined };
  return { ...o, data: o.data?.apartamente };
};
