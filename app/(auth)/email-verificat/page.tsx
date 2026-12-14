"use client";

import { Suspense, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { signOut, useSession } from "next-auth/react";

import { clearCadastruSession } from "@/lib/cadastru-session";
import { parseRelation, verifyAction } from "@/lib/verify-outcome";

function box(): React.CSSProperties {
  return {
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    textAlign: "center",
  };
}

const btn: React.CSSProperties = {
  display: "inline-block",
  background: "#1d4ed8",
  color: "#fff",
  textDecoration: "none",
  fontSize: 14,
  fontWeight: 600,
  padding: "10px 20px",
  borderRadius: 8,
};

function Inner() {
  const params = useSearchParams();
  const status = params.get("status") ?? "invalid";
  const isChange = params.get("type") === "change";
  const router = useRouter();
  const { status: authStatus, update } = useSession();
  const ran = useRef(false);

  // Решение — чистая функция (lib/verify-outcome.ts); сервер передал `as` (сессия того же / другого
  // пользователя / нет сессии). Автовхода нет; чужую сессию закрываем клиентским signOut (CSRF Auth.js).
  const relation = parseRelation(params.get("as"));
  const action = verifyAction({ status, isChange, relation });
  useEffect(() => {
    if (action.kind === "stay" || ran.current) return;
    if (action.kind === "refresh-and-continue" && authStatus === "loading") return;
    ran.current = true;
    (async () => {
      if (action.kind === "refresh-and-continue") {
        try {
          // Без данных: сервер перечитает пользователя из БД (emailConfirmed берётся оттуда).
          await update();
        } catch {
          /* ignore */
        }
        router.replace("/app/pending");
      } else if (action.kind === "sign-out-and-login") {
        try {
          await signOut({ redirect: false });
        } catch {
          /* ignore */
        }
        clearCadastruSession();
        router.replace("/login?verified=1");
      } else {
        router.replace("/login?verified=1");
      }
    })();
  }, [action.kind, authStatus, update, router]);

  // ── Экран смены e-mail (сессия НЕ завершается — текущая вкладка остаётся рабочей) ──
  if (isChange) {
    if (status === "success") {
      return (
        <div style={box()}>
          <div style={{ maxWidth: 420 }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>✓</div>
            <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 10 }}>Adresa a fost actualizată</h1>
            <p style={{ fontSize: 14, color: "#6b7280", lineHeight: 1.6, marginBottom: 20 }}>
              Adresa de e-mail a fost actualizată cu succes.
            </p>
            {/* Сессия другого пользователя/нет сессии: не ведём в чужой профиль. */}
            <Link href={relation === "same" ? "/app/profile" : "/login"} style={btn}>
              {relation === "same" ? "Înapoi la profil →" : "Autentificare →"}
            </Link>
          </div>
        </div>
      );
    }
    const expired = status === "expired";
    return (
      <div style={box()}>
        <div style={{ maxWidth: 420 }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>⚠️</div>
          <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 10 }}>
            {expired ? "Linkul a expirat" : "Link invalid"}
          </h1>
          <p style={{ fontSize: 14, color: "#6b7280", lineHeight: 1.6, marginBottom: 20 }}>
            {expired
              ? "Linkul de confirmare a expirat (valabil 24 de ore). Reluați schimbarea adresei din profil."
              : "Linkul de confirmare nu este valid, a fost deja folosit sau adresa nu mai este disponibilă. Adresa contului a rămas neschimbată."}
          </p>
          <Link href="/app/profile" style={btn}>Înapoi la profil →</Link>
        </div>
      </div>
    );
  }

  // ── Экран верификации при регистрации ──
  if (status === "success") {
    return (
      <div style={box()}>
        <div style={{ maxWidth: 420 }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>✓</div>
          <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 10 }}>E-mail confirmat</h1>
          <p style={{ fontSize: 14, color: "#6b7280", lineHeight: 1.6, marginBottom: 20 }}>
            Vă redirecționăm…
          </p>
          <Link href="/login?verified=1" style={btn}>
            Autentificare →
          </Link>
        </div>
      </div>
    );
  }

  const expired = status === "expired";
  return (
    <div style={box()}>
      <div style={{ maxWidth: 420 }}>
        <div style={{ fontSize: 40, marginBottom: 12 }}>⚠️</div>
        <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 10 }}>
          {expired ? "Linkul a expirat" : "Link invalid"}
        </h1>
        <p style={{ fontSize: 14, color: "#6b7280", lineHeight: 1.6, marginBottom: 20 }}>
          {expired
            ? "Linkul de confirmare a expirat (valabil 24 de ore). Solicitați un e-mail nou."
            : "Linkul de confirmare nu este valid sau a fost deja folosit."}
        </p>
        <Link
          href={authStatus === "authenticated" ? "/app/verify-email-pending" : "/login"}
          style={btn}
        >
          {authStatus === "authenticated" ? "Retrimiteți e-mailul →" : "Autentificare →"}
        </Link>
      </div>
    </div>
  );
}

export default function EmailVerificatPage() {
  return (
    <Suspense fallback={<div style={box()} />}>
      <Inner />
    </Suspense>
  );
}
