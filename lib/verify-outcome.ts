// Что делать странице /email-verificat после перехода по ссылке из письма.
// Токен подтверждает ТОТ аккаунт, на который выдан, независимо от текущей сессии (route.ts).
// Сессию страница трогает только по признаку `as`, который выставляет сервер:
//   same  — в браузере сессия владельца токена;
//   other — сессия ДРУГОГО пользователя → клиентский signOut и вход на /login?verified=1;
//   none  — сессии нет.
// Автовхода по ссылке нет (ссылка не должна работать как пароль).

export type SessionRelation = "same" | "other" | "none";

export function sessionRelation(sessionUserId: string | null | undefined, tokenOwnerId: string): SessionRelation {
  if (!sessionUserId) return "none";
  return sessionUserId === tokenOwnerId ? "same" : "other";
}

export function parseRelation(raw: string | null): SessionRelation {
  return raw === "same" || raw === "other" ? raw : "none";
}

export type VerifyAction =
  | { kind: "refresh-and-continue" } // та же сессия: перечитать (emailConfirmed из БД) → /app/pending
  | { kind: "sign-out-and-login" } // чужая сессия: signOut → /login?verified=1
  | { kind: "login" } // нет сессии: → /login?verified=1
  | { kind: "stay" }; // показать экран (ошибка / смена e-mail)

export function verifyAction(p: { status: string; isChange: boolean; relation: SessionRelation }): VerifyAction {
  if (p.status !== "success" || p.isChange) return { kind: "stay" };
  if (p.relation === "same") return { kind: "refresh-and-continue" };
  if (p.relation === "other") return { kind: "sign-out-and-login" };
  return { kind: "login" };
}
