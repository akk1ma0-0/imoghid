import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CAD_NUMBER_RE, CAD_SEARCH_PLACEHOLDER, cadSearchHints } from "@/lib/cadastru-config";

describe("подсказка под полем поиска", () => {
  it("поиск по адресу выключен → только пример номера", () => {
    assert.deepEqual(cadSearchHints(false), ["Exemplu: 0100111.0111.01.0111"]);
  });
  it("поиск по адресу включён → номер и адрес", () => {
    assert.deepEqual(cadSearchHints(true), ["Exemplu: 0100111.0111.01.0111", "Exemplu: mun. Chișinău, bd. Decebal 99"]);
  });
  it("пример номера проходит маску; placeholder — «Număr cadastral»", () => {
    assert.ok(CAD_NUMBER_RE.test("0100111.0111.01.0111"));
    assert.equal(CAD_SEARCH_PLACEHOLDER, "Număr cadastral");
  });
});
