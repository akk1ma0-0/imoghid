import type { FlagSeverity, FlagZone } from "@prisma/client";
import type { ExtractedFields } from "@/lib/analyze/types";
import { areasDiffer } from "@/lib/analyze/area";

export type FlagInput = {
  objectIndex: number;
  code: string;
  severity: FlagSeverity;
  zone: FlagZone;
  titleRo: string;
  descriptionRo: string;
};

// Токен — инициал: одна буква («E», «E.») или цепочка «E.V.» (все части между точками — одна буква).
function isInitialToken(token: string): boolean {
  const t = token.replace(/^[,;|()]+|[,;|()]+$/g, "");
  if (!t) return false;
  const letters = t.replace(/[^\p{L}]/gu, "");
  if (letters.length === 1) return true;
  if (!t.includes(".")) return false;
  const parts = t.split(".").filter(Boolean);
  return parts.length > 0 && parts.every((p) => /^\p{L}$/u.test(p));
}

// Имя «актуализировано» = записано полностью в CAPSLOCK (без строчных букв), сколько бы слов ни было
// (имя + фамилия + отчество), И без инициалов («GALICI E.», «GALICI E.V.» → не актуализировано).
export function isAllUppercaseName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (trimmed !== trimmed.toLocaleUpperCase("ro-RO") || !/\p{L}/u.test(trimmed)) return false;
  return !trimmed.split(/\s+/).some(isInitialToken);
}

function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function norm(s: string | null | undefined): string {
  return stripDiacritics((s ?? "").toLowerCase());
}

// Имущество получено по наследству → личная собственность, согласие супруга НЕ требуется
// (Cod civil RM, art. 371 alin. 1 lit. b). Определяем по «temeiul dreptului» (legal_basis).
export function isInheritanceBasis(legalBasis: string | null | undefined): boolean {
  return /mosten|succesiun|testament/.test(norm(legalBasis));
}

// Имя собственника без служебного хвоста, который добавляет модель: «| cotă: 1/2», «| regim: devălmășie»,
// «| înregistrare provizorie», «(dezvoltator — …)», « — proprietar», «cotă 1.0». Режем по первому разделителю.
export function cleanOwnerName(raw: string): string {
  let s = (raw ?? "").trim();
  const cut = s.search(/\s*\||\s*\(|\s+[—–]\s+|\s*·|\s*;/);
  if (cut > 0) s = s.slice(0, cut);
  // «ION POPESCU, cotă 1/2», «ION POPESCU cota parte 1.0», «ION regim devălmășie» (слово «cotă» без числа — это фамилия)
  s = s.replace(/[,\s–-]+(?:cot[ăa]\s*(?:parte\s*)?[:=]?\s*\d|cota[- ]parte|regim\s*[:=]?\s*\p{L}).*$/iu, "");
  return s.trim().replace(/[,\s]+$/, "");
}

// Пояснение к собственнику из хвоста значения («înregistrare provizorie», «dezvoltator»), без долей и режима.
export function ownerNote(raw: string): string | null {
  const parts = (raw ?? "").split("|").slice(1).map((x) => x.trim()).filter((x) => x && !/^(cot[ăa]|regim)/i.test(x));
  return parts.length ? parts.join(" · ") : null;
}

// Подпись доли для экрана: «1/2» → «cotă 1/2»; devălmășie → без долей.
export function formatCota(cota: string | null | undefined): string | null {
  if (!cota) return null;
  return cota === "devălmășie" ? "devălmășie (fără cote)" : `cotă ${cota}`;
}

// Юрлицо — по форме собственности в имени (после очистки хвоста). Юрлица никогда не получают «date neactualizate».
// Короткие формы (SA, ÎI, ÎM, ÎS, ÎCS, GȚ) — только целым словом в верхнем регистре; «S.A.» с точками НЕ считается
// (неотличимо от инициалов «S. A.»); «I.I.» — только в начале имени.
const LEGAL_WORDS =
  /(?<![\p{L}\p{N}])(?:S\.?R\.?L\.?|asocia[țt]ia|cooperativa|compania|funda[țt]ia|banca|societatea|[îi]ntreprinderea|[îi]ntreprindere|prim[ăa]ria|ministerul|ООО|ЗАО|ОАО|ГП|ИП|ТОО)(?![\p{L}\p{N}])/iu;
const LEGAL_FORMS_UPPER =
  /(?<![\p{L}\p{N}])(?:SA|BC|Î\.?[IMS]\.?|Î\.?C\.?S\.?|G\.?Ț\.?)(?![\p{L}\p{N}.])/u;
export function isLegalEntityName(raw: string): boolean {
  const name = cleanOwnerName(raw);
  if (!name) return false;
  return LEGAL_WORDS.test(name) || LEGAL_FORMS_UPPER.test(name) || /^I\.I\.\s/.test(name);
}

// Извлекает имя и долю (cotă) из owner_name. Форматы модели: «NUME | cotă: 1/2», «NUME | regim: devălmășie».
// Дробь → «1/2»; devălmășie (без долей) → «devălmășie»; доли нет → null (показываем «–»). Десятичное «1.0» не доля.
export function parseOwnerCota(raw: string): { name: string; cota: string | null } {
  const frac = raw.match(/cot[ăa](?:[- ]parte)?\s*[:=]?\s*(\d+\s*\/\s*\d+)/i);
  let cota: string | null = frac ? frac[1].replace(/\s+/g, "") : null;
  if (!cota && /dev[ăa]lm[ăa][șşs]ie/i.test(raw)) cota = "devălmășie";
  const name = cleanOwnerName(raw);
  return { name: name || raw.trim(), cota };
}

// Презентация флага в UI по коду (FlagSeverity не хранит ORANGE — задаём цвет здесь).
export function flagPresentation(code: string): {
  color: "red" | "amber" | "orange" | "green" | "blue";
} {
  switch (code) {
    case "AREA_MISMATCH":
      return { color: "red" };
    case "LEGAL_ENTITY_SELLER":
      return { color: "orange" };
    case "NO_ENCUMBRANCE":
      return { color: "green" };
    default:
      return { color: "amber" };
  }
}

// Детерминированный движок флагов по извлечённым полям одного объекта.
export function generateFlags(
  fields: ExtractedFields,
  objectIndex: number,
): FlagInput[] {
  const out: FlagInput[] = [];

  // AREA_MISMATCH (red) — площади из акта и выписки не совпадают.
  if (areasDiffer(fields.area_act, fields.area_extras)) {
    out.push({
      objectIndex,
      code: "AREA_MISMATCH",
      severity: "RED",
      zone: "VERIFICARE_MANUALA",
      titleRo: `Discrepanță de suprafață: ${fields.area_extras} ↔ ${fields.area_act} m²`,
      descriptionRo: "Suprafața din extras și din act nu coincide. Clarificați înainte de notar.",
    });
  }

  // NOT_ACTUALIZED (amber) — хотя бы один физлицо-собственник записан с инициалами. Юрлица не флажим никогда.
  const stale = fields.owner_names.filter((n) => !isLegalEntityName(n) && !isAllUppercaseName(cleanOwnerName(n)));
  if (stale.length > 0) {
    out.push({
      objectIndex,
      code: "NOT_ACTUALIZED",
      severity: "AMBER",
      zone: "VERIFICARE_MANUALA",
      titleRo: `Date neactualizate: ${stale.join(", ")}`,
      descriptionRo: "Numele apare cu inițiale. Cereți actualizarea în Cadastru înainte de tranzacție.",
    });
  }

  // PRIVATIZARE_CERT (amber) — temeiul conține vânzare-cumpărare / transmitere-primire.
  const lb = norm(fields.legal_basis);
  if (lb.includes("vanzare-cumparare") || lb.includes("transmitere-primire")) {
    out.push({
      objectIndex,
      code: "PRIVATIZARE_CERT",
      severity: "AMBER",
      zone: "VERIFICARE_MANUALA",
      titleRo: "Certificat de privatizare de verificat",
      descriptionRo: "Temeiul dreptului este un contract de vânzare-cumpărare / transmitere-primire. Verificați certificatul participanților la privatizare.",
    });
  }

  // LEGAL_ENTITY_SELLER («orange», хранится как AMBER) — собственник юр. лицо.
  if (fields.seller_is_legal_entity) {
    out.push({
      objectIndex,
      code: "LEGAL_ENTITY_SELLER",
      severity: "AMBER",
      zone: "VERIFICARE_MANUALA",
      titleRo: "Vânzător — persoană juridică",
      descriptionRo: "Este necesară hotărârea fondatorilor.",
    });
  }

  // NO_ENCUMBRANCE (green) — обременений не выявлено.
  const enc = norm(fields.encumbrances);
  if (!enc || enc.includes("nu au fost identificate") || enc.includes("absente")) {
    out.push({
      objectIndex,
      code: "NO_ENCUMBRANCE",
      severity: "GREEN",
      zone: "VERIFICAT",
      titleRo:
        objectIndex === 1
          ? "Interdicții/grevări neidentificate"
          : `Interdicții/grevări neidentificate — Obiect ${objectIndex}`,
      descriptionRo: "Extrasul nu indică sechestre, ipotecă sau uzufruct. Reverificați înainte de notar.",
    });
  }

  return out;
}

// Страховка после ответа Claude: isActualized пересчитывается детерминированно по имени (без хвоста «| cotă: …»),
// флаг NOT_ACTUALIZED приводится в соответствие (старый код DATE_NEACTUALIZATE → NOT_ACTUALIZED).
type OwnerObj = {
  objectIndex: number;
  extractedFields: { fieldName: string; value: string | null; isActualized: boolean | null }[];
  flags: {
    code: string;
    severity: "RED" | "AMBER" | "GREEN";
    zone: "VERIFICAT" | "VERIFICARE_MANUALA" | "IN_AFARA_ZONEI";
    titleRo: string;
    descriptionRo: string | null;
    legalRef: string | null;
  }[];
};
export function reconcileOwnerActualization<T extends OwnerObj>(obj: T): T {
  const stale: string[] = [];
  let owners = 0;
  for (const f of obj.extractedFields) {
    if (f.fieldName !== "owner_name" || !f.value?.trim()) continue;
    owners++;
    const name = parseOwnerCota(f.value.trim()).name;
    if (isLegalEntityName(name)) {
      // Юрлицо: «actualizat/neactualizat» неприменимо — ни тега, ни флага.
      f.isActualized = null;
      continue;
    }
    f.isActualized = isAllUppercaseName(name);
    if (!f.isActualized) stale.push(name);
  }
  if (owners === 0) return obj;
  const isStaleFlag = (c: string) => c === "NOT_ACTUALIZED" || c === "DATE_NEACTUALIZATE";
  obj.flags = obj.flags.filter((fl) => !isStaleFlag(fl.code));
  if (stale.length > 0) {
    obj.flags.push({
      code: "NOT_ACTUALIZED",
      severity: "AMBER",
      zone: "VERIFICARE_MANUALA",
      titleRo: `Date neactualizate: ${stale.join(", ")}`,
      descriptionRo: "Numele apare cu inițiale sau incomplet. Cereți actualizarea în Cadastru înainte de tranzacție.",
      legalRef: "Legea cadastrului nr. 1543/1998",
    });
  }
  return obj;
}
