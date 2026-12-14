// Константы сессии (edge-safe: без Node-зависимостей — импортируется из auth.config.ts / middleware).

// Срок JWT и cookie с «Ține-mă minte» (и для старых токенов без claim rm).
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;

// Без «Ține-mă minte»: сессия считается истёкшей после стольких мс бездействия. Срок отсчитывается
// от iat токена, а Auth.js перевыпускает токен при каждом чтении сессии → скользящее окно.
// Это серверное ограничение: cookie остаётся постоянной (Auth.js v5 не умеет сессионную cookie
// по входу), но по истечении 12 ч бездействия токен отвергается и cookie очищается.
export const REMEMBER_ME_IDLE_MS = 12 * 60 * 60 * 1000;

// Признак «Ține-mă minte» из полей signIn: только явный "0"/"false" отключает (по умолчанию — включено).
export function parseRemember(raw: unknown): boolean {
  return !(raw === "0" || raw === "false" || raw === false);
}

// true → токен без «Ține-mă minte» простаивал дольше лимита. Токены без rm (выданные до этой
// функции) и с rm=true не ограничиваются. iat — секунды (JWT); нет iat → не ограничиваем.
export function isIdleExpired(token: { rm?: unknown; iat?: unknown }, nowMs: number = Date.now()): boolean {
  if (token.rm !== false) return false;
  if (typeof token.iat !== "number") return false;
  return nowMs - token.iat * 1000 > REMEMBER_ME_IDLE_MS;
}
