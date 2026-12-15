// Выравнивание таблицы legal_rules с кодами из docs/imoghid-reference.md (раздел 3).
// ТОЛЬКО добавление отсутствующих кодов: upsert по `code` с пустым update — уже существующие записи
// (в том числе отредактированные вручную в БД) НЕ перезаписываются. Миграции нет.
//
// Запуск вручную, по решению владельца, после снимка БД:
//   npx tsx prisma/seed-legal-rules.ts
// Скрипт НЕ вызывается из `build`, `seed.ts` или деплоя.
import { PrismaClient } from "@prisma/client";

export type LegalRuleSeed = {
  code: string;
  titleRo: string;
  descriptionRo: string;
  legalActRo: string;
  legalActUrl: string | null;
  severity: "RED" | "AMBER" | "GREEN";
  zone: "VERIFICAT" | "VERIFICARE_MANUALA" | "IN_AFARA_ZONEI";
};

const CADASTRU = {
  legalActRo: "Legea cadastrului bunurilor imobile nr. 1543/1998",
  legalActUrl: "https://www.legis.md/cautare/getResults?doc_id=150224&lang=ro",
};
const COD_CIVIL = {
  legalActRo: "Codul civil nr. 1107/2002",
  legalActUrl: "https://www.legis.md/cautare/getResults?doc_id=150498&lang=ro",
};
const COD_FAMILIEI = {
  legalActRo: "Codul familiei",
  legalActUrl: "https://www.legis.md/cautare/getResults?doc_id=13266&lang=ro",
};

export const LEGAL_RULE_SEEDS: LegalRuleSeed[] = [
  {
    code: "MARRIED_CONSENT_NEEDED",
    titleRo: "Acordul soțului",
    descriptionRo: "La proprietate comună în devălmășie, acordul soțului este obligatoriu.",
    ...COD_FAMILIEI,
    severity: "RED",
    zone: "VERIFICARE_MANUALA",
  },
  {
    code: "MINOR_OWNER",
    titleRo: "Proprietar minor",
    descriptionRo: "Pentru un proprietar minor este necesară autorizația autorității tutelare.",
    ...COD_FAMILIEI,
    severity: "RED",
    zone: "VERIFICARE_MANUALA",
  },
  {
    code: "NO_EXTRAS_RBI",
    titleRo: "Lipsește extrasul din RBI",
    descriptionRo: "Fără extras, proprietarul se stabilește doar după actele din pachet. Solicitați extrasul oficial.",
    ...CADASTRU,
    severity: "AMBER",
    zone: "VERIFICARE_MANUALA",
  },
  {
    code: "ENCUMBRANCE_FOUND",
    titleRo: "Există grevări",
    descriptionRo: "Sechestru, ipotecă, uzufruct sau interdicții pot bloca tranzacția. Clarificați înainte de notar.",
    ...CADASTRU,
    severity: "RED",
    zone: "VERIFICARE_MANUALA",
  },
  {
    code: "FUTURE_GOOD_CONTRACT_NO_HANDOVER",
    titleRo: "Contract pe bun viitor fără act de predare-primire",
    descriptionRo: "Extrasul arată deja unitatea finalizată. Verificați actul de predare-primire și recepția.",
    ...COD_CIVIL,
    severity: "RED",
    zone: "VERIFICARE_MANUALA",
  },
  {
    code: "MISSING_BASIS_DOC",
    titleRo: "Lipsește documentul-temei",
    descriptionRo: "Extrasul citează un act care nu este în pachet. Solicitați documentul.",
    ...CADASTRU,
    severity: "RED",
    zone: "VERIFICARE_MANUALA",
  },
  {
    code: "PAYMENT_DECLARATION_CHECK",
    titleRo: "Achitarea integrală de confirmat",
    descriptionRo: "În RBI figurează proprietar unic, fără rezervă. Posibil prețul a fost achitat integral. Confirmați achitarea integrală.",
    ...COD_CIVIL,
    severity: "AMBER",
    zone: "VERIFICARE_MANUALA",
  },
];

async function main() {
  const prisma = new PrismaClient();
  try {
    for (const rule of LEGAL_RULE_SEEDS) {
      await prisma.legalRule.upsert({ where: { code: rule.code }, update: {}, create: rule });
    }
    console.log("legal_rules: verificate/adăugate", LEGAL_RULE_SEEDS.map((r) => r.code).join(", "));
  } finally {
    await prisma.$disconnect();
  }
}

// Rulează doar la apel direct (nu la import din teste).
if (process.argv[1] && /seed-legal-rules\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
