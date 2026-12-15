// Защитный слой: тексты флагов (в первую очередь ответы модели) не должны содержать технических артефактов —
// имён переменных, «=true», заглушек («descriptionRo urmează»), английских true/false/null, непарных кавычек „…”.

const IDENT_LABELS: Record<string, string> = {
  alteDrepturiReale: "alte drepturi reale",
  notari: "notări",
  interdictii: "interdicții",
  drepturiFaraDate: "lipsa datelor despre drepturi",
  suprafata: "suprafață",
  destinatie: "destinație",
  valoare: "valoare",
};
const TECH_IDENTS = [
  "descriptionRo", "titleRo", "isActualized", "fieldName", "objectIndex", "extractedFields",
  "overallStatus", "legalRef", "sourceDocId", "owner_name", "area_act", "area_extras", "area_contract",
  "purchase_price", "purchase_currency", "legal_basis", "cadastralNo",
];

function balanceQuotes(s: string): string {
  let out = "";
  let depth = 0;
  for (const ch of s) {
    if (ch === "„") {
      depth++;
      out += ch;
    } else if (ch === "”" || ch === "“") {
      if (depth > 0) {
        depth--;
        out += "”";
      } // закрывающая без открывающей — отбрасываем
    } else if (ch === '"') {
      if (depth > 0) {
        depth--;
        out += "”";
      } else {
        depth++;
        out += "„";
      }
    } else out += ch;
  }
  if (depth > 0) out = out.replace(/\s+$/, "") + "”".repeat(depth);
  return out;
}

export function cleanFlagText(raw: string | null | undefined): string {
  if (!raw) return "";
  let s = String(raw);
  // «alteDrepturiReale = true» / «notari=false» и т.п. → убираем целиком
  s = s.replace(/\b[A-Za-z_][A-Za-z0-9_]*\s*=\s*(?:true|false|null)\b/g, " ");
  // известные имена → человеческие слова; остальные технические — убираем
  for (const [k, v] of Object.entries(IDENT_LABELS)) s = s.replace(new RegExp(`\\b${k}\\b`, "g"), v);
  for (const k of TECH_IDENTS) s = s.replace(new RegExp(`\\b${k}\\b`, "g"), " ");
  // заглушки и голые литералы
  s = s.replace(/<[^<>\n]{0,40}>/g, " ").replace(/\[\.\.\.\]|\[…\]/g, " ");
  s = s.replace(/\b(?:TODO|TBD|N\/A|undefined)\b/gi, " ");
  s = s.replace(/\b(?:true|false|null)\b/g, " ");
  s = s.replace(/^\s*(?:urmează|\.{3}|…)\s*\.?\s*$/i, "");
  s = s.replace(/\s+([,.;:!?])/g, "$1").replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
  s = s.replace(/^[\s,;:–—-]+/, "").trim();
  if (!/\p{L}/u.test(s)) return "";
  return balanceQuotes(s);
}

// Запасные тексты, если после очистки пусто.
export const FALLBACK_FLAG_TITLE = "Punct de verificat manual";

export function cleanFlagTitle(raw: string | null | undefined): string {
  return cleanFlagText(raw) || FALLBACK_FLAG_TITLE;
}

// Длинные описания не обрезаем, но видим в логе (юрист просит 1–2 короткие фразы).
export const LONG_DESCRIPTION_CHARS = 300;
