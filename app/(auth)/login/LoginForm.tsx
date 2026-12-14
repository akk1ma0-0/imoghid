"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { signIn } from "next-auth/react";

import { BrandPanel } from "../_components/BrandPanel";
import { PasswordInput } from "@/components/PasswordInput";

// Клиентская форма входа. callbackUrl приходит с сервера (page.tsx), а не из useSearchParams:
// иначе страница целиком уходит в client-side rendering и в HTML без JS нет ничего, включая
// реквизиты продавца. footer — серверный MerchantFooter, переданный как children-проп.
export function LoginForm({ callbackUrl, verified = false, footer }: { callbackUrl: string; verified?: boolean; footer: ReactNode }) {
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // «Ține-mă minte» включено по умолчанию; без галочки — лимит бездействия (lib/auth-config.ts).
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const res = await signIn("credentials", {
      email,
      password,
      remember: remember ? "1" : "0",
      redirect: false,
    });

    setLoading(false);

    if (!res || res.error) {
      setError(
        "Email sau parolă incorectă. Verificați datele și încercați din nou.",
      );
      return;
    }

    // Если подписка не активна, middleware на /app сам перенаправит на /subscribe.
    router.push(callbackUrl);
    router.refresh();
  }

  return (
    <div className="page">
      <BrandPanel
        tag="Moldova · 2026"
        title="Ghidul tău în fiecare tranzacție imobiliară"
        desc="De la verificarea documentelor până la programarea la ASP — platforma verifică, semnalează și calculează."
        features={[
          "Verificare automată a actelor",
          "Anunțuri noi de la proprietari — 999.md în timp real",
          "Calculator impozit · notariat · credit ipotecar",
          "Fișa obiectului — raport profesional pentru client",
        ]}
      />

      <div className="right">
        <div className="form-box">
          <div className="form-head">
            <div className="form-title">Bună ziua</div>
            <div className="form-sub">
              Introduceți datele de acces pentru a continua.
            </div>
          </div>

          {verified && !error && (
            <div className="info-msg" role="status" style={{ background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46", borderRadius: 8, padding: "10px 12px", fontSize: 13, marginBottom: 14 }}>
              E-mail confirmat, autentificați-vă cu noul cont.
            </div>
          )}

          {error && (
            <div className="error-msg">
              <span>✕</span>
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit}>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                name="email"
                type="email"
                placeholder="agent@exemplu.md"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="password">Parolă</label>
              <PasswordInput
                id="password"
                name="password"
                placeholder="••••••••"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <label
              htmlFor="remember"
              style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--ink3)", margin: "4px 0 16px", cursor: "pointer" }}
            >
              <input
                id="remember"
                name="remember"
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                style={{ width: "auto", margin: 0 }}
              />
              Ține-mă minte
            </label>

            <button className="btn-primary" type="submit" disabled={loading}>
              {loading ? "Se verifică…" : "Intră în cont"}
            </button>
          </form>

          <div style={{ textAlign: "center", marginTop: 12 }}>
            <button
              type="button"
              className="demo-link"
              onClick={() => {
                sessionStorage.setItem("demoMode", "true");
                document.cookie = "imo_demo=1; path=/; samesite=lax";
                router.push("/app/cadastru?demo=true");
              }}
            >
              Explorați fără cont →
            </button>
          </div>

          <div className="divider">
            <span>sau</span>
          </div>

          <div className="link-row">
            Nu aveți cont? <Link href="/register">Înregistrați-vă</Link>
          </div>

          <div className="link-row" style={{ marginTop: 6 }}>
            <Link href="/app/pending">Vezi planurile și prețurile →</Link>
          </div>

          <div className="disclaimer">
            Prin accesarea platformei confirmați că ați citit{" "}
            <a href="/termeni" target="_blank" rel="noopener noreferrer">Termenii de utilizare</a> și{" "}
            <a href="/confidentialitate" target="_blank" rel="noopener noreferrer">Politica de confidențialitate</a>. Responsabilitatea
            finală pentru tranzacție revine notarului și agentului.
          </div>

          {footer}
        </div>
      </div>
    </div>
  );
}
