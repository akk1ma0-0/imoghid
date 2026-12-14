// «Ține-mă minte»: разбор поля, лимит бездействия 12 ч, поведение jwt-колбэка (claim rm, emailConfirmed
// не принимается от клиента). Без БД.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { REMEMBER_ME_IDLE_MS, isIdleExpired, parseRemember } from "@/lib/auth-config";
import { authConfig } from "@/auth.config";

const H = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const iat = (ago: number) => Math.floor((NOW - ago) / 1000);

describe("parseRemember", () => {
  it("по умолчанию включено; только явный 0/false выключает", () => {
    assert.equal(parseRemember(undefined), true);
    assert.equal(parseRemember("1"), true);
    assert.equal(parseRemember("on"), true);
    assert.equal(parseRemember("0"), false);
    assert.equal(parseRemember("false"), false);
    assert.equal(parseRemember(false), false);
  });
});

describe("isIdleExpired", () => {
  it("лимит 12 часов", () => assert.equal(REMEMBER_ME_IDLE_MS, 12 * H));
  it("rm=false: старше 12 ч → истёк, моложе → нет", () => {
    assert.equal(isIdleExpired({ rm: false, iat: iat(12 * H + 5000) }, NOW), true);
    assert.equal(isIdleExpired({ rm: false, iat: iat(11 * H) }, NOW), false);
  });
  it("rm=true и токен без rm (старые сессии) не ограничиваются", () => {
    assert.equal(isIdleExpired({ rm: true, iat: iat(29 * 24 * H) }, NOW), false);
    assert.equal(isIdleExpired({ iat: iat(29 * 24 * H) }, NOW), false);
  });
  it("rm=false без iat → не ограничиваем", () => assert.equal(isIdleExpired({ rm: false }, NOW), false));
});

describe("jwt-колбэк (auth.config.ts)", () => {
  const jwt = authConfig.callbacks.jwt as (p: Record<string, unknown>) => Record<string, unknown> | null;
  const user = { id: "u1", plan: null, planActive: false, emailConfirmed: false, role: "AGENT", sessionVersion: 0, hasSingleAccess: false, isAgencyOwner: false };

  it("вход: remember=false → rm=false; true/нет → rm=true", () => {
    assert.equal(jwt({ token: {}, user: { ...user, remember: false } })!.rm, false);
    assert.equal(jwt({ token: {}, user: { ...user, remember: true } })!.rm, true);
    assert.equal(jwt({ token: {}, user })!.rm, true);
  });
  it("rm=false и простой больше 12 ч → null; с rm=true — токен жив", () => {
    const old = Math.floor((Date.now() - 13 * H) / 1000);
    assert.equal(jwt({ token: { id: "u1", rm: false, iat: old } }), null);
    assert.notEqual(jwt({ token: { id: "u1", rm: true, iat: old } }), null);
    assert.notEqual(jwt({ token: { id: "u1", iat: old } }), null);
  });
  it("update() от клиента не меняет emailConfirmed", () => {
    const t = jwt({ token: { id: "u1", emailConfirmed: false }, trigger: "update", session: { emailConfirmed: true } })!;
    assert.equal(t.emailConfirmed, false);
  });
});
