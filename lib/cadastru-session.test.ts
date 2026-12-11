// Состояние «Verificare imobil» между разделами: запрос не отменяется при уходе со страницы, результат
// ждёт в памяти, в sessionStorage — только номер/блоки/checkedCad, TTL 24 ч, очистка по «Căutare nouă» и
// при выходе, клик по логотипу ничего не сбрасывает. Сеть и БД не нужны (fetch и storage подменяются).
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CAD_SESSION_PREFIX,
  CAD_SESSION_TTL_MS,
  CadastruSessionStore,
  clearCadastruSession,
  loadMeta,
} from "@/lib/cadastru-session";

class MemStorage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  dump() { return JSON.stringify([...this.m.entries()]); }
}

const SECRET_ADDR = "str. Secretă 99, ap. 7, Chișinău";
const SECRET_HOLDER = "Ion Popescu";
const recordBody = {
  status: "record",
  cadastralNo: "0100110.0477.05.040",
  trace: [{ s: "ok", title: "Număr cadastral", val: "0100110.0477.05.040" }],
  source: "live",
  record: { addr: SECRET_ADDR, supr: "50 m²", dest: "locuit", val: "—", prop: "—", dr: "Nu există", not: "Nu există", int: "Nu există", titulari: SECRET_HOLDER },
};

function makeStore(opts: { storage?: MemStorage | null; now?: () => number; fetchImpl?: typeof fetch } = {}) {
  const calls: RequestInit[] = [];
  const fetchImpl = opts.fetchImpl ?? ((async (_u: unknown, init: RequestInit) => {
    calls.push(init);
    return new Response(JSON.stringify(recordBody), { status: 200 });
  }) as typeof fetch);
  const storage = opts.storage === undefined ? new MemStorage() : opts.storage;
  const store = new CadastruSessionStore({ fetchImpl, storage, now: opts.now, postDelayMs: 0 });
  return { store, storage, calls };
}

describe("запрос не отменяется при уходе со страницы", () => {
  it("fetch без AbortSignal; результат попадает в состояние без подписчиков (страница размонтирована)", async () => {
    const { store, calls } = makeStore();
    store.bindUser("u1");
    await store.run("0100110.477.05.040"); // никто не подписан: страница «ушла»
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal, undefined);
    const snap = store.getSnapshot();
    assert.equal(snap.phase, "done");
    assert.equal(snap.outcome?.kind, "record");
  });
  it("возврат на страницу: новый подписчик сразу видит результат; идущий запрос виден как loading", async () => {
    let release!: (r: Response) => void;
    const pending = new Promise<Response>((res) => (release = res));
    const { store } = makeStore({ fetchImpl: (async () => pending) as unknown as typeof fetch });
    store.bindUser("u1");
    const p = store.run("0100110.477.05.040");
    assert.equal(store.getSnapshot().phase, "loading"); // страница ушла и вернулась — видит «идёт проверка»
    release(new Response(JSON.stringify(recordBody), { status: 200 }));
    await p;
    const snap = store.getSnapshot();
    assert.equal(snap.outcome?.kind === "record" && snap.outcome.cadastralNo, "0100110.0477.05.040");
  });
  it("устаревший ответ после «Căutare nouă» отбрасывается", async () => {
    let release!: (r: Response) => void;
    const pending = new Promise<Response>((res) => (release = res));
    const { store } = makeStore({ fetchImpl: (async () => pending) as unknown as typeof fetch });
    store.bindUser("u1");
    const p = store.run("0100110.477.05.040");
    store.clear();
    release(new Response(JSON.stringify(recordBody), { status: 200 }));
    await p;
    assert.equal(store.getSnapshot().outcome, null);
    assert.equal(store.getSnapshot().phase, "idle");
  });
  it("ошибки: сеть, лимит 402, ошибка кадастра, picker", async () => {
    const mk = (resp: () => Response | Promise<Response>) => makeStore({ fetchImpl: (async () => resp()) as unknown as typeof fetch });
    let r = mk(() => { throw new Error("net"); });
    r.store.bindUser("u"); await r.store.run("x"); assert.equal(r.store.getSnapshot().outcome?.kind, "network");
    r = mk(() => new Response(JSON.stringify({ overage: { feeMdl: 10, feature: "CADASTRU_CHECK" } }), { status: 402 }));
    r.store.bindUser("u"); await r.store.run("x"); assert.equal(r.store.getSnapshot().outcome?.kind, "overage");
    r = mk(() => new Response(JSON.stringify({ status: "error", title: "T", text: "X" }), { status: 504 }));
    r.store.bindUser("u"); await r.store.run("x"); assert.deepEqual(r.store.getSnapshot().outcome, { kind: "error", title: "T", text: "X" });
    r = mk(() => new Response(JSON.stringify({ status: "picker", building: { bcad: "b", addr: "a", teren: "t", apts: [1] }, note: "n", trace: [] }), { status: 200 }));
    r.store.bindUser("u"); await r.store.run("x"); assert.equal(r.store.getSnapshot().outcome?.kind, "picker");
  });
});

describe("sessionStorage: только номер, блоки и checkedCad; данных реестра нет", () => {
  it("после проверки в storage нет адреса, титуляра и записи реестра", async () => {
    const { store, storage } = makeStore();
    store.bindUser("u1");
    store.setBlockOpen("evaluare", true);
    await store.run("0100110.477.05.040");
    store.setBlockOpen("evaluare", true);
    const dump = storage!.dump();
    assert.ok(!dump.includes(SECRET_ADDR) && !dump.includes(SECRET_HOLDER) && !dump.includes("Secretă") && !dump.includes("Popescu"));
    const meta = JSON.parse(storage!.getItem(`${CAD_SESSION_PREFIX}u1`)!);
    assert.deepEqual(Object.keys(meta).sort(), ["checkedCad", "openBlocks", "query", "t"]);
    assert.equal(meta.checkedCad, "0100110.0477.05.040");
    assert.deepEqual(meta.openBlocks, ["evaluare"]);
    assert.equal(meta.query, "0100110.477.05.040");
  });
  it("без userId (демо/нет сессии) в sessionStorage не пишется ничего", async () => {
    const { store, storage } = makeStore();
    store.bindUser(null);
    await store.run("0100110.477.05.040");
    assert.equal(storage!.length, 0);
  });
  it("перезагрузка: восстанавливается номер и открытые блоки, результата нет", async () => {
    const storage = new MemStorage();
    const a = makeStore({ storage });
    a.store.bindUser("u1");
    await a.store.run("0100110.477.05.040");
    a.store.setBlockOpen("zonare", true);
    const b = makeStore({ storage }); // «новая загрузка»: память пуста
    b.store.bindUser("u1");
    const s = b.store.getSnapshot();
    assert.equal(s.query, "0100110.477.05.040");
    assert.deepEqual(s.openBlocks, ["zonare"]);
    assert.equal(s.outcome, null);
    assert.equal(s.phase, "idle");
    assert.equal(s.restored, 1);
  });
  it("TTL 24 ч: свежее читается, просроченное удаляется", () => {
    const storage = new MemStorage();
    const t0 = 1_000_000_000_000;
    storage.setItem(`${CAD_SESSION_PREFIX}u1`, JSON.stringify({ t: t0, query: "q", checkedCad: null, openBlocks: [] }));
    assert.equal(loadMeta(storage, "u1", t0 + CAD_SESSION_TTL_MS - 1)?.query, "q");
    assert.equal(loadMeta(storage, "u1", t0 + CAD_SESSION_TTL_MS + 1), null);
    assert.equal(storage.length, 0);
  });
  it("чужой пользователь: ключи прежнего пользователя удаляются, его данные не читаются", async () => {
    const storage = new MemStorage();
    const a = makeStore({ storage });
    a.store.bindUser("u1");
    a.store.setQuery("0100110.477.05.040");
    const b = makeStore({ storage });
    b.store.bindUser("u2");
    assert.equal(b.store.getSnapshot().query, "");
    assert.equal(storage.getItem(`${CAD_SESSION_PREFIX}u1`), null);
  });
});

describe("очистка", () => {
  it("«Căutare nouă» (store.clear): память и sessionStorage пусты, на сервер ничего не отправляется", async () => {
    const { store, storage, calls } = makeStore();
    store.bindUser("u1");
    await store.run("0100110.477.05.040");
    const before = calls.length;
    store.clear();
    assert.equal(calls.length, before);
    assert.equal(store.getSnapshot().outcome, null);
    assert.equal(store.getSnapshot().query, "");
    assert.equal(storage!.length, 0);
  });
  it("выход из аккаунта (clearCadastruSession): память и все ключи модуля", async () => {
    const { store, storage } = makeStore();
    store.bindUser("u1");
    await store.run("0100110.477.05.040");
    storage!.setItem("other-key", "keep");
    clearCadastruSession(store, storage);
    assert.equal(store.getSnapshot().outcome, null);
    assert.equal(storage!.getItem(`${CAD_SESSION_PREFIX}u1`), null);
    assert.equal(storage!.getItem("other-key"), "keep");
  });
  it("смена пользователя/выход по сессии (bindUser(null)) очищает память", async () => {
    const { store } = makeStore();
    store.bindUser("u1");
    await store.run("0100110.477.05.040");
    store.bindUser(null);
    assert.equal(store.getSnapshot().outcome, null);
  });
});

describe("интеграция в интерфейс (по исходникам)", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("клик по логотипу и иконке «Verificare imobil» ничего не сбрасывает; модуль сброса удалён", () => {
    const top = read("app/app/_components/Topbar.tsx");
    assert.ok(!/cadastru-reset|requestCadastruReset|shouldResetOnLogoClick|preventDefault/.test(top));
    assert.equal(existsSync("lib/cadastru-reset.ts"), false);
    assert.equal(existsSync("lib/cadastru-reset.test.ts"), false);
    assert.ok(top.includes('href="/app/cadastru"'));
  });
  it("страница: нет abort при размонтировании; кнопка «Căutare nouă» чистит провайдер", () => {
    const page = read("app/app/cadastru/page.tsx");
    assert.ok(!/lookupAbort|\.abort\(\)|AbortController/.test(page));
    assert.ok(page.includes("Căutare nouă"));
    assert.ok(/store\.clear\(\)/.test(page));
    assert.ok(!/sessionStorage\.setItem\([^)]*cadastru/i.test(page));
  });
  it("провайдер подключён в layout; все выходы из аккаунта идут через appSignOut", () => {
    assert.ok(read("app/app/layout.tsx").includes("<CadastruSessionProvider>"));
    for (const f of ["app/app/waitlist/WaitlistPanel.tsx", "app/app/verify-email-pending/page.tsx", "app/app/profile/ProfilePanel.tsx", "app/app/pending/PendingTariffs.tsx"]) {
      const src = read(f);
      assert.ok(!/\bsignOut\(/.test(src.replace(/appSignOut\(/g, "")), f);
      assert.ok(src.includes("appSignOut"), f);
    }
    assert.ok(read("lib/app-sign-out.ts").includes("clearCadastruSession()"));
  });
  it("модуль состояния не пишет полный ответ в хранилище и не логирует", () => {
    const src = read("lib/cadastru-session.ts");
    assert.ok(!/localStorage|document\.cookie|console\./.test(src.replace(/\/\/.*$/gm, "")));
  });
});
