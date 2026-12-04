// Гео-блоки «Verificare imobil»: названия, источники, дисклеймеры. Без серверных зависимостей —
// импортируется и клиентом (GeoBlocks.tsx), и роутом /api/geo/[block].

export const GEO_BLOCKS = ["evaluare", "apartamente", "constructii", "zonare", "planuri", "riscuri", "sol"] as const;
export type GeoBlockId = (typeof GEO_BLOCKS)[number];

export function isGeoBlock(v: unknown): v is GeoBlockId {
  return typeof v === "string" && (GEO_BLOCKS as readonly string[]).includes(v);
}

export const SOURCE_GEODATA_CBI = "geodata.gov.md (AGCC / IP CBI)";
export const SOURCE_GEODATA = "geodata.gov.md (AGCC)";
export const SOURCE_GISLOCAL = "gislocal.md";
export const SOURCE_SOLURI = "soluri.gov.md";

export const BLOCK_META: Record<GeoBlockId, { title: string; source: string; extra: string[] }> = {
  evaluare: { title: "Evaluare fiscală", source: SOURCE_GEODATA_CBI, extra: ["Valoare estimată în scopul impozitării, nu valoare de piață."] },
  apartamente: { title: "Apartamente", source: SOURCE_GEODATA_CBI, extra: ["Valoare estimată în scopul impozitării, nu valoare de piață."] },
  constructii: { title: "Construcții pe lot", source: SOURCE_GEODATA, extra: [] },
  zonare: {
    title: "Ce se poate construi",
    source: SOURCE_GISLOCAL,
    extra: ["Pentru unele zone planurile urbanistice nu sunt încă aprobate; informația poate diferi."],
  },
  planuri: {
    title: "Planuri urbanistice (PUZ/PUD)",
    source: SOURCE_GISLOCAL,
    extra: ["Pentru unele zone planurile urbanistice nu sunt încă aprobate; informația poate diferi."],
  },
  riscuri: { title: "Riscuri", source: `${SOURCE_GEODATA}, ${SOURCE_GISLOCAL}`, extra: [] },
  sol: { title: "Sol", source: SOURCE_SOLURI, extra: [] },
};

export const GEO_UNAVAILABLE_TEXT = "Date indisponibile.";
export const GEO_DEMO_TEXT = "Date indisponibile în modul demo.";
export const GEO_NOT_FOUND_TEXT = "Date indisponibile: terenul nu a fost găsit în datele deschise.";

// «04.12.2026» в часовом поясе Кишинёва.
export function fmtDateRo(d: Date | string): string {
  const x = typeof d === "string" ? new Date(d) : d;
  return new Intl.DateTimeFormat("ro-RO", { timeZone: "Europe/Chisinau", day: "2-digit", month: "2-digit", year: "numeric" }).format(x);
}

// Основная строка дисклеймера. Если источник дату не указывает — «consultat la <data запроса>».
export function disclaimerLine(source: string, sourceDate: string | null | undefined, consultedAt: Date | string): string {
  const when = sourceDate
    ? `actualizate la ${sourceDate}`
    : `Data actualizării nu este indicată de sursă; consultat la ${fmtDateRo(consultedAt)}`;
  return sourceDate
    ? `Cu titlu informativ. Date deschise: ${source}, ${when}. Pot diferi de situația reală.`
    : `Cu titlu informativ. Date deschise: ${source}. ${when}. Pot diferi de situația reală.`;
}
