// Тексты поиска по адресу (румынский). Без серверных зависимостей — импортируется и роутом, и
// клиентским AddressSearch.tsx. Единый список строк для проверки Людмилой.

import type { NormalizeFail } from "@/lib/geo/address";
import { GEO_DEMO_TEXT, SOURCE_GEODATA } from "@/lib/geo/blocks-meta";

export const SEARCH_SOURCE = SOURCE_GEODATA;

export const SEARCH_TEXTS = {
  openLink: "Caută după adresă",
  closeLink: "Închide căutarea după adresă",
  panelLabel: "Căutare după adresă",
  inputLabel: "Adresa",
  placeholder: "Ex.: Chișinău, bd. Decebal 99",
  button: "Caută",
  helper:
    "Introduceți localitatea, strada și numărul casei. Căutarea este gratuită și nu consumă verificări; numărul cadastral se confirmă prin verificarea în registru.",
  loading: "Se caută…",
  empty: "Nu am găsit adresa. Verificați denumirea străzii și numărul.",
  unavailable: "Date indisponibile. Încercați mai târziu.",
  demo: GEO_DEMO_TEXT,
  noParcel: "Terenul nu a fost găsit pentru această adresă",
  use: "Folosește numărul",
  picked: "Numărul cadastral a fost completat. Apăsați „Căutați →” pentru a verifica obiectul în registru.",
  rateMinute: "Prea multe căutări. Încercați peste un minut.",
  rateDay: "Ați atins limita zilnică de căutări. Reveniți mâine.",
  networkError: "Căutarea nu a putut fi efectuată. Încercați din nou.",
  invalidEmpty: "Introduceți adresa.",
  invalidLong: "Adresa este prea lungă.",
  invalidCyrillic: "Introduceți adresa cu litere latine, în limba română.",
  invalidVague: "Introduceți cel puțin denumirea străzii sau a localității.",
  caution:
    "Numărul cadastral al terenului este determinat după poziția adresei pe hartă; în cazuri limită poate diferi. Confirmați prin verificarea în registru.",
} as const;

export function totalNote(shown: number, total: number | null): string | null {
  return total != null && total > shown
    ? `Se afișează primele ${shown} din ${total} rezultate. Precizați localitatea sau numărul casei.`
    : null;
}

export function normalizeFailText(reason: NormalizeFail): string {
  switch (reason) {
    case "empty":
      return SEARCH_TEXTS.invalidEmpty;
    case "too_long":
      return SEARCH_TEXTS.invalidLong;
    case "cyrillic":
      return SEARCH_TEXTS.invalidCyrillic;
    case "too_vague":
      return SEARCH_TEXTS.invalidVague;
  }
}

export type SearchCandidate = { address: string; cad: string | null };
export type SearchResponse = {
  status: "ok" | "no_data" | "unavailable";
  demo?: true;
  items?: SearchCandidate[];
  total?: number | null;
  sourceDate: string | null;
  consultedAt: string;
};
