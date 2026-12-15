// Поля, извлекаемые из документов одного объекта (objectIndex).
export type ExtractedFields = {
  cadastralNo: string | null;
  address: string | null;
  owner_names: string[]; // может быть несколько собственников
  area_act: string | null; // площадь по акту (передачи-приёма / права), напр. "60,1"
  area_extras: string | null; // площадь по выписке
  area_contract?: string | null; // площадь по договору (при bun viitor — проектная)
  destination?: string | null; // destinația (locativă / comercială / teren…)
  legal_basis: string | null; // temeiul dreptului
  encumbrances: string | null; // sarcini/grevări ("" если нет)
  purchase_price: string | null; // сумма из договора, как в документе (только цифры)
  purchase_currency?: string | null; // EUR | MDL | USD
  seller_is_legal_entity: boolean; // собственник — юр. лицо
};

export type DocInput = {
  fileName: string;
  fileUrl: string; // /uploads/[txId]/...
  mimeType: string;
};

// Данные из модуля «Verificare imobil» — substitut выписки RBI (по objectIndex).
// Флаги: true = există, false = nu există, null = nu s-a putut verifica (неизвестно — НЕ «нет»).
// Старые транзакции хранят только true/false — они читаются как раньше.
export type VerificareImobilData = {
  alteDrepturiReale?: boolean | null;
  notari?: boolean | null;
  interdictii?: boolean | null;
  // true — registrul nu a returnat date despre drepturi (Rights gol): null = „nu există date”, ≠ „nu există grevări”.
  drepturiFaraDate?: boolean;
  suprafata?: string;
  destinatie?: string;
  valoare?: string;
};
