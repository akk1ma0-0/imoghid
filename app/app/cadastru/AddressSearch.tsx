"use client";

import { useEffect, useRef, useState } from "react";

import { disclaimerLine } from "@/lib/geo/blocks-meta";
import { SEARCH_SOURCE, SEARCH_TEXTS, totalNote, type SearchResponse } from "@/lib/geo/search-meta";

// Поиск по адресу под полем номера: адрес → кандидаты (адрес + кадастровый номер участка).
// Поиск запускается кнопкой или Enter (без автодополнения: каждый запрос — обращение к госпорталу).
// Выбор кандидата только подставляет номер в поле — проверку в регистре (платную) НЕ запускает.
// Браузер к госпорталам не ходит: запрос идёт на /api/geo/search.

type View =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; text: string }
  | { kind: "done"; res: SearchResponse };

const linkBtn: React.CSSProperties = {
  background: "none",
  border: 0,
  padding: "6px 0",
  minHeight: 32,
  cursor: "pointer",
  color: "var(--blue, #2563eb)",
  fontSize: 13.5,
  textDecoration: "underline",
};

export function AddressSearch({ onPick }: { onPick: (cad: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [view, setView] = useState<View>({ kind: "idle" });
  const [picked, setPicked] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  async function search() {
    const text = q.trim();
    if (!text) {
      setView({ kind: "error", text: SEARCH_TEXTS.invalidEmpty });
      return;
    }
    abortRef.current?.abort(); // только последний запрос
    const ac = new AbortController();
    abortRef.current = ac;
    setView({ kind: "loading" });
    setPicked(null);
    try {
      const r = await fetch(`/api/geo/search?q=${encodeURIComponent(text)}`, { cache: "no-store", signal: ac.signal });
      const j = (await r.json().catch(() => null)) as (SearchResponse & { error?: string }) | null;
      if (ac.signal.aborted) return;
      if (!r.ok) {
        setView({ kind: "error", text: j?.error ?? SEARCH_TEXTS.networkError });
        return;
      }
      setView(j ? { kind: "done", res: j } : { kind: "error", text: SEARCH_TEXTS.networkError });
    } catch {
      if (!ac.signal.aborted) setView({ kind: "error", text: SEARCH_TEXTS.networkError });
    }
  }

  function pick(cad: string) {
    setPicked(cad);
    setOpen(false);
    onPick(cad);
  }

  return (
    <div style={{ marginTop: 8 }}>
      <button
        type="button"
        style={linkBtn}
        aria-expanded={open}
        aria-controls="geo-address-panel"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? SEARCH_TEXTS.closeLink : SEARCH_TEXTS.openLink}
      </button>

      {picked && !open && (
        <div role="status" style={{ fontSize: 12.5, color: "var(--ink2)", marginTop: 4, lineHeight: 1.5 }}>
          {SEARCH_TEXTS.picked}
        </div>
      )}

      {open && (
        <div
          id="geo-address-panel"
          role="region"
          aria-label={SEARCH_TEXTS.panelLabel}
          style={{ border: "1px solid var(--line, #eef0f2)", borderRadius: 10, padding: 14, marginTop: 6 }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
            style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
          >
            <label htmlFor="geo-address-input" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
              {SEARCH_TEXTS.inputLabel}
            </label>
            <input
              id="geo-address-input"
              ref={inputRef}
              type="text"
              maxLength={80}
              autoComplete="off"
              placeholder={SEARCH_TEXTS.placeholder}
              aria-describedby="geo-address-help"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ flex: "1 1 220px", minWidth: 0, height: 44, fontSize: 15, padding: "0 12px" }}
            />
            <button className="btn solid" type="submit" disabled={view.kind === "loading"} style={{ height: 44, padding: "0 20px" }}>
              {SEARCH_TEXTS.button}
            </button>
          </form>
          <div id="geo-address-help" style={{ fontSize: 12, color: "var(--ink3)", marginTop: 8, lineHeight: 1.5 }}>
            {SEARCH_TEXTS.helper}
          </div>

          <div aria-live="polite" style={{ marginTop: 10 }}>
            {view.kind === "loading" && <p style={{ fontSize: 13, color: "var(--ink3)", margin: 0 }}>{SEARCH_TEXTS.loading}</p>}
            {view.kind === "error" && <p style={{ fontSize: 13, margin: 0 }}>{view.text}</p>}
            {view.kind === "done" && <Results res={view.res} onPick={pick} />}
          </div>
        </div>
      )}
    </div>
  );
}

function Results({ res, onPick }: { res: SearchResponse; onPick: (cad: string) => void }) {
  if (res.demo) return <p style={{ fontSize: 13, margin: 0 }}>{SEARCH_TEXTS.demo}</p>;
  if (res.status === "unavailable") return <p style={{ fontSize: 13, margin: 0 }}>{SEARCH_TEXTS.unavailable}</p>;
  const items = res.items ?? [];
  if (res.status === "no_data" || items.length === 0) return <p style={{ fontSize: 13, margin: 0 }}>{SEARCH_TEXTS.empty}</p>;
  const note = totalNote(items.length, res.total ?? null);
  return (
    <div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {items.map((it, i) => (
          <li
            key={`${it.address}|${it.cad ?? ""}|${i}`}
            style={{ display: "flex", flexWrap: "wrap", gap: "6px 12px", alignItems: "center", justifyContent: "space-between", padding: "8px 0", borderTop: i ? "1px solid var(--line, #eef0f2)" : undefined }}
          >
            <span style={{ fontSize: 13.5, flex: "1 1 220px", minWidth: 0 }}>{it.address}</span>
            {it.cad ? (
              <button type="button" className="btn" style={{ minHeight: 44, padding: "0 14px", fontSize: 13 }} onClick={() => onPick(it.cad as string)}>
                {SEARCH_TEXTS.use} {it.cad}
              </button>
            ) : (
              <span style={{ fontSize: 12.5, color: "var(--ink3)" }}>{SEARCH_TEXTS.noParcel}</span>
            )}
          </li>
        ))}
      </ul>
      {note && <p style={{ fontSize: 12.5, color: "var(--ink2)", margin: "8px 0 0" }}>{note}</p>}
      <div style={{ marginTop: 10, fontSize: 11.5, color: "var(--ink3)", lineHeight: 1.5 }}>
        <div>{disclaimerLine(SEARCH_SOURCE, res.sourceDate, res.consultedAt)}</div>
        <div>{SEARCH_TEXTS.caution}</div>
      </div>
    </div>
  );
}
