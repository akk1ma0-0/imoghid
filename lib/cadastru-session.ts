// Состояние экрана «Verificare imobil» между разделами приложения (клиентский модуль).
//
// Зачем: страница /app/cadastru размонтируется при переходе в другой раздел, а раньше при этом
// отменялся fetch и терялись номер и результат (платная проверка пропадала). Теперь запрос идёт из
// этого хранилища, которое живёт выше страницы (CadastruSessionProvider в app/app/layout.tsx), не
// отменяется при уходе и держит результат, пока пользователь не нажмёт «Căutare nouă».
//
// Приватность:
//   • Полный ответ реестра (адрес, титуляры) — ТОЛЬКО в памяти (поле outcome). Ни в sessionStorage,
//     ни в localStorage, ни в cookie, ни в лог он не попадает.
//   • В sessionStorage пишутся лишь: введённый номер (query), checkedCad, открытые блоки гео и метка
//     времени. Ключ содержит userId, TTL 24 ч. После перезагрузки восстанавливается номер, а экран
//     без результата.
//   • Выход из аккаунта (clearCadastruSession) очищает память и все ключи этого модуля.
//   • Без userId (демо, нет сессии) в sessionStorage не пишется ничего.
import type { CadBuilding as Building, CadRecord, TraceStep } from "@/lib/cadastru-service";

export const CAD_SESSION_PREFIX = "imoghid:cadastru:v1:";
export const CAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export type LookupOutcome =
  | { kind: "network" }
  | { kind: "overage"; overage: { feeMdl: number; feature: string } }
  | { kind: "error"; title: string; text: string }
  | { kind: "record"; trace: TraceStep[] | null; cadastralNo: string; record: CadRecord; source: "live" | "mock" | "demo" }
  | { kind: "picker"; trace: TraceStep[] | null; building: Building; note: string };

export type CadSessionState = {
  query: string;
  phase: "idle" | "loading" | "done";
  outcome: LookupOutcome | null;
  openBlocks: string[];
  // Счётчик: увеличивается, когда из sessionStorage восстановлены номер/блоки (страница подхватывает).
  restored: number;
};

// То, что реально лежит в sessionStorage (и больше ничего).
export type PersistedMeta = { t: number; query: string; checkedCad: string | null; openBlocks: string[] };

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const IDLE: CadSessionState = { query: "", phase: "idle", outcome: null, openBlocks: [], restored: 0 };

const keyFor = (userId: string) => `${CAD_SESSION_PREFIX}${userId}`;

export function checkedCadOf(o: LookupOutcome | null): string | null {
  return o && o.kind === "record" && o.source !== "demo" ? o.cadastralNo : null;
}

export function loadMeta(storage: StorageLike, userId: string, now: number): PersistedMeta | null {
  try {
    const raw = storage.getItem(keyFor(userId));
    if (!raw) return null;
    const m = JSON.parse(raw) as Partial<PersistedMeta>;
    if (typeof m.t !== "number" || now - m.t > CAD_SESSION_TTL_MS || now < m.t - 60_000) {
      storage.removeItem(keyFor(userId));
      return null;
    }
    return {
      t: m.t,
      query: typeof m.query === "string" ? m.query : "",
      checkedCad: typeof m.checkedCad === "string" ? m.checkedCad : null,
      openBlocks: Array.isArray(m.openBlocks) ? m.openBlocks.filter((b): b is string => typeof b === "string") : [],
    };
  } catch {
    return null;
  }
}

// Удаляет все ключи модуля (кроме keepUserId, если задан).
export function clearStoredCadastru(storage: StorageLike, keepUserId?: string | null): void {
  try {
    const drop: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(CAD_SESSION_PREFIX) && (!keepUserId || k !== keyFor(keepUserId))) drop.push(k);
    }
    drop.forEach((k) => storage.removeItem(k));
  } catch {
    /* sessionStorage может быть недоступен */
  }
}

export type CadStoreDeps = {
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
  now?: () => number;
  postDelayMs?: number; // небольшая пауза после ответа (трасса «Recunosc datele…» успевает показаться)
};

export class CadastruSessionStore {
  private state: CadSessionState = IDLE;
  private listeners = new Set<() => void>();
  private userId: string | null = null;
  private seq = 0;
  private deps: Required<Omit<CadStoreDeps, "storage">> & { storage: StorageLike | null };

  constructor(deps: CadStoreDeps = {}) {
    this.deps = {
      fetchImpl: deps.fetchImpl ?? ((...a) => fetch(...a)),
      storage: deps.storage === undefined ? null : deps.storage,
      now: deps.now ?? Date.now,
      postDelayMs: deps.postDelayMs ?? 450,
    };
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  getSnapshot = () => this.state;
  getServerSnapshot = () => IDLE;

  private set(patch: Partial<CadSessionState>) {
    this.state = { ...this.state, ...patch };
    this.persist();
    this.listeners.forEach((l) => l());
  }

  private persist() {
    const st = this.deps.storage;
    if (!st || !this.userId) return;
    const s = this.state;
    if (!s.query && !s.outcome && s.openBlocks.length === 0) {
      try {
        st.removeItem(keyFor(this.userId));
      } catch {
        /* ignore */
      }
      return;
    }
    const meta: PersistedMeta = { t: this.deps.now(), query: s.query, checkedCad: checkedCadOf(s.outcome), openBlocks: s.openBlocks };
    try {
      st.setItem(keyFor(this.userId), JSON.stringify(meta));
    } catch {
      /* квота/приватный режим */
    }
  }

  // Привязка к пользователю (из useSession). null — демо/нет сессии: ничего не пишем и не восстанавливаем.
  bindUser(userId: string | null) {
    if (userId === this.userId) return;
    const st = this.deps.storage;
    if (st) clearStoredCadastru(st, userId); // чужие ключи удаляем всегда
    if (this.userId !== null || userId === null) {
      // смена/выход пользователя — память тоже очищается
      this.seq++;
      this.state = IDLE;
    }
    this.userId = userId;
    if (userId && st) {
      const m = loadMeta(st, userId, this.deps.now());
      if (m && (m.query || m.openBlocks.length)) {
        this.state = { ...IDLE, query: m.query, openBlocks: m.openBlocks, restored: this.state.restored + 1 };
      }
    }
    this.listeners.forEach((l) => l());
  }

  setQuery(q: string) {
    if (q === this.state.query) return;
    this.set({ query: q });
  }

  setBlockOpen(block: string, open: boolean) {
    const has = this.state.openBlocks.includes(block);
    if (open === has) return;
    this.set({ openBlocks: open ? [...this.state.openBlocks, block] : this.state.openBlocks.filter((b) => b !== block) });
  }

  // Платная проверка. Запрос НЕ отменяется (нет AbortController): сервер всё равно доведёт его до
  // конца и спишет проверку, поэтому результат дожидаемся и кладём в состояние, даже если страница
  // размонтирована. Устаревшие ответы (новая проверка / «Căutare nouă») отбрасываются по seq.
  async run(raw: string): Promise<void> {
    const my = ++this.seq;
    this.set({ query: raw, phase: "loading", outcome: null, openBlocks: [] });
    let data: Record<string, unknown> | null = null;
    let ok = false;
    let status = 0;
    try {
      const r = await this.deps.fetchImpl("/api/cadastru/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: raw }),
      });
      ok = r.ok;
      status = r.status;
      data = await r.json();
    } catch {
      data = null;
    }
    if (my !== this.seq) return;
    if (this.deps.postDelayMs > 0) await new Promise((res) => setTimeout(res, this.deps.postDelayMs));
    if (my !== this.seq) return;
    this.set({ phase: "done", outcome: interpretResponse(data, ok, status) });
  }

  // «Căutare nouă» / выход: память и sessionStorage. На сервер ничего не отправляется.
  clear() {
    this.seq++;
    this.state = IDLE;
    const st = this.deps.storage;
    if (st) clearStoredCadastru(st);
    this.listeners.forEach((l) => l());
  }
}

export function interpretResponse(data: Record<string, unknown> | null, ok: boolean, status: number): LookupOutcome {
  if (!data) return { kind: "network" };
  // 402 = лимит исчерпан, доступна доплата sobre-limit. Поиск НЕ выполнен.
  if (status === 402 && data.overage) return { kind: "overage", overage: data.overage as { feeMdl: number; feature: string } };
  if (!ok || data.status === "error") {
    return { kind: "error", title: String(data.title ?? "Verificarea nu a putut fi efectuată"), text: String(data.text ?? data.error ?? "") };
  }
  if (data.status === "record") {
    return {
      kind: "record",
      trace: (data.trace as TraceStep[]) ?? null,
      cadastralNo: String(data.cadastralNo),
      record: data.record as CadRecord,
      source: data.source === "mock" ? "mock" : data.source === "demo" ? "demo" : "live",
    };
  }
  if (data.status === "picker") {
    return { kind: "picker", trace: (data.trace as TraceStep[]) ?? null, building: data.building as Building, note: String(data.note) };
  }
  return { kind: "network" };
}

// Один экземпляр на вкладку браузера (создаётся только в браузере).
let singleton: CadastruSessionStore | null = null;
export function getCadastruStore(): CadastruSessionStore {
  if (!singleton) {
    let storage: StorageLike | null = null;
    try {
      storage = typeof window !== "undefined" ? window.sessionStorage : null;
    } catch {
      storage = null;
    }
    singleton = new CadastruSessionStore({ storage });
  }
  return singleton;
}

// Выход из аккаунта: память + все ключи модуля.
export function clearCadastruSession(store: CadastruSessionStore = getCadastruStore(), storage?: StorageLike | null): void {
  store.clear();
  let st = storage;
  if (st === undefined) {
    try {
      st = typeof window !== "undefined" ? window.sessionStorage : null;
    } catch {
      st = null;
    }
  }
  if (st) clearStoredCadastru(st);
}
