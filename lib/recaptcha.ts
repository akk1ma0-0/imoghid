import { NextResponse } from "next/server";

import { clientIp } from "@/lib/http-meta";

// Google reCAPTCHA v2 (checkbox) на оплате CyberSource (рекомендация банка против перебора карт).
// Включена только если заданы ОБЕ переменные: RECAPTCHA_SECRET_KEY (сервер) и
// NEXT_PUBLIC_RECAPTCHA_SITE_KEY (клиент; вшивается при сборке — после добавления нужен новый деплой).
// Нет обеих — пропуск, Google не вызывается. Ровно одна — ошибка конфигурации и отказ (не тихий пропуск).
// Недоступность Google, таймаут, сбой сети — fail-closed. Токен и секрет в лог не попадают.
export const RECAPTCHA_VERIFY_URL = "https://www.google.com/recaptcha/api/siteverify";
export const RECAPTCHA_TIMEOUT_MS = 5000;

export const RECAPTCHA_UNAVAILABLE_MSG = "Verificarea de securitate nu este disponibilă acum. Încercați din nou.";
export const RECAPTCHA_FAILED_MSG = "Verificarea de securitate a eșuat. Bifați din nou căsuța.";

export type RecaptchaResult =
  | { ok: true; skipped?: true }
  | { ok: false; reason: "invalid" | "unavailable" | "misconfigured"; message: string };

export function recaptchaMode(): "off" | "on" | "misconfigured" {
  const secret = !!process.env.RECAPTCHA_SECRET_KEY?.trim();
  const site = !!process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY?.trim();
  if (secret && site) return "on";
  if (!secret && !site) return "off";
  return "misconfigured";
}

// Хост запроса без порта (Host / x-forwarded-host): на Preview адреса разные.
export function requestHost(request: Request): string | null {
  const raw = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!raw) return null;
  return raw.split(",")[0].trim().replace(/:\d+$/, "").toLowerCase() || null;
}

// Только коды ошибок Google (публичные константы), без токена и секрета.
function log(result: string, extra?: Record<string, unknown>) {
  console.warn(JSON.stringify({ evt: "recaptcha", result, ...extra }));
}

export async function verifyRecaptcha(
  token: unknown,
  ip: string | null,
  host: string | null,
  opts: { timeoutMs?: number } = {},
): Promise<RecaptchaResult> {
  const mode = recaptchaMode();
  if (mode === "off") return { ok: true, skipped: true };
  if (mode === "misconfigured") {
    log("misconfigured");
    return { ok: false, reason: "misconfigured", message: RECAPTCHA_UNAVAILABLE_MSG };
  }
  if (typeof token !== "string" || !token.trim()) {
    return { ok: false, reason: "invalid", message: RECAPTCHA_FAILED_MSG };
  }

  const params = new URLSearchParams({ secret: process.env.RECAPTCHA_SECRET_KEY!.trim(), response: token });
  if (ip) params.set("remoteip", ip);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? RECAPTCHA_TIMEOUT_MS);
  let data: { success?: boolean; hostname?: string; "error-codes"?: string[] } | null = null;
  try {
    const res = await fetch(RECAPTCHA_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      log("unavailable", { http: res.status });
      return { ok: false, reason: "unavailable", message: RECAPTCHA_UNAVAILABLE_MSG };
    }
    data = await res.json();
  } catch (e) {
    log("unavailable", { kind: (e as Error)?.name === "AbortError" ? "timeout" : "network" });
    return { ok: false, reason: "unavailable", message: RECAPTCHA_UNAVAILABLE_MSG };
  } finally {
    clearTimeout(timer);
  }

  if (data?.success !== true) {
    const codes = Array.isArray(data?.["error-codes"]) ? data!["error-codes"]!.filter((c) => /^[a-z-]{1,40}$/.test(c)) : [];
    // missing-input-secret / invalid-input-secret — наша настройка, а не ошибка пользователя.
    const ours = codes.some((c) => c === "missing-input-secret" || c === "invalid-input-secret");
    log(ours ? "bad_secret" : "rejected", { codes });
    return ours
      ? { ok: false, reason: "unavailable", message: RECAPTCHA_UNAVAILABLE_MSG }
      : { ok: false, reason: "invalid", message: RECAPTCHA_FAILED_MSG };
  }

  // Токен выдан для нашего домена: hostname из ответа == хост запроса (не один фиксированный домен).
  const got = typeof data.hostname === "string" ? data.hostname.toLowerCase() : null;
  if (!host || !got || got !== host) {
    log("hostname_mismatch");
    return { ok: false, reason: "invalid", message: RECAPTCHA_FAILED_MSG };
  }
  return { ok: true };
}

// Для роутов: null — можно продолжать, иначе готовый ответ (400 — токен; 503 — Google/настройка).
export async function verifyRecaptchaRequest(request: Request, body: Record<string, unknown> | null): Promise<NextResponse | null> {
  const r = await verifyRecaptcha(body?.recaptchaToken, clientIp(request), requestHost(request));
  if (r.ok) return null;
  return NextResponse.json({ error: r.message, recaptcha: r.reason }, { status: r.reason === "invalid" ? 400 : 503 });
}
