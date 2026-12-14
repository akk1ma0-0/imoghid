import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseRelation, sessionRelation, verifyAction } from "@/lib/verify-outcome";

describe("sessionRelation / parseRelation", () => {
  it("та же / другая / нет сессии", () => {
    assert.equal(sessionRelation("a", "a"), "same");
    assert.equal(sessionRelation("old", "new"), "other");
    assert.equal(sessionRelation(null, "new"), "none");
    assert.equal(sessionRelation(undefined, "new"), "none");
  });
  it("неизвестное значение параметра → none (не трогаем сессию)", () => {
    assert.equal(parseRelation("same"), "same");
    assert.equal(parseRelation("other"), "other");
    assert.equal(parseRelation("x"), "none");
    assert.equal(parseRelation(null), "none");
  });
});

describe("verifyAction", () => {
  const ok = { status: "success", isChange: false } as const;
  it("регистрация: та же сессия → обновить и продолжить", () => assert.equal(verifyAction({ ...ok, relation: "same" }).kind, "refresh-and-continue"));
  it("регистрация: чужая сессия → signOut и /login", () => assert.equal(verifyAction({ ...ok, relation: "other" }).kind, "sign-out-and-login"));
  it("регистрация: нет сессии → /login (автовхода нет)", () => assert.equal(verifyAction({ ...ok, relation: "none" }).kind, "login"));
  it("смена e-mail и ошибки сессию не трогают", () => {
    assert.equal(verifyAction({ status: "success", isChange: true, relation: "other" }).kind, "stay");
    assert.equal(verifyAction({ status: "expired", isChange: false, relation: "other" }).kind, "stay");
    assert.equal(verifyAction({ status: "invalid", isChange: false, relation: "same" }).kind, "stay");
  });
});
