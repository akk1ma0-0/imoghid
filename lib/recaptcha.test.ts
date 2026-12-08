// reCAPTCHA v2: проверка токена на сервере. Сеть не нужна: fetch к Google мокается (как в min-amount.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";

import { RECAPTCHA_FAILED_MSG, RECAPTCHA_UNAVAILABLE_MSG, recaptchaMode, requestHost, verifyRecaptcha, verifyRecaptchaRequest } from "@/lib/recaptcha";

const SECRET = "test-secret-DO-NOT-LOG-123";
const TOKEN = "test-token-DO-NOT-LOG-456";
const read = (p: string) => readFileSync(p, "utf8");

const saved = { s: process.env.RECAPTCHA_SECRET_KEY, p: process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY, fetch: globalThis.fetch, warn: console.warn };
let calls: { url: string; body: string }[] = [];
let logs: string[] = [];

function mockFetch(impl: (init: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: String(init.body) });
    return impl(init);
  }) as typeof fetch;
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
function enable() {
  process.env.RECAPTCHA_SECRET_KEY = SECRET;
  process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY = "site-key";
}

beforeEach(() => {
  calls = [];
  logs = [];
  console.warn = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  delete process.env.RECAPTCHA_SECRET_KEY;
  delete process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;
  mockFetch(() => {
    throw new Error("network must not be used");
  });
});
afterEach(() => {
  globalThis.fetch = saved.fetch;
  console.warn = saved.warn;
  for (const [k, v] of [["RECAPTCHA_SECRET_KEY", saved.s], ["NEXT_PUBLIC_RECAPTCHA_SITE_KEY", saved.p]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("verifyRecaptcha: переменные окружения", () => {
  it("нет обеих — пропуск, Google не вызывается", async () => {
    assert.equal(recaptchaMode(), "off");
    assert.deepEqual(await verifyRecaptcha(undefined, "1.2.3.4", "imoghid.md"), { ok: true, skipped: true });
    assert.equal(calls.length, 0);
  });
  it("ровно одна из двух — ошибка конфигурации и отказ, без обращения к Google", async () => {
    process.env.RECAPTCHA_SECRET_KEY = SECRET;
    assert.equal(recaptchaMode(), "misconfigured");
    const a = await verifyRecaptcha(TOKEN, null, "imoghid.md");
    assert.deepEqual(a, { ok: false, reason: "misconfigured", message: RECAPTCHA_UNAVAILABLE_MSG });
    delete process.env.RECAPTCHA_SECRET_KEY;
    process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY = "site-key";
    const b = await verifyRecaptcha(TOKEN, null, "imoghid.md");
    assert.equal(b.ok, false);
    assert.equal(calls.length, 0);
    assert.ok(logs.some((l) => l.includes("misconfigured")));
  });
});

describe("verifyRecaptcha: ответы Google", () => {
  beforeEach(enable);
  it("успех: POST на siteverify с secret, response, remoteip", async () => {
    mockFetch(() => json({ success: true, hostname: "imoghid.md" }));
    assert.deepEqual(await verifyRecaptcha(TOKEN, "1.2.3.4", "imoghid.md"), { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://www.google.com/recaptcha/api/siteverify");
    const p = new URLSearchParams(calls[0].body);
    assert.equal(p.get("secret"), SECRET);
    assert.equal(p.get("response"), TOKEN);
    assert.equal(p.get("remoteip"), "1.2.3.4");
  });
  it("success:false → invalid", async () => {
    mockFetch(() => json({ success: false, "error-codes": ["invalid-input-response"] }));
    assert.deepEqual(await verifyRecaptcha(TOKEN, null, "imoghid.md"), { ok: false, reason: "invalid", message: RECAPTCHA_FAILED_MSG });
  });
  it("пустой токен (нет, пустая строка, не строка) → invalid без обращения к Google", async () => {
    for (const t of [undefined, "", "  ", 123, null]) {
      assert.deepEqual(await verifyRecaptcha(t, null, "imoghid.md"), { ok: false, reason: "invalid", message: RECAPTCHA_FAILED_MSG });
    }
    assert.equal(calls.length, 0);
  });
  it("timeout-or-duplicate (повтор токена) → invalid", async () => {
    mockFetch(() => json({ success: false, "error-codes": ["timeout-or-duplicate"] }));
    const r = await verifyRecaptcha(TOKEN, null, "imoghid.md");
    assert.equal(r.ok === false && r.reason, "invalid");
  });
  it("hostname не совпадает с хостом запроса, либо его нет → invalid; Preview-хост принимается", async () => {
    mockFetch(() => json({ success: true, hostname: "evil.example" }));
    assert.equal((await verifyRecaptcha(TOKEN, null, "imoghid.md")).ok, false);
    mockFetch(() => json({ success: true }));
    assert.equal((await verifyRecaptcha(TOKEN, null, "imoghid.md")).ok, false);
    mockFetch(() => json({ success: true, hostname: "my-app-git-recaptcha-team.vercel.app" }));
    assert.equal((await verifyRecaptcha(TOKEN, null, "my-app-git-recaptcha-team.vercel.app")).ok, true);
    assert.equal((await verifyRecaptcha(TOKEN, null, null)).ok, false);
  });
  it("ошибка секрета у Google — наша настройка → unavailable, не «неверный токен»", async () => {
    mockFetch(() => json({ success: false, "error-codes": ["invalid-input-secret"] }));
    const r = await verifyRecaptcha(TOKEN, null, "imoghid.md");
    assert.deepEqual(r, { ok: false, reason: "unavailable", message: RECAPTCHA_UNAVAILABLE_MSG });
  });
});

describe("verifyRecaptcha: fail-closed", () => {
  beforeEach(enable);
  it("сетевая ошибка → unavailable", async () => {
    mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    assert.deepEqual(await verifyRecaptcha(TOKEN, null, "imoghid.md"), { ok: false, reason: "unavailable", message: RECAPTCHA_UNAVAILABLE_MSG });
  });
  it("HTTP 5xx и нечитаемый JSON → unavailable", async () => {
    mockFetch(() => new Response("oops", { status: 503 }));
    assert.equal((await verifyRecaptcha(TOKEN, null, "imoghid.md")).ok, false);
    mockFetch(() => new Response("not json", { status: 200 }));
    const r = await verifyRecaptcha(TOKEN, null, "imoghid.md");
    assert.equal(r.ok === false && r.reason, "unavailable");
  });
  it("таймаут: запрос обрывается по AbortController", async () => {
    mockFetch(
      (init) =>
        new Promise((_, reject) => {
          init.signal!.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        }),
    );
    const t0 = Date.now();
    const r = await verifyRecaptcha(TOKEN, null, "imoghid.md", { timeoutMs: 30 });
    assert.deepEqual(r, { ok: false, reason: "unavailable", message: RECAPTCHA_UNAVAILABLE_MSG });
    assert.ok(Date.now() - t0 < 2000);
    assert.ok(logs.some((l) => l.includes("timeout")));
  });
});

describe("логи", () => {
  it("токен и секрет не попадают в лог ни при одном исходе", async () => {
    enable();
    for (const impl of [
      () => json({ success: false, "error-codes": ["invalid-input-response"] }),
      () => json({ success: true, hostname: "evil.example" }),
      () => new Response("x", { status: 500 }),
      () => {
        throw new TypeError(`fetch failed ${SECRET} ${TOKEN}`);
      },
    ]) {
      mockFetch(impl as () => Response);
      await verifyRecaptcha(TOKEN, "1.2.3.4", "imoghid.md");
    }
    assert.ok(logs.length >= 4);
    for (const l of logs) assert.ok(!l.includes(SECRET) && !l.includes(TOKEN), l);
  });
});

describe("requestHost и verifyRecaptchaRequest", () => {
  it("x-forwarded-host важнее Host; порт и регистр отбрасываются", () => {
    assert.equal(requestHost(new Request("http://x/", { headers: { host: "Imoghid.md:3000" } })), "imoghid.md");
    assert.equal(requestHost(new Request("http://x/", { headers: { host: "a.b", "x-forwarded-host": "imoghid.md, other" } })), "imoghid.md");
    assert.equal(requestHost(new Request("http://x/")), null);
  });
  it("ответы роутов: отключена → null; нет токена → 400; Google недоступен → 503", async () => {
    const req = (h: Record<string, string> = {}) => new Request("http://x/", { method: "POST", headers: { host: "imoghid.md", ...h } });
    assert.equal(await verifyRecaptchaRequest(req(), {}), null);
    enable();
    const noToken = await verifyRecaptchaRequest(req(), {});
    assert.equal(noToken?.status, 400);
    assert.equal(((await noToken!.json()) as { error: string }).error, RECAPTCHA_FAILED_MSG);
    mockFetch(() => {
      throw new TypeError("down");
    });
    const down = await verifyRecaptchaRequest(req(), { recaptchaToken: TOKEN });
    assert.equal(down?.status, 503);
    assert.equal(((await down!.json()) as { error: string }).error, RECAPTCHA_UNAVAILABLE_MSG);
    mockFetch(() => json({ success: true, hostname: "imoghid.md" }));
    assert.equal(await verifyRecaptchaRequest(req({ "x-forwarded-for": "9.9.9.9" }), { recaptchaToken: TOKEN }), null);
    assert.ok(new URLSearchParams(calls.at(-1)!.body).get("remoteip") === "9.9.9.9");
  });
});

describe("роуты проверяют капчу до создания платежа", () => {
  it("три capture-context роута: verifyRecaptcha после requireSession, раньше payment.create и createCaptureContext", () => {
    for (const r of ["app/api/payments/cs/capture-context", "app/api/subscription/card/capture-context", "app/api/agency/subscription/card/capture-context"]) {
      const s = read(`${r}/route.ts`);
      const fn = s.indexOf("export async function POST");
      const sess = s.indexOf("requireSession()", fn);
      const check = s.indexOf("verifyRecaptchaRequest(request", fn);
      assert.ok(sess > 0 && check > sess, `${r}: капча раньше сессии`);
      assert.ok(check < s.indexOf("prisma.payment.create", fn), `${r}: капча позже payment.create`);
      assert.ok(check < s.indexOf("createCaptureContext(", fn), `${r}: капча позже createCaptureContext`);
    }
  });
  it("остальные платёжные роуты капчу не проверяют", () => {
    for (const r of ["start", "cs/complete", "vb-initiate", "vb-agency-initiate", "vb-single-access-initiate", "vb-overage-initiate", "vb-callback"]) {
      assert.doesNotMatch(read(`app/api/payments/${r}/route.ts`), /recaptcha/i, r);
    }
  });
  it("клиенты шлют recaptchaToken и блокируют кнопку без токена", () => {
    for (const c of ["app/app/checkout/CheckoutClient.tsx", "app/app/subscription/card/CardChangeClient.tsx"]) {
      const s = read(c);
      assert.match(s, /recaptchaToken: captchaToken/, c);
      assert.match(s, /recaptchaEnabled && !captchaToken/, c);
      assert.match(s, /captcha\.current\?\.reset\(\)/, c);
    }
  });
});
