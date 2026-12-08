"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";

import { logoHref } from "@/lib/brand-links";
import { requestCadastruReset, shouldResetOnLogoClick } from "@/lib/cadastru-reset";
import { InfoMenu } from "./InfoMenu";
import { NotifBell } from "./NotifBell";

export function Topbar() {
  const pathname = usePathname();
  const { data: session } = useSession();

  const onCadastru = pathname.startsWith("/app/cadastru");
  const onTransactions = pathname.startsWith("/app/transactions");
  const onObjects = pathname.startsWith("/app/objects");
  const onListings = pathname.startsWith("/app/listings");
  const onTools = pathname.startsWith("/app/acte");
  const onCreator = pathname.startsWith("/app/creator");
  const onPlan = pathname.startsWith("/app/pending");
  const onAgency = pathname.startsWith("/app/agency");
  const onAdmin = pathname.startsWith("/app/admin");

  const isAdmin = session?.user?.role === "ADMIN";
  const isAgencyOwner = session?.user?.isAgencyOwner;

  const displayName = session?.user?.name || session?.user?.email || "";
  const initials =
    displayName
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "·";

  return (
    <header className="topbar">
      <Link
        href={logoHref("app")}
        className="logo"
        aria-label="ImoGhid — Verificare imobil"
        style={{ textDecoration: "none", color: "inherit" }}
        onClick={(e) => {
          // На самом экране Verificare imobil — сброс экрана вместо навигации на тот же URL.
          if (!shouldResetOnLogoClick(pathname, e)) return;
          e.preventDefault();
          requestCadastruReset();
          window.scrollTo({ top: 0 });
        }}
      >
        <div className="logo-icon">IG</div>
        <div>
          <div className="logo-name">ImoGhid</div>
          <span className="logo-sub">Platforma agentului imobiliar · Moldova</span>
        </div>
      </Link>
      <nav className="nav">
        <Link href="/app/cadastru" className={`nav-btn${onCadastru ? " active" : ""}`}>
          <span className="nav-ic" aria-hidden>🔍</span>
          <span className="nav-lb">Verificare imobil</span>
          <span className="nav-lb-short" aria-hidden>Verificare</span>
        </Link>
        <Link
          href="/app/transactions/new"
          className={`nav-btn${onTransactions ? " active" : ""}`}
        >
          <span className="nav-ic" aria-hidden>🧭</span>
          <span className="nav-lb">Crează Dosar</span>
          <span className="nav-lb-short" aria-hidden>Dosar</span>
        </Link>
        <Link href="/app/objects" className={`nav-btn${onObjects ? " active" : ""}`}>
          <span className="nav-ic" aria-hidden>📁</span>
          <span className="nav-lb">Obiectele mele</span>
          <span className="nav-lb-short" aria-hidden>Obiecte</span>
        </Link>
        <Link href="/app/acte" className={`nav-btn${onTools ? " active" : ""}`}>
          <span className="nav-ic" aria-hidden>🧰</span>
          <span className="nav-lb">Actele mele</span>
          <span className="nav-lb-short" aria-hidden>Acte</span>
        </Link>
        <Link href="/app/creator" className={`nav-btn${onCreator ? " active" : ""}`}>
          <span className="nav-ic" aria-hidden>✦</span>
          <span className="nav-lb">Creator Hub</span>
          <span className="nav-lb-short" aria-hidden>Hub</span>
        </Link>
        <Link href="/app/listings" className={`nav-btn${onListings ? " active" : ""}`}>
          <span className="nav-ic" aria-hidden>📰</span>
          <span className="nav-lb">Anunțuri 999</span>
          <span className="nav-lb-short" aria-hidden>Anunțuri</span>
          <span className="soon-badge">în curând</span>
        </Link>
        <Link href="/app/pending" className={`nav-btn${onPlan ? " active" : ""}`}>
          <span className="nav-ic" aria-hidden>💳</span>
          <span className="nav-lb">Abonament</span>
          <span className="nav-lb-short" aria-hidden>Plan</span>
        </Link>
        {isAgencyOwner && (
          <Link href="/app/agency" className={`nav-btn${onAgency ? " active" : ""}`}>
            <span className="nav-ic" aria-hidden>🏢</span>
            <span className="nav-lb">Agenția mea</span>
            <span className="nav-lb-short" aria-hidden>Agenție</span>
          </Link>
        )}
      </nav>
      <div className="topbar-r">
        {/* Служебная кнопка админ-панели — рендерится ТОЛЬКО для ADMIN (не скрыта через CSS). */}
        {isAdmin && (
          <Link
            href="/app/admin"
            className={`admin-btn admin-btn-icon${onAdmin ? " active" : ""}`}
            title="Panou admin"
            aria-label="Panou admin"
          >
            <span aria-hidden style={{ fontSize: 18, lineHeight: 1 }}>⚙️</span>
          </Link>
        )}
        <NotifBell />
        <InfoMenu />
        {displayName && (
          <Link
            href="/app/profile"
            className="topbar-name"
            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink2)", textDecoration: "none" }}
          >
            {displayName}
          </Link>
        )}
        <Link
          href="/app/profile"
          className="avatar"
          title="Profilul meu"
          style={{ textDecoration: "none" }}
        >
          {initials}
        </Link>
      </div>
    </header>
  );
}
