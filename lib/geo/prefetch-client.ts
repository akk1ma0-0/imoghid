// Клиент предзагрузки гео-блоков (чистый TS — тестируется без React).
// start(): один потоковый запрос /api/geo/prefetch (NDJSON) для блоков, которых ещё нет; строки
//   приходят по готовности, каждая обновляет свой блок — ошибка одного не трогает другие.
// ensure(block): вызывается при открытии вкладки. Блок уже грузится (потоком или одиночным
//   запросом) → ничего не делаем, интерфейс показывает индикатор и подхватит результат (без повтора).
//   Готов → ничего. Поток оборвался / блок «недоступен» и прошло ≥ RETRY_AFTER_MS → ОДИН одиночный
//   запрос /api/geo/<block> (запасной путь).
// abort(): смена номера, уход со страницы, сброс — запросы отменяются, состояния больше не меняются.
// «Apartamente» здесь нет: список квартир грузится по кнопке.

import type { GeoBlockId } from "@/lib/geo/blocks-meta";

export type BlockRes = {
  block: GeoBlockId;
  status: "ok" | "no_data" | "unavailable";
  notFound?: boolean;
  demo?: boolean;
  data?: unknown;
  sourceDate: string | null;
  consultedAt: string;
};

export type BlockState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "done"; res: BlockRes; at: number }
  | { kind: "error"; text: string; at: number };

export const IDLE: BlockState = { kind: "idle" };
const LOADING: BlockState = { kind: "loading" };
export const RETRY_AFTER_MS = 10_000;

// Разбор NDJSON по кускам: целые строки + незавершённый хвост (кусок может оборвать строку).
export function splitNdjson(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts.map((s) => s.trim()).filter(Boolean), rest };
}

export type PrefetchStoreOpts = { fetchImpl?: typeof fetch; now?: () => number; unavailableText: string };

export class GeoPrefetchStore {
  private states = new Map<GeoBlockId, BlockState>();
  private listeners = new Set<() => void>();
  private wanted = new Set<GeoBlockId>();
  private ac = new AbortController();
  private streaming = false;

  constructor(
    private readonly cad: string,
    private readonly blocks: readonly GeoBlockId[],
    private readonly opts: PrefetchStoreOpts,
  ) {}

  // Глобальный fetch нельзя вызывать как метод чужого объекта: в браузере «this.fetchImpl(...)» с
  // голым fetch бросает «Illegal invocation». Поэтому — обёртка, вызывающая fetch от globalThis.
  private get fetchImpl(): typeof fetch {
    return this.opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  // Сбой (не отмена) — в консоль только имя ошибки: без номера и данных, но и не молча.
  private warn(e: unknown) {
    if (!this.aborted) console.warn("[geo-prefetch]", e instanceof Error ? e.name : "error");
  }
  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  get = (block: GeoBlockId): BlockState => this.states.get(block) ?? IDLE;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  get aborted(): boolean {
    return this.ac.signal.aborted;
  }

  private set(block: GeoBlockId, s: BlockState) {
    if (this.aborted) return;
    this.states.set(block, s);
    for (const fn of [...this.listeners]) fn();
  }

  // Нужен ли запрос: «idle» — да; грузится или готов (ok/no_data) — нет; «недоступен»/ошибка — только
  // если с прошлой попытки прошло ≥ RETRY_AFTER_MS.
  private needsFetch(block: GeoBlockId): boolean {
    const s = this.get(block);
    if (s.kind === "idle") return true;
    if (s.kind === "loading") return false;
    if (s.kind === "done" && s.res.status !== "unavailable") return false;
    return this.now() - s.at >= RETRY_AFTER_MS;
  }

  // Фоновая предзагрузка блоков, которых ещё нет. Повторный вызов во время потока — ничего.
  start(): void {
    if (this.streaming || this.aborted) return;
    const todo = this.blocks.filter((b) => this.needsFetch(b));
    if (!todo.length) return;
    this.streaming = true;
    for (const b of todo) this.set(b, LOADING);
    void this.readStream(todo).finally(() => {
      this.streaming = false;
      this.afterStream(todo);
    });
  }

  private async readStream(todo: GeoBlockId[]): Promise<void> {
    try {
      const r = await this.fetchImpl(`/api/geo/prefetch?cad=${encodeURIComponent(this.cad)}`, { cache: "no-store", signal: this.ac.signal });
      if (!r.ok || !r.body) return;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const { lines, rest } = splitNdjson(buf);
        buf = rest;
        for (const l of lines) this.acceptLine(l, todo);
      }
      buf += dec.decode();
      for (const l of splitNdjson(`${buf}\n`).lines) this.acceptLine(l, todo);
    } catch (e) {
      // отмена — тихо; сбой — в консоль. Блоки без результата уйдут на запасной путь в afterStream.
      this.warn(e);
    }
  }

  private acceptLine(line: string, todo: GeoBlockId[]) {
    let j: unknown;
    try {
      j = JSON.parse(line);
    } catch {
      return;
    }
    const res = j as Partial<BlockRes> | null;
    if (!res || typeof res.block !== "string" || !todo.includes(res.block as GeoBlockId)) return; // «done» и чужие блоки
    if (res.status !== "ok" && res.status !== "no_data" && res.status !== "unavailable") return;
    this.set(res.block as GeoBlockId, { kind: "done", res: res as BlockRes, at: this.now() });
  }

  // Поток закончился: блок без строки — открытый пользователем грузим одиночным запросом, остальные
  // возвращаем в «idle» (загрузятся при открытии).
  private afterStream(todo: GeoBlockId[]) {
    if (this.aborted) return;
    for (const b of todo) {
      if (this.get(b).kind !== "loading") continue;
      if (this.wanted.has(b)) void this.single(b);
      else this.set(b, IDLE);
    }
  }

  // Открытие вкладки.
  ensure(block: GeoBlockId): void {
    if (this.aborted) return;
    this.wanted.add(block);
    if (this.needsFetch(block)) void this.single(block);
  }

  private async single(block: GeoBlockId): Promise<void> {
    this.set(block, LOADING);
    try {
      const r = await this.fetchImpl(`/api/geo/${block}?cad=${encodeURIComponent(this.cad)}`, { cache: "no-store", signal: this.ac.signal });
      const j = (await r.json().catch(() => null)) as (BlockRes & { error?: string }) | null;
      if (!r.ok || !j) {
        this.set(block, { kind: "error", text: j?.error ?? this.opts.unavailableText, at: this.now() });
        return;
      }
      this.set(block, { kind: "done", res: j, at: this.now() });
    } catch (e) {
      this.warn(e);
      this.set(block, { kind: "error", text: this.opts.unavailableText, at: this.now() });
    }
  }

  abort(): void {
    this.ac.abort();
  }
}
