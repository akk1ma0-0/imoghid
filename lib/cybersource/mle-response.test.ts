// CyberSource response MLE (CS_MLE_RESPONSE=true): claim v-c-response-mle-kid в JWT и расшифровка
// ответа {"encryptedResponse": JWE}. Пара ключей RSA генерируется в тесте; сеть подменена.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { CompactEncrypt, decodeJwt } from "jose";

import { csConfig, CsConfigError, csMleResponseEnabled, csRequest, CsTransportError } from "@/lib/cybersource/client";
import { voidTransaction } from "@/lib/cybersource/payments";

const gen = () => crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const resp = gen(); // «ключ Response MLE»: публичным CyberSource шифрует, приватный — у нас
const other = gen(); // чужой ключ
const pem = (k: crypto.KeyObject) => k.export({ type: "pkcs8", format: "pem" }).toString();
const RESP_KEY_B64 = Buffer.from(pem(resp.privateKey)).toString("base64");
const JWT_KEY_B64 = Buffer.from(pem(gen().privateKey)).toString("base64");
const RESP_KID = "resp-mle-kid-0001";
const PAYLOAD = { id: "TX-ENC-1", status: "AUTHORIZED", secretMarker: "PLAINTEXT-MARKER-9" };
const ENV_KEYS = ["CS_ENV", "CS_MERCHANT_ID", "CS_KEY_ID", "CS_SHARED_SECRET", "CS_AUTH_MODE", "CS_JWT_KEY_PEM_B64", "CS_JWT_KID", "CS_MLE_REQUEST", "CS_MLE_REQUEST_CERT_PEM_B64", "CS_MLE_RESPONSE", "CS_MLE_RESPONSE_KID", "CS_MLE_RESPONSE_KEY_PEM_B64"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.CS_ENV = "test";
  process.env.CS_MERCHANT_ID = "test_merchant";
});
afterEach(() => {
  mock.restoreAll();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const enable = () => {
  process.env.CS_AUTH_MODE = "jwt";
  process.env.CS_JWT_KEY_PEM_B64 = JWT_KEY_B64;
  process.env.CS_JWT_KID = "kid";
  process.env.CS_MLE_RESPONSE = "true";
  process.env.CS_MLE_RESPONSE_KID = RESP_KID;
  process.env.CS_MLE_RESPONSE_KEY_PEM_B64 = RESP_KEY_B64;
};

const jwe = (data: unknown, pub: crypto.KeyObject, alg: "RSA-OAEP" | "RSA-OAEP-256" = "RSA-OAEP-256") =>
  new CompactEncrypt(Buffer.from(typeof data === "string" ? data : JSON.stringify(data))).setProtectedHeader({ alg, enc: "A256GCM", kid: RESP_KID }).encrypt(pub);
const wrapped = async (data: unknown, pub = resp.publicKey, alg: "RSA-OAEP" | "RSA-OAEP-256" = "RSA-OAEP-256") => JSON.stringify({ encryptedResponse: await jwe(data, pub, alg) });

function mockTransport(status: number, text: string) {
  const seen: { headers: Record<string, string>; path: string }[] = [];
  mock.method(https, "request", ((o: { headers: Record<string, string>; path: string }, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) =>
    Object.assign(new EventEmitter(), {
      write: () => {},
      destroy: () => {},
      end: () => {
        seen.push({ headers: o.headers, path: o.path });
        const res = Object.assign(new EventEmitter(), { statusCode: status, headers: {} as Record<string, string> });
        cb(res);
        res.emit("data", Buffer.from(text));
        res.emit("end");
      },
    })) as unknown as typeof https.request);
  return seen;
}
const claimsOf = (h: Record<string, string>) => decodeJwt(h.authorization.replace(/^Bearer /, ""));

describe("claim v-c-response-mle-kid", () => {
  it("для POST /pts/v2/payments и void/refund/capture/reversal — в JWT; HTTP-заголовка с таким именем нет", async () => {
    enable();
    mock.method(console, "info", () => {});
    const seen = mockTransport(201, JSON.stringify({ id: "X" }));
    for (const p of ["/pts/v2/payments", "/pts/v2/payments/ABC/voids", "/pts/v2/payments/ABC/refunds", "/pts/v2/payments/ABC/captures", "/pts/v2/payments/ABC/reversals"]) {
      await csRequest({ op: "t", method: "POST", path: p, body: { a: 1 } });
    }
    assert.equal(seen.length, 5);
    for (const s of seen) {
      assert.equal(claimsOf(s.headers)["v-c-response-mle-kid"], RESP_KID);
      assert.equal(s.headers["v-c-response-mle-kid"], undefined);
    }
  });
  it("не добавляется к поиску, GET, TMS и capture context; и когда флаг выключен", async () => {
    enable();
    mock.method(console, "info", () => {});
    const seen = mockTransport(200, "{}");
    await csRequest({ op: "t", method: "POST", path: "/tss/v2/searches", body: { q: 1 } });
    await csRequest({ op: "t", method: "GET", path: "/tss/v2/transactions/ABC" });
    await csRequest({ op: "t", method: "DELETE", path: "/tms/v2/customers/ABC" });
    await csRequest({ op: "t", method: "POST", path: "/uc/v1/sessions", body: { a: 1 } });
    process.env.CS_MLE_RESPONSE = "false";
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
    assert.equal(seen.length, 5);
    for (const s of seen) assert.equal("v-c-response-mle-kid" in claimsOf(s.headers), false, s.path);
  });
});

describe("расшифровка ответа", () => {
  it("{encryptedResponse} (RSA-OAEP-256) → обычный JSON: json, requestId, text", async () => {
    enable();
    mock.method(console, "info", () => {});
    mockTransport(201, await wrapped(PAYLOAD));
    const r = await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
    assert.deepEqual(r.json, PAYLOAD);
    assert.equal(r.requestId, "TX-ENC-1");
    assert.equal(r.httpStatus, 201);
    assert.deepEqual(JSON.parse(r.text), PAYLOAD);
  });
  it("RSA-OAEP (SHA-1) тоже расшифровывается — алгоритм берётся из заголовка JWE", async () => {
    enable();
    mock.method(console, "info", () => {});
    mockTransport(201, await wrapped(PAYLOAD, resp.publicKey, "RSA-OAEP"));
    assert.deepEqual((await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } })).json, PAYLOAD);
  });
  it("зашифрованная ошибка 4xx расшифровывается, код HTTP сохраняется", async () => {
    enable();
    mock.method(console, "warn", () => {});
    mockTransport(400, await wrapped({ status: "INVALID_REQUEST", reason: "INVALID_DATA" }));
    const r = await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
    assert.equal(r.httpStatus, 400);
    assert.equal(r.json?.reason, "INVALID_DATA");
  });
  it("открытые ответы (401 JSON, 502 HTML, пустое тело, JSON с другими ключами) — как раньше, без ошибок", async () => {
    enable();
    mock.method(console, "warn", () => {});
    mock.method(console, "info", () => {});
    for (const [status, text, check] of [
      [401, JSON.stringify({ response: { rmsg: "Authentication Failed" } }), (r: { json: Record<string, unknown> | null }) => assert.ok(r.json?.response)],
      [502, "<html>Bad gateway</html>", (r: { json: Record<string, unknown> | null }) => assert.equal(r.json, null)],
      [204, "", (r: { json: Record<string, unknown> | null }) => assert.equal(r.json, null)],
      [201, JSON.stringify({ id: "P1", encryptedResponse: "not-a-jwe" }), (r: { requestId: string | null }) => assert.equal(r.requestId, "P1")],
    ] as const) {
      mock.restoreAll();
      mock.method(console, "warn", () => {});
      mock.method(console, "info", () => {});
      mockTransport(status, text);
      const r = await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
      assert.equal(r.httpStatus, status);
      check(r as never);
    }
  });
  it("флаг выключен — тело не трогаем (даже если оно похоже на зашифрованное)", async () => {
    enable();
    process.env.CS_MLE_RESPONSE = "false";
    mock.method(console, "info", () => {});
    const text = await wrapped(PAYLOAD);
    mockTransport(201, text);
    const r = await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
    assert.equal(r.text, text);
    assert.equal(r.requestId, null);
  });
  it("запросы вне списка MLE (поиск) не расшифровываются", async () => {
    enable();
    mock.method(console, "info", () => {});
    const text = await wrapped(PAYLOAD);
    mockTransport(200, text);
    const r = await csRequest({ op: "t", method: "POST", path: "/tss/v2/searches", body: { q: 1 } });
    assert.equal(r.text, text);
  });
});

describe("ошибки расшифровки", () => {
  it("чужой ключ / мусор вместо JWE → CsTransportError(decrypt); в сообщении и логе нет содержимого, ключа и JWE", async () => {
    enable();
    const lines: string[] = [];
    for (const m of ["info", "warn", "error"] as const) mock.method(console, m, (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const foreign = await wrapped(PAYLOAD, other.publicKey);
    for (const text of [foreign, JSON.stringify({ encryptedResponse: "garbage.jwe.value" })]) {
      mockTransport(201, text);
      await assert.rejects(csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } }), (e: Error) => {
        assert.ok(e instanceof CsTransportError && e.kind === "decrypt");
        assert.ok(!e.message.includes("PLAINTEXT-MARKER") && !e.message.includes(text.slice(20, 60)));
        return true;
      });
      mock.restoreAll();
      for (const m of ["info", "warn", "error"] as const) mock.method(console, m, (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    }
    assert.ok(lines.some((l) => l.includes("decrypt")));
    for (const l of lines) for (const secret of ["PLAINTEXT-MARKER", RESP_KEY_B64, "garbage.jwe", "BEGIN PRIVATE KEY"]) assert.ok(!l.includes(secret), l.slice(0, 80));
  });
  it("для платежной операции расшифровка не удалась → исход «неизвестен» (UNKNOWN → сверка поиском), а не падение", async () => {
    enable();
    mock.method(console, "warn", () => {});
    mockTransport(201, await wrapped(PAYLOAD, other.publicKey));
    const out = await voidTransaction("ABC123", "REF-1");
    assert.equal(out.kind, "unknown");
    assert.equal("status" in out && out.status, "decrypt");
  });
});

describe("конфигурация", () => {
  it("CS_MLE_RESPONSE=true без CS_AUTH_MODE=jwt — ошибка", () => {
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    process.env.CS_MLE_RESPONSE = "true";
    process.env.CS_MLE_RESPONSE_KID = RESP_KID;
    process.env.CS_MLE_RESPONSE_KEY_PEM_B64 = RESP_KEY_B64;
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_AUTH_MODE=jwt/.test(e.message));
  });
  it("работает с jwt и без request MLE (по SDK связка не нужна); значения по умолчанию — выключено", () => {
    assert.equal(csMleResponseEnabled(), false);
    enable();
    const c = csConfig();
    assert.equal(c.mleResponse, true);
    assert.equal(c.mleRequest, false);
    assert.equal(c.mleResponseKid, RESP_KID);
  });
  it("нет KID или ключа — ошибка с именами переменных; невалидный ключ — запрос не уходит", async () => {
    enable();
    delete process.env.CS_MLE_RESPONSE_KID;
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_MLE_RESPONSE_KID/.test(e.message) && !/KEY_PEM/.test(e.message));
    enable();
    delete process.env.CS_MLE_RESPONSE_KEY_PEM_B64;
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_MLE_RESPONSE_KEY_PEM_B64/.test(e.message));
    const seen = mockTransport(201, "{}");
    const ecPem = pem(crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey);
    for (const bad of ["garbage", Buffer.from("hello").toString("base64"), Buffer.from(ecPem).toString("base64"), Buffer.from(pem(resp.privateKey).replace(/\n.*\n/, "\nAAAA\n")).toString("base64")]) {
      enable();
      process.env.CS_MLE_RESPONSE_KEY_PEM_B64 = bad;
      await assert.rejects(csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } }), (e: Error) => {
        assert.ok(e instanceof CsConfigError, e.message);
        assert.ok(!e.message.includes("BEGIN") && !e.message.includes(bad), e.message);
        return true;
      });
    }
    assert.equal(seen.length, 0);
  });
  it("неизвестное значение CS_MLE_RESPONSE — ошибка", () => {
    process.env.CS_MLE_RESPONSE = "1";
    assert.throws(() => csMleResponseEnabled(), CsConfigError);
  });
});
