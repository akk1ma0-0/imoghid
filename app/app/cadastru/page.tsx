"use client";

import { ServiceConsentLabel, ServiceConsentVersionField } from "@/components/ServiceConsentLabel";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDemo } from "@/app/contexts/DemoContext";
import { DEMO_CADASTRU_RESULT } from "@/lib/demo-data";
import { GeoBlocks } from "./GeoBlocks";
import { useCadastruSession } from "./CadastruSessionProvider";
import { checkedCadOf, type LookupOutcome } from "@/lib/cadastru-session";
import {
  CAD_ERROR_TEXT,
  CAD_NO_RIGHTS_DATA_TEXT,
  CAD_SEARCH_PLACEHOLDER,
  cadSearchHints,
  ENABLE_ADDRESS_SEARCH,
  isValidCadastralNumber,
} from "@/lib/cadastru-config";

// Флаг в досье: три состояния. "Nu s-a putut verifica" (и всё прочее) → null = неизвестно,
// НЕ false: иначе анализ/Claude/отчёт читают «не проверено» как «нет обременений».
function flagToTri(v: string): boolean | null {
  if (v === "Există") return true;
  if (v === "Nu există") return false;
  return null;
}
// Плейсхолдер «—» (поля нет в источнике) в досье не переносим.
const noDash = (v: string | undefined) => (!v || v === "—" ? "" : v);

// Предобработка скриншота для OCR (Canvas): 2x при ширине < 1500px, grayscale, бинаризация.
function preprocessImage(file: File): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(img.src);
      const scale = img.width < 1500 ? 2 : 1;
      const canvas = document.createElement("canvas");
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("canvas"));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imageData.data;
      for (let i = 0; i < data.length; i += 4) {
        const avg = (data[i] + data[i + 1] + data[i + 2]) / 3;
        const val = avg > 128 ? 255 : 0; // порог контраста
        data[i] = data[i + 1] = data[i + 2] = val;
      }
      ctx.putImageData(imageData, 0, 0);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("blob"))), "image/png");
    };
    img.onerror = () => reject(new Error("image"));
    img.src = URL.createObjectURL(file);
  });
}

// Три состояния гревэрилор по распарсенному тексту секции:
//  · «Nu există» — явный отрицательный маркер или пусто-с-прочерком → зелёный;
//  · «Există»    — секция содержит именованное обременение (ipotecă, sechestru, litigiu…) → жёлтый/красный;
//  · «Nu s-a putut verifica» — секция не найдена в тексте вообще → жёлтый (не молчаливый зелёный).
// Явный отрицательный маркер: «Nu există/Nu sunt/Nu au fost înregistrate», «lipsă/lipsesc»,
// «absent(e)», «neidentificat(e)», «fără», «niciun/nicio», одиночный прочерк «-».
const NEG_ENCUMBRANCE =
  /nu\s*(exist|sunt|au fost|s-au|se\b)|lips[ăa]|absent|neidentificat|f[ăa]r[ăa](?=\s|[,.;:)]|$)|niciun\b|nici\s*o\b|^\s*[-–—]\s*$/i;

function classifyEncumbrance(s: string | undefined | null): string {
  const t = (s ?? "").trim();
  if (!t) return "Nu s-a putut verifica"; // секция не найдена / пусто
  if (NEG_ENCUMBRANCE.test(t)) return "Nu există";
  return "Există"; // любое иное непустое содержимое = обременение указано
}

// Парсер кадастрального текста (вставка / OCR). Только client-side регулярки, без API.
function parseCadastralText(text: string) {
  const grab = (re: RegExp) => {
    const m = text.match(re);
    return m ? m[1].trim() : "";
  };
  // Suprafața: число + единица (m.p./m²/ha/hectare). Возвращаем строку с нормализованной
  // единицей — гектары (ha) для участков, m² для квартир/помещений.
  const grabArea = (): string => {
    const m = text.match(/([\d.,]+)\s*(m\.?p\.?|m²|ha|hectare)/i);
    if (m) {
      const num = m[1].replace(/\s+/g, "").trim();
      const unit = /ha|hectare/i.test(m[2]) ? "ha" : "m²";
      return num ? `${num} ${unit}` : "";
    }
    // fallback: «Suprafața: 59.70» без явной единицы → m²
    const f = text.match(/suprafa[țt]a[:\s]+([\d\s.,]+)/i);
    if (f) {
      const num = f[1].replace(/\s+/g, "").trim();
      return num ? `${num} m²` : "";
    }
    return "";
  };
  // Valoare устойчиво к OCR-артефактам (мусор в начале строки, запятая вместо двоеточия,
  // искажённое «valoare»: «|. oarca estimată a bunului imobil, 382 252»). Ловим число в строке
  // с estimat/valoare/bunului imobil; fallback — любое число > 10000 рядом с «lei».
  const extractValoare = (): string => {
    // [^0-9\n] — не пересекаем перенос строки, иначе цепляем цифры следующей строки
    // (например фрагмент кадастрового номера), когда в строке valoare нет суммы.
    const m = text.match(/(?:estimat|valoare|bunului\s+imobil)[^0-9\n]{0,60}(\d[\d\s]{2,})(?:\s*lei)?/i);
    if (m) {
      const num = m[1].replace(/\s+/g, "");
      if (num) return num;
    }
    const f = text.match(/lei[:\s,|.]*([\d\s]{4,})/i);
    if (f) {
      const num = f[1].replace(/\s+/g, "");
      if (num && Number(num) > 10000) return num;
    }
    return "";
  };
  return {
    numarCadastral: grab(/numărul cadastral[:\s]+([0-9.]+)/i),
    adresa: grab(/adresa[:\s]+(.+)/i),
    destinatie: grab(/destinație[:\s]+(.+)/i),
    suprafata: grabArea(),
    valoare: extractValoare(),
    tipProprietate: grab(/tipul de proprietate[:\s]+(.+)/i),
    alteDrepturiReale: grab(/alte drepturi reale[:\s]+(.+)/i),
    notari: grab(/notări[:\s]+(.+)/i),
    interdictii: grab(/interdicții[:\s]+(.+)/i),
  };
}

type TraceStep = { s: "ok" | "run" | "wait"; title: string; val?: string; step?: string };
type CadRecord = {
  addr: string;
  supr: string;
  suprM2?: number | null; // площадь числом из MConnect ("87.90 m.p." → 87.9)
  dest: string;
  val: string;
  prop: string;
  dr: string;
  not: string;
  int: string;
  titulari?: string | null; // «N titulari de drepturi, cote: …» — без персональных данных
  rightsNoData?: boolean; // в ответе нет данных о правах (≠ «нет обременений»)
};
type Building = { bcad: string; addr: string; teren: string; apts: number[] };

// Флаг — только для чтения; значение приходит из парсера, пользователь его не меняет.
// Три состояния: «Nu există» → зелёный; «Nu s-a putut verifica» → жёлтый (не подтверждено);
// иначе (обременение указано) → красный для блокеров (Interdicții), жёлтый для остальных.
function FlagBox({ k, v, critical }: { k: string; v: string; critical?: boolean }) {
  const clear = v === "Nu există";
  const unknown = v === "Nu s-a putut verifica";
  const cls = clear ? "ok" : unknown ? "warn" : critical ? "bad" : "warn";
  const icon = clear ? "✓ " : unknown ? "? " : "! ";
  return (
    <div className={`fl2-box ${cls}`}>
      <div className="fl2-k">{k}</div>
      <div className="fl2-v">{icon + v}</div>
    </div>
  );
}

function Trace({ steps }: { steps: TraceStep[] }) {
  return (
    <div style={{ marginTop: 16 }}>
      <div
        style={{
          fontSize: 12,
          fontWeight: 500,
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          color: "var(--ink3)",
          marginBottom: 7,
        }}
      >
        Pașii verificării
      </div>
      <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {steps.map((t, i) => (
          <li className="cad-tr-item" key={i}>
            {t.s === "ok" ? (
              <span className="cad-tk ok">✓</span>
            ) : t.s === "run" ? (
              <span className="cad-tk run">
                <span className="cad-spin" />
              </span>
            ) : (
              <span className="cad-tk wait">{t.step || "!"}</span>
            )}
            <span>
              <b>{t.title}</b>
              {t.val && (
                <>
                  <br />
                  <span className="cad-tr-val">{t.val}</span>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Корень страницы. Состояние проверки живёт в CadastruSessionProvider (app/app/layout.tsx): уход в другой
// раздел его не сбрасывает и запрос не отменяет. Очистка — только кнопкой «Căutare nouă»: она чистит
// память провайдера и sessionStorage и меняет key экрана (локальное состояние поднимается заново).
// Клик по логотипу / иконке «Verificare imobil» ничего не сбрасывает. На сервер сброс ничего не шлёт.
export default function CadastruPage() {
  const [epoch, setEpoch] = useState(0);
  const { store } = useCadastruSession();
  useEffect(() => {
    if (epoch > 0) document.getElementById("search-input")?.focus();
  }, [epoch]);
  return (
    <CadastruScreen
      key={epoch}
      onNewSearch={() => {
        store.clear();
        setEpoch((n) => n + 1);
        window.scrollTo({ top: 0 });
      }}
    />
  );
}

function CadastruScreen({ onNewSearch }: { onNewSearch: () => void }) {
  const router = useRouter();
  const { isDemoMode } = useDemo();
  const { store, snap } = useCadastruSession();
  const [query, setQuery] = useState("");
  const [trace, setTrace] = useState<TraceStep[] | null>(null);
  const [record, setRecord] = useState<{ cadastralNo: string; record: CadRecord } | null>(null);
  const [picker, setPicker] = useState<{ building: Building; note: string } | null>(null);
  const [fallback, setFallback] = useState<{ title: string; text: string } | null>(null);
  // Доплата sobre-limit (Этап B): при 402 предлагаем доплатить за верификацию.
  const [overage, setOverage] = useState<{ feeMdl: number; feature: string } | null>(null);
  const [overageConsent, setOverageConsent] = useState(false);
  const [confirmed, setConfirmed] = useState<{ addr: string; cad: string } | null>(null);
  // Источник результата: live — реестр; mock/demo — демонстрационные данные (не из реестра);
  // null — ручной ввод/OCR или результата нет.
  const [resultSource, setResultSource] = useState<"live" | "mock" | "demo" | null>(null);

  // ── Ввод вручную (текст / скриншот OCR) ──
  const imgInputRef = useRef<HTMLInputElement>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTab, setManualTab] = useState<"text" | "image">("text");
  const [manualText, setManualText] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false);
  // Номер из успешного ответа проверки RBI (поле номера в карточке редактируемое — гео-блоки берут
  // именно проверенный номер). null — проверки не было (ручной ввод, OCR, ошибка).
  const [checkedCad, setCheckedCad] = useState<string | null>(null);
  const [ocrRawText, setOcrRawText] = useState<string | null>(null);
  // Идущая проверка RBI НЕ отменяется при уходе со страницы: запрос ведёт CadastruSessionProvider
  // (lib/cadastru-session.ts), сервер всё равно доводит его до конца и списывает проверку; результат
  // ждёт в памяти провайдера и подхватывается при возврате (эффект ниже).
  const [parseWarn, setParseWarn] = useState<string | null>(null);

  // Mod Demo — показываем готовую карточку результата (без реального поиска/OCR).
  useEffect(() => {
    if (isDemoMode && !record) {
      const r = DEMO_CADASTRU_RESULT;
      setManualMode(true);
      setResultSource("demo");
      setRecord({
        cadastralNo: r.cadastralNo,
        record: { addr: r.addr, supr: r.supr, dest: r.dest, val: r.val, prop: r.prop, dr: r.dr, not: r.not, int: r.int },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemoMode]);

  // Флаги (alte drepturi / notări / interdicții) — readonly, всегда из парсера сырого OCR-текста.
  // При любом ручном изменении поля пересчитываем их заново (для поиска raw нет — флаги из API).
  function recomputeFlags(rec: { cadastralNo: string; record: CadRecord }) {
    if (!ocrRawText) return rec;
    const p = parseCadastralText(ocrRawText);
    return {
      ...rec,
      record: {
        ...rec.record,
        dr: classifyEncumbrance(p.alteDrepturiReale),
        not: classifyEncumbrance(p.notari),
        int: classifyEncumbrance(p.interdictii),
      },
    };
  }

  // Обновление одного поля редактируемой карточки (+ пересчёт readonly-флагов).
  function updateRec(field: keyof CadRecord, value: string) {
    setRecord((r) => (r ? recomputeFlags({ ...r, record: { ...r.record, [field]: value } }) : r));
  }

  // Заполняет карточку результата из распарсенного текста.
  function applyParsed(text: string): boolean {
    const p = parseCadastralText(text);
    if (!p.numarCadastral && !p.adresa) {
      setOcrError("Nu am putut extrage datele. Verificați formatul textului.");
      return false;
    }
    // Полный сброс прежнего результата перед новым парсингом (без merge старого/нового state).
    setRecord(null);
    setParseWarn(null);
    setTrace(null);
    setPicker(null);
    setFallback(null);
    setManualMode(true);
    setResultSource(null);

    // Предупреждение: подозрительно большая площадь для квартиры (вероятно артефакт OCR).
    // Предупреждение только для m² (для ha большие числа нормальны).
    const suprNum = parseFloat(p.suprafata.replace(",", "."));
    setParseWarn(
      p.suprafata.includes("m²") && Number.isFinite(suprNum) && suprNum > 500
        ? `Suprafața recunoscută (${p.suprafata}) pare neobișnuit de mare — verificați (posibil artefact OCR).`
        : null,
    );

    setRecord({
      cadastralNo: p.numarCadastral || "—",
      record: {
        addr: p.adresa || "—",
        supr: p.suprafata || "—",
        dest: p.destinatie || "—",
        val: p.valoare || "—",
        prop: p.tipProprietate || "—",
        dr: classifyEncumbrance(p.alteDrepturiReale),
        not: classifyEncumbrance(p.notari),
        int: classifyEncumbrance(p.interdictii),
      },
    });
    setManualOpen(false);
    return true;
  }

  // OCR скриншота через Tesseract.js (язык 'ron'); динамический импорт — не грузим на старте.
  async function runOcr(file: File) {
    setOcrError(null);
    setOcrBusy(true);
    setOcrProgress(0);
    try {
      // Предобработка (Canvas): апскейл + grayscale + бинаризация — заметно лучше для скриншотов.
      let input: Blob = file;
      try {
        input = await preprocessImage(file);
      } catch {
        input = file; // если предобработка не удалась — OCR исходника
      }
      const Tesseract = (await import("tesseract.js")).default;
      const { data } = await Tesseract.recognize(input, "ron", {
        logger: (m: { status: string; progress: number }) => {
          if (m.status === "recognizing text") setOcrProgress(Math.round(m.progress * 100));
        },
        tessedit_char_whitelist: "",
        preserve_interword_spaces: "1",
      } as Parameters<typeof Tesseract.recognize>[2]);
      setOcrRawText(data.text);
      if (!applyParsed(data.text)) {
        setOcrError("Nu am putut extrage datele din imagine. Verificați textul recunoscut mai jos.");
      }
    } catch {
      setOcrError("Eroare la recunoașterea imaginii.");
    } finally {
      setOcrBusy(false);
    }
  }

  // Вставка изображения из буфера обмена (Ctrl+V / Cmd+V) на вкладке «Captură de ecran».
  useEffect(() => {
    if (!manualOpen || manualTab !== "image") return;
    function onPaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) runOcr(file);
          break;
        }
      }
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualOpen, manualTab]);

  async function runLookup(rawQuery: string) {
    const raw = rawQuery.trim();
    if (!raw) return;
    setRecord(null);
    setPicker(null);
    setFallback(null);
    setOverage(null);
    setManualMode(false);
    setResultSource(null);
    setCheckedCad(null);
    setOcrRawText(null);
    setParseWarn(null);
    // Без адресного поиска принимается только кадастровый номер: невалидный формат ловим
    // ещё на клиенте — без запроса (сервер проверяет повторно и тоже ничего не списывает).
    if (!ENABLE_ADDRESS_SEARCH && !isValidCadastralNumber(raw)) {
      setTrace(null);
      setFallback(CAD_ERROR_TEXT.INVALID_INPUT);
      return;
    }
    setTrace([{ s: "run", title: "Recunosc datele introduse…" }]);

    // Запрос ведёт провайдер (не отменяется при уходе со страницы); результат подхватывает эффект ниже.
    void store.run(raw);
  }

  // Применение результата проверки к локальному состоянию экрана (в т.ч. при возврате на страницу).
  function applyOutcome(o: LookupOutcome) {
    if (o.kind === "network") {
      setTrace(null);
      setFallback({ title: "Eroare de rețea", text: "Încercați din nou sau deschideți portalul manual." });
    } else if (o.kind === "overage") {
      setTrace(null);
      setOverage(o.overage);
    } else if (o.kind === "error") {
      setTrace(null);
      setFallback({ title: o.title, text: o.text });
    } else if (o.kind === "record") {
      setTrace(o.trace);
      setRecord({ cadastralNo: o.cadastralNo, record: o.record as CadRecord });
      setResultSource(o.source);
      const c = checkedCadOf(o);
      if (c) setCheckedCad(c);
    } else {
      setTrace(o.trace);
      setPicker({ building: o.building, note: o.note });
    }
  }

  // Подхват состояния провайдера: восстановленный номер, идущая проверка, готовый результат.
  // Демо-режим не затрагивается (там своя готовая карточка).
  const appliedOutcome = useRef<LookupOutcome | null>(null);
  useEffect(() => {
    if (isDemoMode) return;
    if (snap.query) setQuery((q) => q || snap.query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.restored, isDemoMode]);
  useEffect(() => {
    if (isDemoMode) return;
    if (snap.phase === "loading") {
      setQuery((q) => q || snap.query);
      setTrace((t) => t ?? [{ s: "run", title: "Recunosc datele introduse…" }]);
    } else if (snap.phase === "done" && snap.outcome && snap.outcome !== appliedOutcome.current) {
      appliedOutcome.current = snap.outcome;
      setQuery((q) => q || snap.query);
      applyOutcome(snap.outcome);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.phase, snap.outcome, isDemoMode]);

  function pickApt(b: Building, n: number) {
    setPicker(null);
    runLookup(`${b.bcad}.${String(n).padStart(3, "0")}`);
  }

  function createDossier() {
    if (!record) return;
    const addr = record.record.addr.replace(" (demo)", "");
    setConfirmed({ addr, cad: record.cadastralNo });

    // ?target=object1 | object2 — какой объект Шага 1 заполнить (для Schimb).
    const target =
      new URLSearchParams(window.location.search).get("target") === "object2"
        ? "object2"
        : "object1";
    const obj = {
      address: addr,
      cadastralNo: record.cadastralNo,
      // Поле шага 1 — «Suprafață (m²)»: из MConnect переносим число, из ручного ввода — как есть.
      suprafata:
        typeof record.record.suprM2 === "number" ? String(record.record.suprM2) : noDash(record.record.supr),
      destinatie: noDash(record.record.dest),
      valoare: noDash(record.record.val),
    };
    // Данные верификации (флаги + поля) как substitut выписки RBI для шага 3.
    // Флаги: true | false | null (null = «Nu s-a putut verifica» → necesită verificare).
    const verImobil = JSON.stringify({
      alteDrepturiReale: flagToTri(record.record.dr),
      notari: flagToTri(record.record.not),
      interdictii: flagToTri(record.record.int),
      // true — реестр не вернул данных о правах: null в флагах = «нет данных», а не «не смогли проверить».
      ...(record.record.rightsNoData ? { drepturiFaraDate: true } : {}),
      suprafata: obj.suprafata,
      destinatie: obj.destinatie,
      valoare: obj.valoare,
    });

    // Мержим в существующий черновик Шага 1, сохраняя данные другого объекта.
    let draft: Record<string, string | boolean> = {};
    try {
      draft = JSON.parse(sessionStorage.getItem("step1_draft") || "{}");
    } catch {
      draft = {};
    }
    draft.fromCadastru = true;
    if (target === "object2") {
      draft.dealType = "SCHIMB"; // второй объект имеет смысл только при обмене
      draft.address2 = obj.address;
      draft.cadastralNo2 = obj.cadastralNo;
      draft.suprafata2 = obj.suprafata;
      draft.destinatie2 = obj.destinatie;
      draft.valoare2 = obj.valoare;
      draft.verificareImobil2 = verImobil;
    } else {
      draft.address = obj.address;
      draft.cadastralNo = obj.cadastralNo;
      draft.suprafata = obj.suprafata;
      draft.destinatie = obj.destinatie;
      draft.valoare = obj.valoare;
      draft.verificareImobil = verImobil;
    }
    try {
      sessionStorage.setItem("step1_draft", JSON.stringify(draft));
    } catch {
      /* ignore */
    }
    setTimeout(() => router.push("/app/transactions/new"), 600);
  }

  return (
    <div style={{ display: "flex", justifyContent: "center", minHeight: "calc(100vh - 52px)" }}>
      <main className="cad-main" style={{ maxWidth: 760, width: "100%" }}>
        <div style={{ textAlign: "center", marginBottom: 36 }}>
          <h1 style={{ fontSize: 34, margin: "0 0 14px" }}>Verificați un obiect în cadastru</h1>
          <p className="sub" style={{ fontSize: 16, maxWidth: 560, margin: "0 auto" }}>
            {ENABLE_ADDRESS_SEARCH
              ? "Căutați obiectul după adresă sau numărul cadastral înainte de a-l lua în lucru."
              : "Căutați obiectul după numărul cadastral înainte de a-l lua în lucru."}{" "}
            Datele confirmate aici se transferă direct în Ghidul tranzacției.
          </p>
        </div>

        {/* ── Căutare ── */}
        <div className="card">
          <div className="card-bd" style={{ padding: "28px 26px 30px" }}>
            <div className="field-group">
              <label style={{ fontSize: 14 }}>
                {ENABLE_ADDRESS_SEARCH ? "Adresă sau număr cadastral" : "Număr cadastral"}
              </label>
              <div style={{ display: "flex", gap: 10 }}>
                <input
                  id="search-input"
                  type="text"
                  placeholder={ENABLE_ADDRESS_SEARCH ? "Adresă sau număr cadastral" : CAD_SEARCH_PLACEHOLDER}
                  aria-describedby="search-hint"
                  style={{
                    flex: 1,
                    height: 54,
                    fontSize: 17,
                    padding: "0 18px",
                  }}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    store.setQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") runLookup(query);
                  }}
                />
                <button
                  className="btn solid"
                  style={{
                    whiteSpace: "nowrap",
                    height: 54,
                    padding: "0 26px",
                    fontSize: 15,
                  }}
                  onClick={() => runLookup(query)}
                >
                  Căutați →
                </button>
                <button
                  id="verify-manual-btn"
                  className="btn"
                  type="button"
                  style={{ whiteSpace: "nowrap", height: 54, padding: "0 18px", fontSize: 14 }}
                  onClick={() => {
                    setOcrError(null);
                    setManualOpen(true);
                  }}
                >
                  ✎ Verifică manual
                </button>
                {(query || trace || record || picker || fallback || overage || manualMode) && (
                  <button
                    id="new-search-btn"
                    className="btn"
                    type="button"
                    style={{ whiteSpace: "nowrap", height: 54, padding: "0 18px", fontSize: 14 }}
                    onClick={onNewSearch}
                  >
                    Căutare nouă
                  </button>
                )}
              </div>
              {/* Постоянная подсказка формата — видна и во время ввода. */}
              <div id="search-hint" style={{ fontSize: 12.5, color: "var(--ink3)", marginTop: 6, lineHeight: 1.5 }}>
                {cadSearchHints().map((h) => (
                  <div key={h}>{h}</div>
                ))}
              </div>
            </div>

            {trace && <Trace steps={trace} />}

            {picker && (
              <div style={{ marginTop: 16 }}>
                <div style={{ fontSize: 13, color: "var(--ink2)", marginBottom: 8 }}>{picker.note}</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {picker.building.apts.map((n) => (
                    <span key={n} className="cad-apt-chip" onClick={() => pickApt(picker.building, n)}>
                      {n}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {fallback && (
              <div className="notice red" style={{ marginTop: 16 }}>
                <div className="notice-dot" />
                <div>
                  <b>{fallback.title}</b>
                  <p style={{ margin: "4px 0 8px" }}>{fallback.text}</p>
                  <a className="btn" href="https://www.cadastru.md/ecadastru" target="_blank" rel="noopener noreferrer">
                    Deschideți e-Cadastru manual →
                  </a>
                </div>
              </div>
            )}

            {overage && (
              <div className="card" style={{ marginTop: 16, borderColor: "var(--blue, #2563eb)" }}>
                <div className="card-bd">
                  <p style={{ fontSize: 13.5, lineHeight: 1.55, marginBottom: 10 }}>
                    Ați atins limita planului pentru verificări cadastrale. Doriți să continuați
                    contra cost — <b>{overage.feeMdl} MDL</b> pentru acest obiect?
                  </p>
                  <label
                    style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, lineHeight: 1.5, marginBottom: 10, cursor: "pointer" }}
                  >
                    <input
                      type="checkbox"
                      checked={overageConsent}
                      onChange={(e) => setOverageConsent(e.target.checked)}
                      style={{ marginTop: 2, flexShrink: 0 }}
                    />
                    <ServiceConsentLabel />
                  </label>
                  <form method="POST" action="/api/payments/start">
                    <input type="hidden" name="purpose" value="OVERAGE" />
                    <input type="hidden" name="feature" value={overage.feature} />
                    <input type="hidden" name="agreedToTerms" value={overageConsent ? "true" : "false"} />
                    <ServiceConsentVersionField />
                    <button type="submit" className="btn solid" disabled={!overageConsent}>
                      Plătește {overage.feeMdl} MDL și continuă →
                    </button>
                  </form>
                  <p style={{ fontSize: 11.5, color: "var(--ink3)", marginTop: 8, lineHeight: 1.5 }}>
                    După confirmarea plății, reveniți și repetați căutarea.
                  </p>
                </div>
              </div>
            )}

            {record && (
              <div id="result-card" style={{ marginTop: 18 }}>
                {resultSource === "demo" || resultSource === "mock" ? (
                  <div className="note note-warn" style={{ marginBottom: 12 }}>
                    {resultSource === "mock"
                      ? "Date demonstrative — nu provin din Registrul bunurilor imobile."
                      : "Date demonstrative — nu provin din registru."}
                  </div>
                ) : (
                  manualMode && (
                    <div className="note note-warn" style={{ marginBottom: 12 }}>
                      Date introduse manual — nu sunt verificate oficial. Pentru certitudine juridică
                      comandați extrasul oficial din RBI.
                    </div>
                  )
                )}
                {parseWarn && (
                  <div className="notice amber" style={{ marginBottom: 12 }}>
                    <div className="notice-dot" />
                    <div>
                      <b>{parseWarn}</b>
                    </div>
                  </div>
                )}

                {/* Поля редактируемые — можно исправить ошибку OCR прямо здесь, до «Creați dosarul». */}
                <div className="field-group">
                  <label>Adresă</label>
                  <input type="text" value={record.record.addr} onChange={(e) => updateRec("addr", e.target.value)} />
                </div>
                {/* «Tip proprietate» и «Valoare (evaluare)» есть только в ручном вводе / OCR —
                    в ответе MConnect (GetRealEstate) этих полей нет, поэтому для него скрыты. */}
                <div className="field-row">
                  <div className="field-group">
                    <label>Număr cadastral</label>
                    <input
                      type="text"
                      value={record.cadastralNo}
                      onChange={(e) => setRecord((r) => (r ? recomputeFlags({ ...r, cadastralNo: e.target.value }) : r))}
                    />
                  </div>
                  {manualMode ? (
                    <div className="field-group">
                      <label>Tip proprietate</label>
                      <input type="text" value={record.record.prop} onChange={(e) => updateRec("prop", e.target.value)} />
                    </div>
                  ) : (
                    <div className="field-group">
                      <label>Suprafață</label>
                      <input type="text" value={record.record.supr} onChange={(e) => updateRec("supr", e.target.value)} />
                    </div>
                  )}
                </div>
                {manualMode && (
                  <div className="field-row">
                    <div className="field-group">
                      <label>Suprafață</label>
                      <input type="text" value={record.record.supr} onChange={(e) => updateRec("supr", e.target.value)} />
                    </div>
                    <div className="field-group">
                      <label>Valoare (evaluare)</label>
                      <input type="text" value={record.record.val} onChange={(e) => updateRec("val", e.target.value)} />
                    </div>
                  </div>
                )}
                <div className="field-group">
                  <label>Destinație</label>
                  <input type="text" value={record.record.dest} onChange={(e) => updateRec("dest", e.target.value)} />
                </div>

                {record.record.rightsNoData &&
                [record.record.dr, record.record.not, record.record.int].every((v) => v !== "Există") ? (
                  // Нет данных о правах: НЕ показываем «Nu există» по трём пунктам (это было бы ложным
                  // «нет обременений») — один жёлтый блок с отсылкой к официальной выписке.
                  <div className="note note-warn" style={{ marginTop: 4 }}>
                    <strong>{CAD_NO_RIGHTS_DATA_TEXT}.</strong>
                  </div>
                ) : (
                  <>
                    <div className="cad-flags" style={{ marginTop: 4 }}>
                      <FlagBox k="Alte drepturi reale" v={record.record.dr} />
                      <FlagBox k="Notări" v={record.record.not} />
                      <FlagBox k="Interdicții" v={record.record.int} critical />
                    </div>
                    {record.record.rightsNoData && (
                      <div className="note note-warn" style={{ marginTop: 10 }}>
                        Datele privind drepturile patrimoniale sunt incomplete; comandați extrasul oficial.
                      </div>
                    )}
                  </>
                )}
                {record.record.titulari && (
                  <div className="note" style={{ marginTop: 10 }}>
                    {record.record.titulari}
                  </div>
                )}

                {ocrRawText && (
                  <details className="ocr-raw">
                    <summary>Text recunoscut (verificați manual)</summary>
                    <pre>{ocrRawText}</pre>
                  </details>
                )}

                {resultSource === "live" ? (
                  <div className="note note-warn" style={{ marginTop: 10 }}>
                    Date din sursa oficială (Registrul bunurilor imobile, prin Agenția de Guvernare
                    Electronică), la momentul verificării. Nu înlocuiesc extrasul oficial. Datele
                    personale ale titularilor nu sunt afișate (Legea 195/2024).
                  </div>
                ) : (
                  resultSource && (
                    <div className="note note-warn" style={{ marginTop: 10 }}>
                      Date demonstrative — nu provin din Registrul bunurilor imobile.
                    </div>
                  )
                )}
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <a className="btn" href="https://www.cadastru.md/ecadastru" target="_blank" rel="noopener noreferrer">
                    Deschideți e-Cadastru ↗
                  </a>
                  <button id="creati-dosarul-btn" className="btn solid" onClick={createDossier}>
                    Creați dosarul ↓
                  </button>
                </div>

                {/* Гео-блоки (открытые данные) — под результатом RBI, грузятся по клику. */}
                {resultSource === "demo" ? (
                  <GeoBlocks cad={record.cadastralNo} demo />
                ) : (
                  checkedCad && !manualMode && <GeoBlocks key={checkedCad} cad={checkedCad} openBlocks={snap.openBlocks} onOpenChange={store.setBlockOpen.bind(store)} />
                )}
              </div>
            )}
          </div>
        </div>

        {/* Подтверждение → редирект */}
        {confirmed && (
          <div className="notice green" style={{ marginTop: 14 }}>
            <div className="notice-dot" />
            <div style={{ display: "flex", alignItems: "center", width: "100%", gap: 10 }}>
              <div style={{ flex: 1 }}>
                <b>{confirmed.addr}</b>
                <p style={{ margin: "2px 0 0", fontSize: 11.5 }}>
                  Număr cadastral {confirmed.cad} · confirmat → se deschide Ghidul tranzacției…
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Legendă semnale — горизонтально, без рамки */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 28,
            marginTop: 24,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--ink2)" }}>
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: "var(--green)", flexShrink: 0 }} />
            Nu există — fără obstacole
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--ink2)" }}>
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: "var(--amber)", flexShrink: 0 }} />
            Alte drepturi / Notări — există; verificați detaliile în extrasul RBI.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--ink2)" }}>
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: "var(--red)", flexShrink: 0 }} />
            Interdicții — blochează tranzacția
          </div>
        </div>

        {/* ── MODAL: introducere manuală (Text / OCR captură) ── */}
        {manualOpen && (
          <div
            className="modal-overlay"
            onClick={(e) => e.target === e.currentTarget && setManualOpen(false)}
          >
            <div className="modal-box" style={{ maxWidth: 560 }}>
              <div className="modal-hd">
                <h2>Verifică manual datele cadastrale</h2>
                <button className="btn" style={{ padding: "4px 10px" }} onClick={() => setManualOpen(false)}>
                  ✕
                </button>
              </div>
              <div className="modal-bd">
                <div className="lang-tabs" style={{ marginBottom: 12 }}>
                  <button
                    className={`lang-tab${manualTab === "text" ? " on" : ""}`}
                    onClick={() => {
                      setManualTab("text");
                      setOcrError(null);
                    }}
                  >
                    Text
                  </button>
                  <button
                    className={`lang-tab${manualTab === "image" ? " on" : ""}`}
                    onClick={() => {
                      setManualTab("image");
                      setOcrError(null);
                    }}
                  >
                    Captură de ecran
                  </button>
                </div>

                {ocrError && (
                  <div className="notice red" style={{ marginBottom: 10 }}>
                    <div className="notice-dot" />
                    <div>
                      <b>{ocrError}</b>
                    </div>
                  </div>
                )}

                {manualTab === "text" ? (
                  <>
                    {/* Numbered steps — instrucțiuni pas cu pas */}
                    <ol style={{ listStyle: "none", padding: 0, margin: "0 0 14px", display: "grid", gap: 8 }}>
                      <li style={{ fontSize: 13, color: "var(--ink2)", display: "flex", alignItems: "center", gap: 8 }}>
                        <b style={{ color: "var(--ink)" }}>Pasul 1</b>
                        <a
                          className="btn solid"
                          href="https://www.cadastru.md/ecadastru/"
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontSize: 12, padding: "5px 12px" }}
                        >
                          Accesați e-Cadastru ↗
                        </a>
                      </li>
                      <li style={{ fontSize: 13, color: "var(--ink2)" }}>
                        <b style={{ color: "var(--ink)" }}>Pasul 2</b> — Căutați obiectul manual
                      </li>
                      <li style={{ fontSize: 13, color: "var(--ink2)" }}>
                        <b style={{ color: "var(--ink)" }}>Pasul 3</b> — Copiați textul
                      </li>
                      <li style={{ fontSize: 13, color: "var(--ink2)" }}>
                        <b style={{ color: "var(--ink)" }}>Pasul 4</b> — Plasați text în chenar
                      </li>
                      <li style={{ fontSize: 13, color: "var(--ink2)" }}>
                        <b style={{ color: "var(--ink)" }}>Pasul 5</b> — Apăsați „Verifică manual”
                      </li>
                    </ol>
                    <textarea
                      className="doc-preview"
                      style={{ minHeight: 200 }}
                      placeholder={
                        "Numărul cadastral: ...\n" +
                        "Adresa: ...\n" +
                        "Destinație: ...\n" +
                        "Suprafața: ...\n" +
                        "Valoarea estimată a bunului imobil, lei: ...\n" +
                        "Tipul de proprietate: ...\n" +
                        "Alte drepturi reale: ...\n" +
                        "Notări: ...\n" +
                        "Interdicții: ..."
                      }
                      value={manualText}
                      onChange={(e) => setManualText(e.target.value)}
                    />
                    <button
                      className="btn solid"
                      style={{ marginTop: 12 }}
                      disabled={!manualText.trim()}
                      onClick={() => {
                        setOcrRawText(null); // вставка текста — без блока OCR
                        applyParsed(manualText);
                      }}
                    >
                      Verifică manual
                    </button>
                  </>
                ) : (
                  <>
                    <div
                      className="drop"
                      onClick={() => imgInputRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const f = e.dataTransfer.files?.[0];
                        if (f) runOcr(f);
                      }}
                    >
                      <div className="drop-big">Trageți imaginea aici</div>
                      <div className="drop-sub">PNG · JPG — captură din e-Cadastru</div>
                      <button className="drop-btn" type="button">
                        Selectați imaginea
                      </button>
                      <input
                        ref={imgInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) runOcr(f);
                        }}
                      />
                    </div>
                    {/* Зона вставки из буфера обмена (Ctrl/Cmd+V) */}
                    <div
                      style={{
                        marginTop: 10,
                        padding: "10px 12px",
                        border: "1px dashed var(--line)",
                        borderRadius: "var(--r)",
                        textAlign: "center",
                        fontSize: 12.5,
                        color: "var(--ink3)",
                        background: "var(--line2)",
                      }}
                    >
                      📋 Sau lipiți imaginea (Ctrl+V / Cmd+V)
                    </div>
                    {ocrBusy && (
                      <div style={{ marginTop: 12 }}>
                        <div style={{ fontSize: 12, color: "var(--ink3)", marginBottom: 6 }}>
                          Recunoaștere text… {ocrProgress}%
                        </div>
                        <div className="prog">
                          <div className="prog-fill" style={{ width: `${ocrProgress}%` }} />
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
