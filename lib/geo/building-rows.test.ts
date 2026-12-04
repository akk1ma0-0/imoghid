import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildingRows } from "@/lib/geo/building-rows";
import type { EvalBuilding } from "@/lib/geo/evaluare";

const base: EvalBuilding = {
  cad: "01004210105.01",
  neevaluat: false,
  isBlock: false,
  adresa: null,
  destinatie: null,
  tipUtilizare: null,
  suprafata: "120.5",
  an: null,
  etaje: null,
  materialPereti: null,
  stare: null,
  utilitati: { energie: null, apa: null, canalizare: null, gaz: null },
  incalzire: null,
  gradFinalizare: null,
  valoare: null,
  unitsCount: 0,
};

describe("карточка строения (Evaluare fiscală)", () => {
  it("площадь подписана «Suprafața totală, m.p.»", () => {
    const rows = buildingRows(base);
    assert.deepEqual(rows[0], ["Suprafața totală, m.p.", "120.5"]);
    assert.ok(!rows.some(([k]) => k === "Suprafața, m.p."));
  });

  it("нет оценки — строки «Valoarea estimată» нет ни у обычного строения, ни у блока", () => {
    for (const isBlock of [false, true]) {
      const rows = buildingRows({ ...base, isBlock, valoare: null });
      assert.ok(!rows.some(([k]) => k === "Valoarea estimată"), `isBlock=${isBlock}`);
      assert.ok(!rows.some(([, v]) => v === "—"));
    }
  });

  it("есть оценка — строка показывается", () => {
    for (const isBlock of [false, true]) {
      const rows = buildingRows({ ...base, isBlock, valoare: 1500000 });
      const r = rows.find(([k]) => k === "Valoarea estimată");
      assert.ok(r && r[1].endsWith(" lei") && r[1].includes("1"), JSON.stringify(r));
    }
  });
});
