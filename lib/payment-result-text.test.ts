import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { paymentResultText } from "@/lib/payment-result-text";

describe("текст /payment-result по типу платежа", () => {
  it("подписка и места агентства — «abonamentul se activează»", () => {
    for (const p of ["SUBSCRIPTION", "AGENCY_SEATS", "AGENCY_TOPUP"]) {
      const t = paymentResultText(p);
      assert.match(t.lead("123"), /abonamentul se activează/);
      assert.match(t.lead("123"), /\(nr\. 123\)/);
      assert.match(t.hint, /planul/);
    }
  });
  it("O accesare, sobre-limit и неизвестный тип — нейтрально, про доступ, без «abonament»", () => {
    for (const p of ["SINGLE_ACCESS", "OVERAGE", null, undefined, "SOMETHING"]) {
      const t = paymentResultText(p);
      assert.match(t.lead(), /accesul se activează/);
      assert.doesNotMatch(t.lead() + t.hint, /abonament|planul/i);
      assert.doesNotMatch(t.lead(), /nr\./);
    }
  });
});
