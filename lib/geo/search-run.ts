// Логика GET /api/geo/search без сессии/HTTP (чтобы тестировать): нормализация → лимиты → поиск с кэшем.
// В лог попадают только статус, источник (кэш/сеть), число результатов и время — без текста запроса,
// без id пользователя и без нормализованных слов.

import { normalizeAddressQuery, searchAddress } from "@/lib/geo/address";
import type { GeoFetchDeps } from "@/lib/geo/http";
import { checkQuota } from "@/lib/geo/quota";
import { SEARCH_TEXTS, normalizeFailText, type SearchResponse } from "@/lib/geo/search-meta";

export type SearchRun = { http: 200; body: SearchResponse } | { http: 400 | 429; body: { error: string } };

export async function runSearch(userId: string, rawQuery: string, opts: { now?: Date; deps?: GeoFetchDeps } = {}): Promise<SearchRun> {
  const now = opts.now ?? new Date();
  const n = normalizeAddressQuery(rawQuery);
  if (!n.ok) return { http: 400, body: { error: normalizeFailText(n.reason) } };

  const started = Date.now();
  const unavailable = (): SearchRun => ({ http: 200, body: { status: "unavailable", sourceDate: null, consultedAt: now.toISOString() } });

  let quota;
  try {
    quota = await checkQuota("search", userId, now);
  } catch {
    console.info(JSON.stringify({ evt: "geo_search", status: "unavailable", cache: null, n: 0, ms: Date.now() - started, reason: "quota_db" }));
    return unavailable();
  }
  if (!quota.ok) return { http: 429, body: { error: quota.scope === "minute" ? SEARCH_TEXTS.rateMinute : SEARCH_TEXTS.rateDay } };

  const o = await searchAddress(n.key, n.q, opts.deps);
  const items = o.status === "ok" ? o.data?.items ?? [] : [];
  console.info(JSON.stringify({ evt: "geo_search", status: o.status, cache: o.cache, n: items.length, ms: Date.now() - started, reason: o.reason }));
  if (o.status === "unavailable") return unavailable();
  return {
    http: 200,
    body: {
      status: o.status,
      items,
      total: o.status === "ok" ? o.data?.total ?? null : 0,
      sourceDate: o.sourceDate ?? null,
      consultedAt: o.fetchedAt.toISOString(),
    },
  };
}
