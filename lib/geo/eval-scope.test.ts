// К чему относятся данные оценки относительно введённого номера; тексты; введённая квартира первой.
// Сеть и БД не нужны.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EvaluareData } from "@/lib/geo/evaluare";
import { EVAL_SCOPE_TEXTS, evalScope, isTargetBuilding, otherBuildingText, targetFirst } from "@/lib/geo/eval-scope";

const base: EvaluareData = { parcel: null, buildings: [], unitsCount: 0 };
const unit = { cad: "01001100477.05.040", tip: "Apartament", suprafata: 89.8, etaj: "7", valoare: 1582659 };

describe("evalScope (0100110.477.05.040)", () => {
  it("номер без здания → none", () => {
    assert.deepEqual(evalScope(base), { kind: "none" });
  });
  it("квартира найдена → unit; здание из номера — «Întreaga clădire»", () => {
    const s = evalScope({ ...base, target: { buildingCad: "01001100477.05", unitCad: unit.cad, buildingFound: true }, unit });
    assert.deepEqual(s, { kind: "unit", buildingCad: "01001100477.05" });
    assert.equal(isTargetBuilding(s, "01001100477.05"), true);
    assert.equal(isTargetBuilding(s, "01001100477.13"), false);
  });
  it("здание есть, квартиры отдельно нет → whole_building", () => {
    const s = evalScope({ ...base, target: { buildingCad: "01001100477.05", unitCad: "01001100477.05.999", buildingFound: true }, unit: null });
    assert.deepEqual(s, { kind: "whole_building", buildingCad: "01001100477.05" });
    assert.equal(isTargetBuilding(s, "01001100477.05"), true);
  });
  it("здания из номера нет в данных → other_building, текст с номером здания; подписи «Întreaga clădire» нет", () => {
    const s = evalScope({ ...base, target: { buildingCad: "01001100477.05", unitCad: unit.cad, buildingFound: false }, unit: null });
    assert.deepEqual(s, { kind: "other_building", buildingCad: "01001100477.05" });
    assert.equal(isTargetBuilding(s, "01001100477.13"), false);
    if (s.kind === "other_building") {
      const t = otherBuildingText(s);
      assert.ok(t.includes("0100110.0477.05"), t);
      assert.ok(t.includes("nu obiectul verificat"), t);
    }
  });
  it("номер здания без квартиры, здание найдено → none (обычный вид)", () => {
    assert.deepEqual(evalScope({ ...base, target: { buildingCad: "01001100477.05", unitCad: null, buildingFound: true }, unit: null }), { kind: "none" });
  });
});

describe("тексты и порядок квартир", () => {
  it("тексты — на румынском, без пустых строк", () => {
    for (const [k, v] of Object.entries(EVAL_SCOPE_TEXTS)) {
      const s = typeof v === "function" ? v("X") : v;
      assert.ok(s.trim().length > 0, k);
      assert.doesNotMatch(s, /[а-яё]/i, k);
    }
    assert.equal(EVAL_SCOPE_TEXTS.wholeBuilding, "Întreaga clădire");
  });
  it("введённая квартира — первой, остальной порядок сохраняется; нет её — список без изменений", () => {
    const list = [{ cad: "a.002" }, { cad: "a.039" }, { cad: "a.040" }, { cad: "a.041" }];
    assert.deepEqual(targetFirst(list, "a.040").map((u) => u.cad), ["a.040", "a.002", "a.039", "a.041"]);
    assert.deepEqual(targetFirst(list, "a.999").map((u) => u.cad), ["a.002", "a.039", "a.040", "a.041"]);
    assert.deepEqual(targetFirst(list, null).map((u) => u.cad), ["a.002", "a.039", "a.040", "a.041"]);
  });
});
