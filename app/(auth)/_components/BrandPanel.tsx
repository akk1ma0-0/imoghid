// Левая брендовая панель для /login и /register.
// Простая разметка без клиентской логики — переиспользуется обеими страницами.
import Link from "next/link";

import { logoHref } from "@/lib/brand-links";

type Feature = string;

export function BrandPanel({
  tag,
  title,
  desc,
  features,
}: {
  tag: string;
  title: string;
  desc: string;
  features: Feature[];
}) {
  return (
    <div className="left">
      <Link href={logoHref("public")} className="logo" aria-label="ImoGhid — pagina principală" style={{ textDecoration: "none", color: "inherit" }}>
        <div className="logo-icon">IG</div>
        <div>
          <div className="logo-name">ImoGhid</div>
          <span className="logo-sub">Platforma agentului imobiliar</span>
        </div>
      </Link>

      <div className="brand-content">
        <div className="brand-tag">{tag}</div>
        <div className="brand-title">{title}</div>
        <div className="brand-desc">{desc}</div>

        <div className="feat-list">
          {features.map((f) => (
            <div className="feat" key={f}>
              <div className="feat-dot" />
              <div className="feat-txt">{f}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="left-footer">© 2026 ImoGhid · Legea 195/2024</div>
    </div>
  );
}
