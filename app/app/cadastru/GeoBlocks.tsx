"use client";

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import {
  BLOCK_META,
  GEO_DEMO_TEXT,
  GEO_NOT_FOUND_TEXT,
  GEO_UNAVAILABLE_TEXT,
  disclaimerLine,
  type GeoBlockId,
} from "@/lib/geo/blocks-meta";
import type { ApartamenteData, EvalBuilding, EvaluareData, Utilities } from "@/lib/geo/evaluare";
import type { ConstructieView } from "@/lib/geo/constructii";
import type { PlanuriData } from "@/lib/geo/planuri";
import type { RiscuriData } from "@/lib/geo/riscuri";
import type { SolData } from "@/lib/geo/sol";
import type { ZonareData } from "@/lib/geo/zonare";
import { formatCadKey } from "@/lib/geo/format";
import { EVAL_SCOPE_TEXTS, evalScope, isTargetBuilding, otherBuildingText, targetFirst } from "@/lib/geo/eval-scope";
import { displayedBlocks, prefetchBlocks } from "@/lib/geo/enabled-blocks";
import { GeoPrefetchStore, IDLE, type BlockState } from "@/lib/geo/prefetch-client";
import { buildingRows, lei, utilityRows } from "@/lib/geo/building-rows";

// Гео-блоки под результатом RBI: открытые данные (geodata.gov.md, gislocal.md, soluri.gov.md).
// Каждый блок раскрывается по клику и только тогда запрашивает данные у нашего сервера
// (/api/geo/<block>); браузер к гос-порталам не обращается. Результат RBI не меняется.

type ApiRes = {
  block: GeoBlockId;
  status: "ok" | "no_data" | "unavailable";
  notFound?: boolean;
  demo?: boolean;
  data?: unknown;
  sourceDate: string | null;
  consultedAt: string;
};

type Loaded = { kind: "loading" } | { kind: "done"; res: ApiRes } | { kind: "error"; text: string };

// Порядок блоков на экране — только включённые (lib/geo/enabled-blocks.ts). «Apartamente» — кнопка
// внутри «Evaluare fiscală».
const ORDER: GeoBlockId[] = displayedBlocks();

const NO_DATA_TEXT: Partial<Record<GeoBlockId, string>> = {
  evaluare: "Nu sunt date de evaluare pentru acest teren.",
  apartamente: "Nu sunt apartamente în datele de evaluare.",
  constructii: "Nu sunt construcții înregistrate pe acest teren.",
  zonare: "Nu sunt date de zonare pentru acest teren sau pentru această localitate.",
  planuri: "Nu sunt planuri urbanistice (PUZ/PUD) înregistrate pentru acest teren. Datele sunt disponibile doar pentru mun. Chișinău.",
  sol: "Nu sunt date despre sol în acest punct (de regulă, teren urban).",
};

async function loadBlock(block: GeoBlockId, cad: string): Promise<Loaded> {
  try {
    const r = await fetch(`/api/geo/${block}?cad=${encodeURIComponent(cad)}`, { cache: "no-store" });
    const j = (await r.json().catch(() => null)) as (ApiRes & { error?: string }) | null;
    if (!r.ok || !j) return { kind: "error", text: j?.error ?? GEO_UNAVAILABLE_TEXT };
    return { kind: "done", res: j };
  } catch {
    return { kind: "error", text: GEO_UNAVAILABLE_TEXT };
  }
}

const txt = (v: string | null | undefined) => (v && v.trim() ? v : "—");

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(140px, 40%) 1fr", gap: "4px 12px", fontSize: 13 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <div style={{ color: "var(--ink3)" }}>{k}</div>
          <div style={{ color: "var(--ink)" }}>{v}</div>
        </div>
      ))}
    </div>
  );
}

const utilRows = (u: Utilities): [string, ReactNode][] => utilityRows(u);

function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink2)", marginBottom: 6 }}>{title}</div>
      {children}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 12.5, color: "var(--ink3)", margin: "4px 0 6px" }}>{children}</div>;
}

function BuildingView({ b }: { b: EvalBuilding }) {
  if (b.neevaluat) return <div style={{ fontSize: 13 }}>Construcția {formatCadKey(b.cad)}: bun imobil neevaluat.</div>;
  return <Rows rows={buildingRows(b)} />;
}

function Apartments({ cad, highlight }: { cad: string; highlight: string | null }) {
  const [state, setState] = useState<Loaded | null>(null);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"nr" | "etaj">("nr");
  const units = state?.kind === "done" && state.res.status === "ok" ? (state.res.data as ApartamenteData).units : [];
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const f = needle ? units.filter((u) => formatCadKey(u.cad).toLowerCase().includes(needle) || u.cad.includes(needle)) : units;
    const num = (s: string | null) => (s && /^-?\d+$/.test(s) ? Number(s) : Number.POSITIVE_INFINITY);
    const sorted = [...f].sort((a, b) =>
      sort === "etaj" ? num(a.etaj) - num(b.etaj) || a.cad.localeCompare(b.cad, "en", { numeric: true }) : a.cad.localeCompare(b.cad, "en", { numeric: true }),
    );
    return targetFirst(sorted, highlight); // введённая квартира — первой строкой
  }, [units, q, sort, highlight]);

  if (!state) {
    return (
      <button
        className="btn"
        style={{ marginTop: 10 }}
        onClick={async () => {
          setState({ kind: "loading" });
          setState(await loadBlock("apartamente", cad));
        }}
      >
        Apartamente →
      </button>
    );
  }
  if (state.kind === "loading") return <p style={{ fontSize: 13, color: "var(--ink3)" }}>Se încarcă apartamentele…</p>;
  if (state.kind === "error") return <p style={{ fontSize: 13 }}>{state.text}</p>;
  if (state.res.status !== "ok") return <p style={{ fontSize: 13 }}>{state.res.status === "no_data" ? NO_DATA_TEXT.apartamente : GEO_UNAVAILABLE_TEXT}</p>;
  return (
    <Sub title={`Apartamente (${units.length})`}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <input type="text" placeholder="Caută după nr. cadastral" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "1 1 200px", height: 34, padding: "0 10px", fontSize: 13 }} />
        <select value={sort} onChange={(e) => setSort(e.target.value as "nr" | "etaj")} style={{ height: 34, fontSize: 13 }}>
          <option value="nr">Sortare: nr. cadastral</option>
          <option value="etaj">Sortare: etaj</option>
        </select>
      </div>
      <div style={{ maxHeight: 360, overflow: "auto", border: "1px solid var(--line, #eef0f2)", borderRadius: 8 }}>
        <table style={{ width: "100%", fontSize: 12.5, borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--ink3)", position: "sticky", top: 0, background: "var(--bg, #fff)" }}>
              <th style={{ padding: "6px 8px" }}>Nr. cadastral</th>
              <th style={{ padding: "6px 8px" }}>Suprafața, m.p.</th>
              <th style={{ padding: "6px 8px" }}>Etaj</th>
              <th style={{ padding: "6px 8px", textAlign: "right" }}>Valoarea estimată</th>
            </tr>
          </thead>
          <tbody>
            {list.map((u) => (
              <tr
                key={u.cad}
                style={{
                  borderTop: "1px solid var(--line, #eef0f2)",
                  ...(u.cad === highlight ? { background: "var(--accent-bg, #eef4ff)", fontWeight: 600 } : {}),
                }}
              >
                <td style={{ padding: "5px 8px", whiteSpace: "nowrap" }}>
                  {formatCadKey(u.cad)}
                  {u.cad === highlight && <span style={{ color: "var(--ink3)", fontWeight: 400 }}> · {EVAL_SCOPE_TEXTS.highlight}</span>}
                </td>
                <td style={{ padding: "5px 8px" }}>{u.suprafata ?? "—"}</td>
                <td style={{ padding: "5px 8px" }}>{txt(u.etaj)}</td>
                <td style={{ padding: "5px 8px", textAlign: "right", whiteSpace: "nowrap" }}>{lei(u.valoare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Notes block="apartamente" res={state.res} />
    </Sub>
  );
}

function EvaluareView({ data, cad }: { data: EvaluareData; cad: string }) {
  const p = data.parcel;
  const scope = evalScope(data);
  return (
    <div>
      {scope.kind === "other_building" && <Note>{otherBuildingText(scope)}</Note>}
      {data.unit && (
        <Sub title={`${EVAL_SCOPE_TEXTS.unitTitle} ${formatCadKey(data.unit.cad)}`}>
          <Rows
            rows={[
              [EVAL_SCOPE_TEXTS.unitType, txt(data.unit.tip)],
              [EVAL_SCOPE_TEXTS.unitArea, data.unit.suprafata ?? "—"],
              [EVAL_SCOPE_TEXTS.unitFloor, txt(data.unit.etaj)],
              [EVAL_SCOPE_TEXTS.unitValue, lei(data.unit.valoare)],
            ]}
          />
        </Sub>
      )}
      {p && (
        <Sub title={`Teren ${formatCadKey(p.cad)}`}>
          {p.neevaluat ? (
            <div style={{ fontSize: 13 }}>Bun imobil neevaluat.</div>
          ) : (
            <Rows
              rows={[
                ["Adresa", txt(p.adresa)],
                ["Suprafața, ha", txt(p.suprafataHa)],
                ["Modul de utilizare", txt(p.modUtilizare)],
                ...(p.drumAcces ? ([["Drum de acces", p.drumAcces]] as [string, ReactNode][]) : []),
                ...utilRows(p.utilitati),
                ["Valoarea estimată", lei(p.valoare)],
              ]}
            />
          )}
        </Sub>
      )}
      {data.buildings.map((b) => (
        <Sub key={b.cad} title={`${isTargetBuilding(scope, b.cad) ? EVAL_SCOPE_TEXTS.wholeBuilding : b.isBlock ? "Bloc locativ" : "Construcția"} ${formatCadKey(b.cad)}`}>
          {isTargetBuilding(scope, b.cad) && (
            <Note>{scope.kind === "unit" ? EVAL_SCOPE_TEXTS.wholeBuildingNote : EVAL_SCOPE_TEXTS.unitMissing}</Note>
          )}
          <BuildingView b={b} />
        </Sub>
      ))}
      {/* Список квартир — только для МКД (блок S1 или «… cu apartamente»). */}
      {data.unitsCount > 0 && data.buildings.some((b) => b.isBlock || /apartament/i.test(b.tipUtilizare ?? "")) && <Apartments cad={cad} highlight={data.target?.unitCad ?? null} />}
    </div>
  );
}

function ConstructiiView({ list }: { list: ConstructieView[] }) {
  return (
    <div style={{ marginTop: 8 }}>
      {list.map((c) => {
        const details = [c.destinatie ?? c.tipUtilizare, c.an ? `anul ${c.an}` : null, c.etaje ? `${c.etaje} etaje` : null].filter(Boolean).join(" · ");
        return (
          <div key={c.cad} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 13, padding: "6px 0", borderTop: "1px solid var(--line, #eef0f2)" }}>
            <div>
              <div style={{ fontWeight: 600 }}>{formatCadKey(c.cad)}</div>
              {details && <div style={{ color: "var(--ink3)", fontSize: 12 }}>{details}</div>}
            </div>
            <div style={{ whiteSpace: "nowrap" }}>{c.aria ? `${c.aria} la sol` : "—"}</div>
          </div>
        );
      })}
      <div style={{ fontSize: 11.5, color: "var(--ink3)", marginTop: 6 }}>
        Detaliile (anul, nr. etaje, destinația) apar după deschiderea blocului „Evaluare fiscală”, dacă sunt disponibile.
      </div>
    </div>
  );
}

function ZoneText({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  const short = text.length > 700 && !full;
  return (
    <div style={{ fontSize: 12.5, color: "var(--ink2)", whiteSpace: "pre-line", lineHeight: 1.5 }}>
      {short ? `${text.slice(0, 700)}…` : text}
      {text.length > 700 && (
        <div>
          <button type="button" className="btn" style={{ marginTop: 6, height: 30, fontSize: 12 }} onClick={() => setFull(!full)}>
            {full ? "Mai puțin" : "Textul complet RLU"}
          </button>
        </div>
      )}
    </div>
  );
}

function ZonareView({ data }: { data: ZonareData }) {
  return (
    <div>
      {data.multiple && (
        <div className="note note-warn" style={{ marginTop: 8 }}>
          Terenul se află în mai multe zone.
        </div>
      )}
      {data.historicalNote && (
        <div className="note note-warn" style={{ marginTop: 8 }}>
          Pentru zona istorică RLU nu se aplică până la aprobarea PUZ.
        </div>
      )}
      {data.zones.map((z) => (
        <Sub key={z.code} title={`Zona ${z.code}`}>
          <ZoneText text={z.text} />
        </Sub>
      ))}
    </div>
  );
}

function PlanuriView({ data }: { data: PlanuriData }) {
  return (
    <div style={{ marginTop: 8 }}>
      {data.docs.map((d, i) => (
        <div key={i} style={{ padding: "6px 0", borderTop: i ? "1px solid var(--line, #eef0f2)" : undefined }}>
          <Rows
            rows={[
              ["Tip", txt(d.tip)],
              ["Zona", txt(d.zona)],
              ["Etapa", txt(d.etapa)],
              ["Decizie", d.decizie ? `nr. ${d.decizie.nr} din ${d.decizie.data}` : "—"],
            ]}
          />
        </div>
      ))}
    </div>
  );
}

function RiscuriView({ data }: { data: RiscuriData }) {
  const rows: [string, ReactNode][] = [["Seismicitate (zona seismică)", data.seismic != null ? `${data.seismic} grade` : "—"]];
  if (data.chisinau) {
    rows.push(["Umpluturi de sol (adâncime max.)", data.fillSoilMaxDepthM != null ? `${data.fillSoilMaxDepthM} m` : data.partial ? "—" : "nu sunt"]);
    rows.push(["Centrul istoric (zonă protejată)", data.historicalCentre == null ? "—" : data.historicalCentre.inside ? "da" : "nu"]);
  }
  return (
    <div>
      <div style={{ marginTop: 8 }}>
        <Rows rows={rows} />
      </div>
      {data.chisinau && data.historicalCentre?.inside && data.historicalCentre.text && (
        <div style={{ fontSize: 12, color: "var(--ink3)", marginTop: 6, whiteSpace: "pre-line" }}>{data.historicalCentre.text}</div>
      )}
      {data.chisinau && data.geology && data.geology.length > 0 && (
        <Sub title={data.geology.length > 1 ? "Geologia inginerească — terenul se află în mai multe zone" : "Geologia inginerească"}>
          {data.geology.map((g) => (
            <div key={g.code} style={{ marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13 }}>Zona {g.code}</div>
              <ZoneText text={g.text} />
            </div>
          ))}
        </Sub>
      )}
      {!data.chisinau && (
        <div style={{ fontSize: 12.5, color: "var(--ink3)", marginTop: 8 }}>
          Geologia inginerească, umpluturile de sol și centrul istoric sunt disponibile doar pentru mun. Chișinău.
        </div>
      )}
      {data.partial && <div style={{ fontSize: 12, color: "var(--ink3)", marginTop: 6 }}>Unele surse nu au răspuns; datele pot fi incomplete.</div>}
    </div>
  );
}

function SolView({ data }: { data: SolData }) {
  return (
    <div style={{ marginTop: 8 }}>
      {data.soils.map((s) => (
        <Rows key={s.name} rows={[["Tipul de sol", s.name], ["Nota de bonitate", s.bonitet != null ? String(s.bonitet) : "—"]]} />
      ))}
    </div>
  );
}

function Notes({ block, res }: { block: GeoBlockId; res: ApiRes }) {
  const meta = BLOCK_META[block];
  return (
    <div style={{ marginTop: 10, fontSize: 11.5, color: "var(--ink3)", lineHeight: 1.5 }}>
      <div>{disclaimerLine(meta.source, res.sourceDate, res.consultedAt)}</div>
      {meta.extra.map((e) => (
        <div key={e}>{e}</div>
      ))}
    </div>
  );
}

function renderOk(block: GeoBlockId, data: unknown, cad: string): ReactNode {
  switch (block) {
    case "evaluare":
      return <EvaluareView data={data as EvaluareData} cad={cad} />;
    case "constructii":
      return <ConstructiiView list={(data as { buildings: ConstructieView[] }).buildings} />;
    case "zonare":
      return <ZonareView data={data as ZonareData} />;
    case "planuri":
      return <PlanuriView data={data as PlanuriData} />;
    case "riscuri":
      return <RiscuriView data={data as RiscuriData} />;
    case "sol":
      return <SolView data={data as SolData} />;
    default:
      return null;
  }
}

const noopSubscribe = () => () => {};
const getIdle = () => IDLE;

// Состояние блока из хранилища предзагрузки (в демо хранилища нет — всегда «idle»).
function useBlockState(store: GeoPrefetchStore | null, block: GeoBlockId): BlockState {
  return useSyncExternalStore(store ? store.subscribe : noopSubscribe, store ? () => store.get(block) : getIdle, getIdle);
}

function Block({ block, cad, demo, store, open, onToggle }: { block: GeoBlockId; cad: string; demo: boolean; store: GeoPrefetchStore | null; open: boolean; onToggle: (open: boolean) => void }) {
  const state = useBlockState(store, block);
  const meta = BLOCK_META[block];

  function toggle() {
    const next = !open;
    onToggle(next);
    // Уже идущая предзагрузка подхватывается (без повторного запроса); иначе — одиночный запрос.
    if (next && store) store.ensure(block);
  }

  let body: ReactNode = null;
  if (demo) body = <p style={{ fontSize: 13 }}>{GEO_DEMO_TEXT}</p>;
  else if (state.kind === "idle" || state.kind === "loading") body = <p style={{ fontSize: 13, color: "var(--ink3)" }}>Se încarcă…</p>;
  else if (state.kind === "error") body = <p style={{ fontSize: 13 }}>{state.text}</p>;
  else {
    const r = state.res;
    if (r.demo) body = <p style={{ fontSize: 13 }}>{GEO_DEMO_TEXT}</p>;
    else if (r.status === "unavailable") body = <p style={{ fontSize: 13 }}>{GEO_UNAVAILABLE_TEXT}</p>;
    else if (r.status === "no_data")
      body = (
        <>
          <p style={{ fontSize: 13 }}>{r.notFound ? GEO_NOT_FOUND_TEXT : NO_DATA_TEXT[block] ?? GEO_UNAVAILABLE_TEXT}</p>
          {!r.notFound && <Notes block={block} res={r} />}
        </>
      );
    else
      body = (
        <>
          {renderOk(block, r.data, cad)}
          <Notes block={block} res={r} />
        </>
      );
  }

  return (
    <div style={{ border: "1px solid var(--line, #eef0f2)", borderRadius: 10, marginTop: 8 }}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", background: "none", border: 0, cursor: "pointer", fontSize: 14, fontWeight: 600, color: "var(--ink)" }}
      >
        <span>{meta.title}</span>
        <span aria-hidden style={{ color: "var(--ink3)" }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && <div style={{ padding: "0 14px 12px" }}>{body}</div>}
    </div>
  );
}

// openBlocks / onOpenChange — необязательны: страница проверки хранит открытые блоки в провайдере,
// чтобы они переживали уход в другой раздел; без них блок хранит своё состояние сам.
export function GeoBlocks({ cad, demo = false, openBlocks, onOpenChange }: { cad: string; demo?: boolean; openBlocks?: string[]; onOpenChange?: (block: string, open: boolean) => void }) {
  const [localOpen, setLocalOpen] = useState<string[]>([]);
  const opened = openBlocks ?? localOpen;
  const setOpened = (block: string, open: boolean) => {
    if (onOpenChange) onOpenChange(block, open);
    else setLocalOpen((l) => (open ? [...l, block] : l.filter((b) => b !== block)));
  };
  // Предзагрузка включённых блоков сразу после успешной проверки RBI (компонент монтируется только
  // тогда). Хранилище создаётся в эффекте — корректно и при двойном запуске эффектов в dev.
  // Смена номера / уход со страницы / сброс по логотипу → abort().
  const [store, setStore] = useState<GeoPrefetchStore | null>(null);
  useEffect(() => {
    if (demo) return;
    const s = new GeoPrefetchStore(cad, prefetchBlocks(), { unavailableText: GEO_UNAVAILABLE_TEXT });
    setStore(s);
    s.start();
    return () => {
      s.abort();
      setStore(null);
    };
  }, [cad, demo]);

  // После возврата на страницу уже раскрытые блоки (в т.ч. загружаемые по кнопке) подгружаются снова.
  useEffect(() => {
    if (!store) return;
    for (const b of ORDER) if (opened.includes(b)) store.ensure(b);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  return (
    <div style={{ marginTop: 18 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink2)" }}>Date deschise despre teren</div>
      <div style={{ fontSize: 12, color: "var(--ink3)", marginTop: 2 }}>
        Informație suplimentară din portaluri publice. Nu modifică datele din registru de mai sus.
      </div>
      {ORDER.map((b) => (
        <Block key={b} block={b} cad={cad} demo={demo} store={store} open={opened.includes(b)} onToggle={(o) => setOpened(b, o)} />
      ))}
    </div>
  );
}
