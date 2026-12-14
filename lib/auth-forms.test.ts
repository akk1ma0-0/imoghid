// Структурные проверки форм входа/регистрации и страницы подтверждения (менеджеры паролей,
// «Ține-mă minte», отсутствие клиентского emailConfirmed). Читают исходники.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const src = (p: string) => readFileSync(p, "utf8");

describe("LoginForm", () => {
  const s = src("app/(auth)/login/LoginForm.tsx");
  it("поля: username/current-password, name, чекбокс «Ține-mă minте» включён по умолчанию", () => {
    assert.match(s, /name="email"[\s\S]*?autoComplete="username"/);
    assert.match(s, /name="password"[\s\S]*?autoComplete="current-password"/);
    assert.match(s, /useState\(true\)/);
    assert.match(s, /type="checkbox"/);
    assert.match(s, /Ține-mă minte/);
    assert.match(s, /remember: remember \? "1" : "0"/);
  });
  it("мёртвой ссылки «Am uitat parola» нет; баннер подтверждения есть", () => {
    assert.doesNotMatch(s, /Am uitat parola/);
    assert.match(s, /E-mail confirmat, autentificați-vă cu noul cont\./);
  });
});

describe("RegisterForm", () => {
  const s = src("app/(auth)/register/RegisterForm.tsx");
  it("name у всех полей, e-mail=username, пароли=new-password", () => {
    for (const n of ["name", "email", "phone", "password", "confirmPassword"]) assert.match(s, new RegExp(`name="${n}"`));
    assert.match(s, /autoComplete="username"/);
    assert.equal((s.match(/autoComplete="new-password"/g) ?? []).length, 2);
  });
});

describe("email-verificat", () => {
  const s = src("app/(auth)/email-verificat/page.tsx");
  it("клиент не задаёт emailConfirmed; для чужой сессии — signOut и /login?verified=1; автовхода нет", () => {
    assert.doesNotMatch(s, /update\(\s*\{/);
    assert.match(s, /signOut\(\{ redirect: false \}\)/);
    assert.match(s, /\/login\?verified=1/);
    assert.doesNotMatch(s, /signIn\(/);
  });
});

describe("verify-email route", () => {
  const s = src("app/api/auth/verify-email/route.ts");
  it("сравнивает сессию с владельцем токена, сам не входит и не выходит", () => {
    assert.match(s, /sessionRelation\(/);
    assert.doesNotMatch(s, /signIn|signOut/);
  });
});
