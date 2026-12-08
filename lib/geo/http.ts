// Запрос к гео-порталу: слот ограничителя → fetch с таймаутом → классификация ошибки.
// Сброс/отказ соединения блокирует хост на HOST_BACKOFF_MS. Ничего не бросает наружу.

import { request as httpsRequest } from "node:https";
import { rootCertificates } from "node:tls";

import { RAPIDSSL_TLS_RSA_CA_G1 } from "@/lib/geo/certs";
import { blockHost, reserveSlot, type GeoHost } from "@/lib/geo/limiter";
import { addExt, addPhase } from "@/lib/geo/timing";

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

// GET через node:https с системными корнями + недостающим промежуточным сертификатом gislocal.md
// (lib/geo/certs.ts). Проверка сертификата остаётся включённой.
const GISLOCAL_CA = [...rootCertificates, RAPIDSSL_TLS_RSA_CA_G1];

export const gislocalFetch: typeof fetch = (input, init) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const req = httpsRequest(url, { method: "GET", headers, ca: GISLOCAL_CA, signal: init?.signal ?? undefined }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode && res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502 })));
      res.on("error", reject);
    });
    req.on("error", (e: Error & { code?: string }) => {
      // Таймаут через AbortSignal: node:https бросает AbortError — приводим к TimeoutError.
      if (e.name === "AbortError" && init?.signal?.aborted) reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
      else reject(e);
    });
    req.end();
  });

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
  if (slot.waitMs > 0) {
    const w0 = performance.now();
    await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(slot.waitMs);
    addPhase("slotWait", performance.now() - w0);
  }
  const t0 = performance.now();
  try {
    const transport = deps.fetchImpl ?? (host === "gislocal.md" ? gislocalFetch : fetch);
    const res = await transport(url, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(deps.timeoutMs ?? GEO_TIMEOUT_MS),
      cache: "no-store",
    });
    const text = await res.text();
    addExt({ host, ms: performance.now() - t0, status: res.status, kb: text.length / 1024 });
    if (!res.ok) return { ok: false, kind: "http", status: res.status };
    return { ok: true, text, status: res.status };
  } catch (e) {
    addExt({ host, ms: performance.now() - t0, status: 0, kb: 0 });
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
