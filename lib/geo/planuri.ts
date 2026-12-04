// «Planuri urbanistice (PUZ/PUD)»: gislocal apl:s0100_urban_planning_doc (только мун. Кишинёв) по
// пересечению с полигоном участка.
//
// Персональные данные: из описания берутся ТОЛЬКО поля из белого списка — tip, zona (codul
// urbanistic), etapa, decizie (номер и дата). Denumirea, Adresa, Beneficiar, Proiectant, Autorii,
// Notă и всё прочее отбрасываются при разборе, до кэша и логов, и никуда не сохраняются.

import { cached, type Outcome } from "@/lib/geo/cache";
import { intersecting, type GisFeature } from "@/lib/geo/gislocal";
import { normLabel } from "@/lib/geo/evaluare";
import { htmlToLines } from "@/lib/geo/sanitize";
import { HANDLERS, type BlockCtx } from "@/lib/geo/run";
import type { GeoFetchDeps } from "@/lib/geo/http";

export const PLANNING_LAYER = "s0100_urban_planning_doc";
export const PLANNING_UATS = new Set(["0100"]);

export type PlanDoc = { tip: string | null; zona: string | null; etapa: string | null; decizie: { nr: string; data: string } | null };
export type PlanuriData = { docs: PlanDoc[]; multiple: boolean };

const TIP_RE = /^(PUZ|PUD|PUG)$/i;
// Код зоны: заглавные буквы + цифры (R6, C5, R3a), можно несколько через запятую/слэш.
const ZONA_RE = /^[A-Z]{1,3}\d{0,2}[a-z]?(?:\s*[,;/]\s*[A-Z]{1,3}\d{0,2}[a-z]?)*$/;
// Этап — короткая строка, в которой есть слово статуса процедуры (иначе не показываем вовсе).
const ETAPA_RE = /^[\p{L} .\-]{1,40}$/u;
const ETAPA_WORDS = /(aprobat|elaborare|consult|aviz|respins|retras|examinare|dezbatere|anulat|lucru|proiect)/i;
const DECIZIE_RE = /(?:decizi[ae]|hot[ăa]r[âa]rea)\s*(?:nr\.?)?\s*([0-9][0-9A-Za-z/\-.]{0,20})\s*din\s*(\d{2}\.\d{2}\.\d{4})/i;

// Строки «Метка : значение» → только белый список. Остальное не читается в результат.
export function parsePlanDoc(f: GisFeature): PlanDoc {
  const p = f.properties ?? {};
  const doc: PlanDoc = { tip: null, zona: null, etapa: null, decizie: null };
  const tipProp = typeof p.tip_doc === "string" ? p.tip_doc.trim() : "";
  if (TIP_RE.test(tipProp)) doc.tip = tipProp.toUpperCase();
  for (const line of htmlToLines(typeof p.description === "string" ? p.description : "")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const label = normLabel(line.slice(0, i));
    const value = line.slice(i + 1).trim();
    if (label === "tipul" && !doc.tip && TIP_RE.test(value)) doc.tip = value.toUpperCase();
    else if (label === "codul urbanistic" && ZONA_RE.test(value)) doc.zona = value;
    else if (label === "etapa" && ETAPA_RE.test(value) && ETAPA_WORDS.test(value)) doc.etapa = value;
    else if (label === "aprobat") {
      const m = DECIZIE_RE.exec(value);
      if (m) doc.decizie = { nr: m[1], data: m[2] };
    }
  }
  return doc;
}

export function parsePlanuri(features: GisFeature[]): Outcome<PlanuriData> {
  const docs: PlanDoc[] = [];
  const seen = new Set<string>();
  for (const f of features) {
    const d = parsePlanDoc(f);
    if (!d.tip && !d.zona && !d.etapa && !d.decizie) continue;
    const k = JSON.stringify(d);
    if (seen.has(k)) continue;
    seen.add(k);
    docs.push(d);
  }
  if (!docs.length) return { status: "no_data", reason: "plan_none" };
  return { status: "ok", data: { docs, multiple: docs.length > 1 } };
}

export const PLANURI_TTL_DAYS = 7;

export async function getPlanuri(ctx: BlockCtx, deps: GeoFetchDeps = {}) {
  return cached<PlanuriData>("planuri", ctx.parcel.key, PLANURI_TTL_DAYS, async () => {
    if (!PLANNING_UATS.has(ctx.keys.uat)) return { status: "no_data", reason: "plan_not_covered" };
    const feats = await intersecting(PLANNING_LAYER, ctx.parcel.ring, deps);
    if (!feats) return { status: "unavailable", reason: "plan_query" };
    return parsePlanuri(feats);
  });
}

HANDLERS.planuri = (ctx) => getPlanuri(ctx);
