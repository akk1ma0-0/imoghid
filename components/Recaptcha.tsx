"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

// reCAPTCHA v2 (checkbox). Скрипт google.com/recaptcha/api.js грузится по требованию — только на
// страницах оплаты, где рендерится этот компонент (не в корневом layout). Без
// NEXT_PUBLIC_RECAPTCHA_SITE_KEY ничего не рендерит и не блокирует кнопку (см. recaptchaEnabled).
// Токен одноразовый: после любого ответа сервера вызывайте reset().
export const RECAPTCHA_SITE_KEY = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY?.trim() || "";
export const recaptchaEnabled = RECAPTCHA_SITE_KEY !== "";

type Grecaptcha = {
  render(el: HTMLElement, o: { sitekey: string; callback: (t: string) => void; "expired-callback": () => void; "error-callback": () => void }): number;
  reset(id?: number): void;
  ready(cb: () => void): void;
};
declare global {
  interface Window {
    grecaptcha?: Grecaptcha;
  }
}

export type RecaptchaHandle = { reset(): void };

let scriptPromise: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.grecaptcha?.render) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://www.google.com/recaptcha/api.js?render=explicit";
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => {
        scriptPromise = null;
        reject(new Error("recaptcha"));
      };
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

export const Recaptcha = forwardRef<RecaptchaHandle, { onToken: (token: string | null) => void }>(function Recaptcha({ onToken }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<number | null>(null);
  const cb = useRef(onToken);
  cb.current = onToken;

  useImperativeHandle(ref, () => ({
    reset() {
      cb.current(null);
      if (widget.current !== null) window.grecaptcha?.reset(widget.current);
    },
  }));

  useEffect(() => {
    if (!recaptchaEnabled) return;
    let cancelled = false;
    loadScript()
      .then(() => {
        window.grecaptcha?.ready(() => {
          if (cancelled || !box.current || widget.current !== null) return;
          widget.current = window.grecaptcha!.render(box.current, {
            sitekey: RECAPTCHA_SITE_KEY,
            callback: (t) => cb.current(t),
            "expired-callback": () => cb.current(null),
            "error-callback": () => cb.current(null),
          });
        });
      })
      .catch(() => cb.current(null));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!recaptchaEnabled) return null;
  return <div ref={box} style={{ margin: "4px 0 16px" }} />;
});

// Уведомление E1 (юридический текст): только когда капча включена. Ссылки — на Политику и Условия Google.
export function RecaptchaNotice() {
  if (!recaptchaEnabled) return null;
  return (
    <p style={{ fontSize: 12, color: "var(--ink3)", lineHeight: 1.5, margin: "0 0 12px" }}>
      Această pagină este protejată de reCAPTCHA și se aplică{" "}
      <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Politica de confidențialitate</a> și{" "}
      <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer">Termenii de utilizare</a> Google.
    </p>
  );
}
