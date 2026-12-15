import type { FlagSeverity, FlagZone } from "@prisma/client";
import type { ExtractedFields } from "@/lib/analyze/types";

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

// Извлекает долю (cotă) из значения owner_name. Claude по §3 добавляет к имени
// «| cotă: 1/2», когда доля указана в документах. Если доли нет → null (показываем «–»).
export function parseOwnerCota(raw: string): { name: string; cota: string | null } {
  const m = raw.match(/cot[ăa]\s*[:=]?\s*(\d+\s*\/\s*\d+)/i);
  const cota = m ? m[1].replace(/\s+/g, "") : null;
  const name = raw
    .replace(/[|·,;–-]*\s*cot[ăa]\s*[:=]?\s*\d+\s*\/\s*\d+.*/i, "")
    .trim();
  return { name: name || raw.trim(), cota };
}

function parseArea(s: string | null): number | null {
  if (!s) return null;
  const cleaned = s.replace(",", ".").replace(/[^\d.]/g, "");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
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
  const a1 = parseArea(fields.area_act);
  const a2 = parseArea(fields.area_extras);
  if (a1 !== null && a2 !== null && Math.abs(a1 - a2) > 0.05) {
    out.push({
      objectIndex,
      code: "AREA_MISMATCH",
      severity: "RED",
      zone: "VERIFICARE_MANUALA",
      titleRo: `Discrepanță de suprafață: ${fields.area_extras} ↔ ${fields.area_act} m²`,
      descriptionRo:
        "Datele din extras și actul de drept nu coincid. Necesită clarificare înainte de notar.",
    });
  }

  // NOT_ACTUALIZED (amber) — хотя бы один собственник записан с инициалами.
  const stale = fields.owner_names.filter((n) => !isAllUppercaseName(n));
  if (stale.length > 0) {
    out.push({
      objectIndex,
      code: "NOT_ACTUALIZED",
      severity: "AMBER",
      zone: "VERIFICARE_MANUALA",
      titleRo: `Date neactualizate: ${stale.join(", ")}`,
      descriptionRo:
        "Înregistrarea conține inițiale în loc de numele complet. Este necesară actualizarea în Cadastru înainte de tranzacție.",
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
      titleRo:
        "Verificați existența certificatului privind participanții la privatizare",
      descriptionRo:
        "Temeiul dreptului — Contract de vânzare-cumpărare / transmitere-primire. Este necesar să verificați existența certificatului privind participanții la privatizare.",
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
      descriptionRo:
        "Sunt necesare: hotărârea fondatorilor și verificarea împuternicirilor reprezentantului.",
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
      descriptionRo:
        "Conform extras: sechestre, ipotecă, uzufruct — absente. Reverificați înainte de notar.",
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
      descriptionRo:
        "Înregistrarea conține inițiale sau nume neactualizat în loc de numele complet. Este necesară actualizarea în Cadastru înainte de tranzacție.",
      legalRef: "Legea cadastrului nr. 1543/1998",
    });
  }
  return obj;
}
