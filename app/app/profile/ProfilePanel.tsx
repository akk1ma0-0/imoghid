"use client";

import { useState } from "react";
import Link from "next/link";
import { appSignOut } from "@/lib/app-sign-out";
import { PasswordInput } from "@/components/PasswordInput";
import type { PlanKind } from "@/lib/plan-display";
import { fmtDateChisinau, planExpiryLabel } from "@/lib/date-chisinau";
import { accessesAvailableText, singleAccessBreakdownText, type SingleAccessSummary } from "@/lib/single-access";
import { CsSubscriptionBlock } from "./CsSubscriptionBlock";

type Initial = {
  name: string;
  email: string;
  agentie: string;
  telefon: string;
  plan: "BASIC" | "PRO" | "HUB" | null;
  notifLegislatie: boolean;
  // План/срок — общее правило lib/plan-display.ts (то же, что на странице подписки).
  planKind: PlanKind;
  planExpiresAt: string | null;
  agencyExpiresAt: string | null;
  // Только при plan = null: неиспользованные разовые доступы и признак waitlist.
  singleAccess: SingleAccessSummary;
  waitlisted: boolean;
  // Владелец агентства с абонементом агентства (автопродление) — ссылка на управление местами.
  agencyAutoRenew?: boolean;
};

function Notice({ kind, text }: { kind: "red" | "green"; text: string }) {
  return (
    <div className={`notice ${kind}`} style={{ marginTop: 10 }}>
      <div className="notice-dot" />
      <div>
        <b>{text}</b>
      </div>
    </div>
  );
}

export function ProfilePanel({ initial }: { initial: Initial }) {
  // ── Profil ──
  const [name, setName] = useState(initial.name);
  const [agentie, setAgentie] = useState(initial.agentie);
  const [telefon, setTelefon] = useState(initial.telefon);
  const [pBusy, setPBusy] = useState(false);
  const [pMsg, setPMsg] = useState<{ k: "red" | "green"; t: string } | null>(null);

  async function saveProfile() {
    setPMsg(null);
    setPBusy(true);
    try {
      const r = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, agentie, telefon }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "Eroare.");
      setPMsg({ k: "green", t: "Profil actualizat." });
    } catch (e) {
      setPMsg({ k: "red", t: e instanceof Error ? e.message : "Eroare." });
    } finally {
      setPBusy(false);
    }
  }

  // ── Parolă ──
  const [cur, setCur] = useState("");
  const [nw, setNw] = useState("");
  const [cf, setCf] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ k: "red" | "green"; t: string } | null>(null);

  async function savePassword() {
    setPwMsg(null);
    if (nw !== cf) {
      setPwMsg({ k: "red", t: "Parolele noi nu coincid." });
      return;
    }
    if (nw.length < 8) {
      setPwMsg({ k: "red", t: "Parola nouă trebuie să aibă minimum 8 caractere." });
      return;
    }
    setPwBusy(true);
    try {
      const r = await fetch("/api/user/password", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: cur, newPassword: nw, confirmPassword: cf }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "Eroare.");
      setPwMsg({ k: "green", t: "Parola a fost schimbată." });
      setCur("");
      setNw("");
      setCf("");
    } catch (e) {
      setPwMsg({ k: "red", t: e instanceof Error ? e.message : "Eroare." });
    } finally {
      setPwBusy(false);
    }
  }

  // ── Schimbare e-mail ──
  const [newEmail, setNewEmail] = useState("");
  const [emCur, setEmCur] = useState("");
  const [emBusy, setEmBusy] = useState(false);
  const [emMsg, setEmMsg] = useState<{ k: "red" | "green"; t: string } | null>(null);

  async function changeEmail() {
    setEmMsg(null);
    setEmBusy(true);
    try {
      const r = await fetch("/api/user/change-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newEmail, currentPassword: emCur }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "Eroare.");
      setEmMsg({
        k: "green",
        t: `Am trimis un e-mail de confirmare la ${d.newEmail || newEmail}. Verificați căsuța poștală.`,
      });
      setNewEmail("");
      setEmCur("");
    } catch (e) {
      setEmMsg({ k: "red", t: e instanceof Error ? e.message : "Eroare." });
    } finally {
      setEmBusy(false);
    }
  }

  // ── Deconectare de pe toate dispozitivele ──
  const [logoutBusy, setLogoutBusy] = useState(false);
  async function logoutAllDevices() {
    if (
      !window.confirm(
        "Sigur doriți să vă deconectați de pe toate dispozitivele? Va trebui să vă autentificați din nou peste tot.",
      )
    )
      return;
    setLogoutBusy(true);
    try {
      const r = await fetch("/api/user/logout-all-devices", { method: "POST" });
      if (!r.ok) throw new Error();
      // Текущая вкладка тоже выходит — часть «выйти отовсюду».
      await appSignOut({ callbackUrl: "/login" });
    } catch {
      setLogoutBusy(false);
      window.alert("Eroare. Încercați din nou.");
    }
  }

  // Уведомления о законодательстве всегда включены — переключатель убран из UI
  // (поле User.notifLegislatie в БД сохранено).

  // ── Ștergere cont ──
  const [delBusy, setDelBusy] = useState(false);
  async function deleteAccount() {
    if (
      !window.confirm(
        "Ștergeți definitiv contul și toate datele asociate? Această acțiune este ireversibilă.",
      )
    )
      return;
    setDelBusy(true);
    try {
      const r = await fetch("/api/user", { method: "DELETE" });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        setDelBusy(false);
        window.alert(typeof d?.error === "string" ? d.error : "Eroare la ștergerea contului. Încercați din nou.");
        return;
      }
      await appSignOut({ callbackUrl: "/login" });
    } catch {
      setDelBusy(false);
      window.alert("Eroare la ștergerea contului. Încercați din nou.");
    }
  }

  const planLabel = initial.plan === "PRO" ? "Pro" : initial.plan === "HUB" ? "HUB/Agenție" : "Basic";

  return (
    <div className="ig-page" style={{ maxWidth: 720 }}>
      <div className="crumb">Cont</div>
      <h1>Profilul meu</h1>
      <p className="sub">Gestionați datele contului, parola și abonamentul.</p>

      <button
        className="btn"
        onClick={() => appSignOut({ callbackUrl: "/login" })}
        style={{ marginBottom: 16 }}
      >
        ↪ Ieșire din cont
      </button>

      {/* ── PROFIL ── */}
      <div className="card">
        <div className="card-hd"><b>Profil</b></div>
        <div className="card-bd">
          <div className="field-group">
            <label>Nume și prenume</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nume Prenume" />
          </div>
          <div className="field-row">
            <div className="field-group">
              <label>Agenție / Companie <span style={{ fontWeight: 400, color: "var(--ink3)" }}>opțional</span></label>
              <input value={agentie} onChange={(e) => setAgentie(e.target.value)} placeholder="ex: ImoPro SRL" />
            </div>
            <div className="field-group">
              <label>Telefon <span style={{ fontWeight: 400, color: "var(--ink3)" }}>opțional</span></label>
              <input value={telefon} onChange={(e) => setTelefon(e.target.value)} placeholder="+373 69 000 000" />
            </div>
          </div>
          <button className="btn solid" onClick={saveProfile} disabled={pBusy}>
            {pBusy ? "Se salvează…" : "Salvați modificările"}
          </button>
          {pMsg && <Notice kind={pMsg.k} text={pMsg.t} />}
        </div>
      </div>

      {/* ── PAROLĂ ── */}
      <div className="card">
        <div className="card-hd"><b>Parolă</b></div>
        <div className="card-bd">
          <div className="field-group">
            <label>Parola curentă</label>
            <PasswordInput value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" />
          </div>
          <div className="field-row">
            <div className="field-group">
              <label>Parola nouă</label>
              <PasswordInput value={nw} onChange={(e) => setNw(e.target.value)} autoComplete="new-password" />
            </div>
            <div className="field-group">
              <label>Confirmați parola</label>
              <PasswordInput value={cf} onChange={(e) => setCf(e.target.value)} autoComplete="new-password" />
            </div>
          </div>
          <button className="btn solid" onClick={savePassword} disabled={pwBusy || !cur || !nw || !cf}>
            {pwBusy ? "Se salvează…" : "Schimbați parola"}
          </button>
          {pwMsg && <Notice kind={pwMsg.k} text={pwMsg.t} />}
        </div>
      </div>

      {/* ── ADRESĂ DE E-MAIL ── */}
      <div className="card">
        <div className="card-hd"><b>Adresă de e-mail</b></div>
        <div className="card-bd">
          <div className="field-group">
            <label>Email curent</label>
            <input value={initial.email} disabled style={{ opacity: 0.7 }} />
          </div>
          <div className="field-row">
            <div className="field-group">
              <label>Email nou</label>
              <input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="email@nou.md"
                autoComplete="email"
              />
            </div>
            <div className="field-group">
              <label>Parola curentă</label>
              <PasswordInput
                value={emCur}
                onChange={(e) => setEmCur(e.target.value)}
                autoComplete="current-password"
              />
            </div>
          </div>
          <p className="sub" style={{ margin: "0 0 12px", fontSize: 12.5 }}>
            Adresa va fi schimbată doar după confirmarea prin linkul trimis pe noua adresă.
            Până atunci, autentificarea rămâne pe adresa curentă.
          </p>
          <button className="btn solid" onClick={changeEmail} disabled={emBusy || !newEmail || !emCur}>
            {emBusy ? "Se trimite…" : "Trimite confirmare"}
          </button>
          {emMsg && <Notice kind={emMsg.k} text={emMsg.t} />}

          <hr style={{ border: 0, borderTop: "1px solid var(--line)", margin: "18px 0 14px" }} />
          <label style={{ display: "block", fontWeight: 600, marginBottom: 4 }}>Securitatea sesiunilor</label>
          <p className="sub" style={{ margin: "0 0 12px", fontSize: 12.5 }}>
            Închide sesiunile de pe toate dispozitivele (inclusiv acesta). Utile dacă bănuiți
            un acces neautorizat — va trebui să vă autentificați din nou peste tot.
          </p>
          <button className="btn" onClick={logoutAllDevices} disabled={logoutBusy}>
            {logoutBusy ? "Se procesează…" : "Deconectare de pe toate dispozitivele"}
          </button>
        </div>
      </div>

      {/* ── ABONAMENT ── */}
      <div className="card">
        <div className="card-hd"><b>Abonament</b></div>
        <div className="card-bd">
          {initial.plan === null ? (
            initial.singleAccess.total > 0 ? (
              // Без подписки, но с оплаченными разовыми доступами.
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
                  <span className="badge b-gray" style={{ fontSize: 12, padding: "3px 12px" }}>Fără abonament</span>
                  <span style={{ fontSize: 12.5, color: "var(--ink3)" }}>
                    Aveți {accessesAvailableText(initial.singleAccess.total)}.
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: "var(--ink2)", lineHeight: 1.55 }}>
                  {singleAccessBreakdownText(initial.singleAccess)}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
                  <Link className="btn solid" href="/app/cadastru">Folosește acum →</Link>
                  <Link className="btn" href="/app/pending">Alegeți un plan</Link>
                </div>
              </div>
            ) : initial.waitlisted ? (
              // Ждёт приглашения / ручной активации администратором — прежний текст.
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="badge b-amber" style={{ fontSize: 12, padding: "3px 12px" }}>În așteptare</span>
                <span style={{ fontSize: 12.5, color: "var(--ink3)" }}>
                  Plan: În așteptare — activarea de către administrator.
                </span>
              </div>
            ) : (
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span className="badge b-gray" style={{ fontSize: 12, padding: "3px 12px" }}>Fără abonament</span>
                <span style={{ fontSize: 12.5, color: "var(--ink3)" }}>Nu aveți un abonament activ.</span>
                <Link className="btn" href="/app/pending">Alegeți un plan</Link>
              </div>
            )
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 6 }}>
                <span className={`badge ${initial.plan === "BASIC" ? "b-gray" : "b-blue"}`} style={{ fontSize: 12, padding: "3px 12px" }}>
                  {planLabel}
                </span>
                <span style={{ fontSize: 12.5, color: "var(--ink3)" }}>
                  {planExpiryLabel(initial.planExpiresAt)}
                </span>
              </div>
              {initial.planKind === "agencyMember" && initial.agencyExpiresAt && (
                <div style={{ fontSize: 12.5, color: "var(--ink3)", lineHeight: 1.55 }}>
                  Abonamentul agenției expiră la {fmtDateChisinau(initial.agencyExpiresAt)}. Prelungirea
                  este gestionată de administratorul agenției.
                </div>
              )}
              {/* Использование лимитов — на странице подписки (таблица «Utilizarea limitelor»),
                  здесь не дублируем; ссылка ниже ведёт туда. */}
              {/* Смена плана / выход из агентства / управление HUB — на странице подписки
                  (/app/pending), где действия зависят от роли. Здесь только ссылка туда. */}
              <Link className="btn" href="/app/pending" style={{ marginTop: 14, justifyContent: "center" }}>
                Gestionați abonamentul
              </Link>
              {/* Подписка с автопродлением (CyberSource): отмена, возобновление, смена карты.
                  У остальных пользователей блок пустой. */}
              <CsSubscriptionBlock />
            </>
          )}
          {initial.agencyAutoRenew && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line, #eef0f2)", fontSize: 12.5, color: "var(--ink2)", lineHeight: 1.55 }}>
              <b>Abonament agenție</b> — plata lunară pentru locurile agenției, numărul locurilor și cardul se gestionează pe pagina agenției.
              <div style={{ marginTop: 8 }}>
                <Link className="btn" href="/app/agency">Abonament agenție →</Link>
              </div>
            </div>
          )}
        </div>
      </div>


      {/* ── ZONĂ PERICULOASĂ ── */}
      <div className="card" style={{ borderColor: "var(--red-br)" }}>
        <div className="card-hd" style={{ background: "var(--red-bg)" }}>
          <b style={{ color: "var(--red)" }}>Zonă periculoasă</b>
        </div>
        <div className="card-bd">
          <p className="sub" style={{ marginBottom: 12 }}>
            Ștergerea contului elimină definitiv toate datele dvs. (tranzacții, documente, contacte).
            Acțiunea este ireversibilă.
          </p>
          <button className="btn" style={{ borderColor: "var(--red-br)", color: "var(--red)" }} onClick={deleteAccount} disabled={delBusy}>
            {delBusy ? "Se șterge…" : "Ștergeți contul"}
          </button>
        </div>
      </div>
    </div>
  );
}
