// Запрос к гео-порталу: слот ограничителя → fetch с таймаутом → классификация ошибки.
// Сброс/отказ соединения блокирует хост на HOST_BACKOFF_MS. Ничего не бросает наружу.

import { blockHost, reserveSlot, type GeoHost } from "@/lib/geo/limiter";

export const GEO_TIMEOUT_MS = 10_000;
const UA = "ImoGhid/1.0 (+https://imoghid.md)";

export type FetchFail = "blocked" | "busy" | "timeout" | "reset" | "refused" | "http" | "network";
export type FetchOk = { ok: true; text: string; status: number };
export type GeoFetchResult = FetchOk | { ok: false; kind: FetchFail; status?: number };

export function hostOf(url: string): GeoHost | null {
  const h = new URL(url).hostname;
  return h === "gislocal.md" || h === "geodata.gov.md" || h === "soluri.gov.md" ? h : null;
}

export function classifyError(e: unknown): FetchFail {
  const err = e as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (err?.name === "TimeoutError" || err?.name === "AbortError" || err?.cause?.name === "TimeoutError") return "timeout";
  const code = err?.cause?.code ?? err?.code ?? "";
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET" || code === "EPIPE") return "reset";
  if (code === "ECONNREFUSED") return "refused";
  return "network";
}

export type GeoFetchDeps = {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  reserve?: typeof reserveSlot;
  block?: typeof blockHost;
  timeoutMs?: number;
};

export async function geoFetch(url: string, deps: GeoFetchDeps = {}): Promise<GeoFetchResult> {
  const host = hostOf(url);
  if (!host) throw new Error("geoFetch: host not allowed");
  const slot = await (deps.reserve ?? reserveSlot)(host);
  if (!slot.ok) return { ok: false, kind: slot.reason };
  if (slot.waitMs > 0) await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(slot.waitMs);
  try {
    const res = await (deps.fetchImpl ?? fetch)(url, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(deps.timeoutMs ?? GEO_TIMEOUT_MS),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, kind: "http", status: res.status };
    return { ok: true, text, status: res.status };
  } catch (e) {
    const kind = classifyError(e);
    if (kind === "reset" || kind === "refused") await (deps.block ?? blockHost)(host).catch(() => {});
    return { ok: false, kind };
  }
}

export function parseJson(text: string): unknown | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
