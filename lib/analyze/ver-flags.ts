// Данные «Verificare imobil»: (1) флаги, которые создаёт код; (2) описание для модели.
// Все строки — для пользователя / модели: короткие, на румынском, без имён переменных и «=true».
import { CAD_NO_RIGHTS_DATA_TEXT } from "@/lib/cadastru-config";
import type { VerificareImobilData } from "@/lib/analyze/types";

export type VerFlag = {
  code: string;
  severity: "AMBER" | "RED";
  titleRo: string;
  descriptionRo: string;
};

// Три состояния: true → «există» (конкретный сигнал); null → «nu s-a putut verifica»
// (AMBER, а НЕ «нет»); false/undefined → сигнала нет (старые транзакции хранят только true/false).
export function buildVerFlags(ver: VerificareImobilData): VerFlag[] {
  // Реестр не вернул данных о правах (пустой Rights) — текст «нет данных», а не «не смогли проверить».
  const unk = (def: string) => (ver.drepturiFaraDate === true ? `${CAD_NO_RIGHTS_DATA_TEXT}.` : def);
  const all: (VerFlag & { on: boolean })[] = [
    { on: ver.alteDrepturiReale === true, code: "VER_ALTE_DREPTURI", severity: "AMBER", titleRo: "Există alte drepturi reale", descriptionRo: "Registrul indică alte drepturi reale. Clarificați natura lor înainte de notar." },
    { on: ver.notari === true, code: "VER_NOTARI", severity: "AMBER", titleRo: "Există notări în registru", descriptionRo: "Registrul indică notări. Verificați conținutul lor în extras." },
    { on: ver.interdictii === true, code: "VER_INTERDICTII", severity: "RED", titleRo: "Există interdicții", descriptionRo: "Interdicțiile pot bloca tranzacția. Clarificați-le înainte de notar." },
    { on: ver.alteDrepturiReale === null, code: "VER_ALTE_DREPTURI_NEVERIFICAT", severity: "AMBER", titleRo: "Alte drepturi reale: de verificat", descriptionRo: unk("Nu s-a putut verifica. Solicitați extrasul din RBI.") },
    { on: ver.notari === null, code: "VER_NOTARI_NEVERIFICAT", severity: "AMBER", titleRo: "Notări: de verificat", descriptionRo: unk("Nu s-a putut verifica. Solicitați extrasul din RBI.") },
    { on: ver.interdictii === null, code: "VER_INTERDICTII_NEVERIFICAT", severity: "AMBER", titleRo: "Interdicții: de verificat", descriptionRo: unk("Nu s-a putut verifica. Solicitați extrasul din RBI înainte de notar.") },
  ];
  return all.filter((f) => f.on).map(({ on: _on, ...f }) => f);
}

function triState(v: boolean | null | undefined): string {
  if (v === true) return "există";
  if (v === false) return "nu există";
  return "necunoscut (nu s-a putut verifica; NU înseamnă „nu există”)";
}

// Текст-контекст для модели: описательные формулировки, без JSON-имён и «true/false».
export function describeVerificare(ver: VerificareImobilData, objectIndex: number): string {
  const lines = [
    `Date din Verificare imobil (substitut extras RBI) pentru Obiect ${objectIndex}:`,
    `- Alte drepturi reale: ${triState(ver.alteDrepturiReale)}`,
    `- Notări: ${triState(ver.notari)}`,
    `- Interdicții: ${triState(ver.interdictii)}`,
  ];
  if (ver.drepturiFaraDate === true) {
    lines.push("- Registrul nu a returnat date despre drepturi: „nu există date”, NU „nu există grevări”.");
  }
  if (ver.suprafata) lines.push(`- Suprafață: ${ver.suprafata}`);
  if (ver.destinatie) lines.push(`- Destinație: ${ver.destinatie}`);
  if (ver.valoare) lines.push(`- Valoare: ${ver.valoare}`);
  return lines.join("\n");
}
