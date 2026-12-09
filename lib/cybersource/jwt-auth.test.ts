// CyberSource JWT-аутентификация (CS_AUTH_MODE=jwt): сборка токена, режим по умолчанию, ошибки
// конфигурации, отсутствие секретов в логах. Ключ RSA генерируется прямо в тесте (реальные ключи
// не используются и не читаются); сеть подменена.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { decodeJwt, decodeProtectedHeader, importPKCS8, importSPKI, jwtVerify } from "jose";

import { buildJwtAuthHeaders, buildJwtToken, csAuthMode, csConfig, CsConfigError, csRequest, JWT_TTL_SECONDS } from "@/lib/cybersource/client";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PEM_B64 = Buffer.from(PEM, "utf8").toString("base64");
const PUB_PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const KID = "test-kid-0001";
const BODY = '{"clientReferenceInformation":{"code":"TEST-1"}}';
const ENV_KEYS = ["CS_ENV", "CS_MERCHANT_ID", "CS_KEY_ID", "CS_SHARED_SECRET", "CS_AUTH_MODE", "CS_JWT_KEY_PEM_B64", "CS_JWT_KID"] as const;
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

const enableJwt = () => {
  process.env.CS_AUTH_MODE = "jwt";
  process.env.CS_JWT_KEY_PEM_B64 = PEM_B64;
  process.env.CS_JWT_KID = KID;
};

// Транспорт: фиксирует заголовки и тело, отвечает 201 {"id":"TX-1"}.
function mockTransport() {
  const seen: { headers: Record<string, string>; body: string; path: string }[] = [];
  mock.method(https, "request", ((o: { headers: Record<string, string>; path: string }, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) => {
    let body = "";
    return Object.assign(new EventEmitter(), {
      write: (c: string) => void (body += c),
      destroy: () => {},
      end: () => {
        seen.push({ headers: o.headers, body, path: o.path });
        const res = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} as Record<string, string> });
        cb(res);
        res.emit("data", Buffer.from(JSON.stringify({ id: "TX-1", status: "AUTHORIZED" })));
        res.emit("end");
      },
    });
  }) as unknown as typeof https.request);
  return seen;
}

describe("режим по умолчанию — signature", () => {
  it("CS_AUTH_MODE не задан или пуст → signature; нужны CS_KEY_ID и CS_SHARED_SECRET", () => {
    assert.equal(csAuthMode(), "signature");
    process.env.CS_AUTH_MODE = "  ";
    assert.equal(csAuthMode(), "signature");
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_KEY_ID, CS_SHARED_SECRET/.test(e.message));
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    const c = csConfig();
    assert.equal(c.authMode, "signature");
    assert.equal(c.jwtKid, "");
  });
  it("запрос в режиме по умолчанию идёт с HTTP Signature, без Authorization", async () => {
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
    const h = seen[0].headers;
    assert.match(h.signature, /^keyid="k", algorithm="HmacSHA256"/);
    assert.ok(h.digest && h["v-c-merchant-id"] && h.date);
    assert.equal(h.authorization, undefined);
  });
  it("неизвестное значение CS_AUTH_MODE — ошибка конфигурации, а не тихий signature", () => {
    process.env.CS_AUTH_MODE = "oauth";
    assert.throws(() => csAuthMode(), CsConfigError);
  });
});

describe("сборка JWT", () => {
  it("header: RS256, kid, typ=JWT; claims по документации; подпись проверяется открытым ключом", async () => {
    const key = await importPKCS8(PEM, "RS256");
    const jwt = await buildJwtToken({ method: "POST", host: "apitest.cybersource.com", path: "/pts/v2/payments", body: BODY, merchantId: "test_merchant", kid: KID, key, nowSeconds: 1_800_000_000, jti: "11111111-1111-4111-8111-111111111111" });
    assert.deepEqual(decodeProtectedHeader(jwt), { alg: "RS256", kid: KID, typ: "JWT" });
    const c = decodeJwt(jwt);
    assert.deepEqual(c, {
      digest: crypto.createHash("sha256").update(BODY).digest("base64"),
      "digest-algorithm": "SHA-256",
      iat: 1_800_000_000,
      exp: 1_800_000_000 + JWT_TTL_SECONDS,
      "request-host": "apitest.cybersource.com",
      "request-resource-path": "/pts/v2/payments",
      "request-method": "post",
      iss: "test_merchant",
      jti: "11111111-1111-4111-8111-111111111111",
      "v-c-jwt-version": "2",
      "v-c-merchant-id": "test_merchant",
    });
    assert.ok(JWT_TTL_SECONDS <= 120 && JWT_TTL_SECONDS >= 30);
    const pub = await importSPKI(PUB_PEM, "RS256");
    await jwtVerify(jwt, pub, { currentDate: new Date(1_800_000_010_000) }); // не бросает
    await assert.rejects(jwtVerify(jwt, pub, { currentDate: new Date((1_800_000_000 + 3600) * 1000) }));
  });
  it("пустое тело (GET, DELETE): без digest и digest-algorithm; метод и путь с query", async () => {
    const key = await importPKCS8(PEM, "RS256");
    for (const method of ["GET", "DELETE"] as const) {
      const c = decodeJwt(await buildJwtToken({ method, host: "apitest.cybersource.com", path: "/tss/v2/transactions/ABC?x=1", body: "ignored", merchantId: "m", kid: KID, key }));
      assert.equal("digest" in c, false);
      assert.equal("digest-algorithm" in c, false);
      assert.equal(c["request-method"], method.toLowerCase());
      assert.equal(c["request-resource-path"], "/tss/v2/transactions/ABC?x=1");
    }
  });
  it("PUT и PATCH — с digest; jti уникален между токенами; срок жизни короткий", async () => {
    const key = await importPKCS8(PEM, "RS256");
    const a = decodeJwt(await buildJwtToken({ method: "PATCH", host: "h", path: "/p", body: "{}", merchantId: "m", kid: KID, key }));
    const b = decodeJwt(await buildJwtToken({ method: "PUT", host: "h", path: "/p", body: "{}", merchantId: "m", kid: KID, key }));
    assert.ok(a.digest && b.digest);
    assert.notEqual(a.jti, b.jti);
    assert.equal((a.exp as number) - (a.iat as number), JWT_TTL_SECONDS);
  });
  it("buildJwtAuthHeaders: host + Bearer, без digest/date/signature/v-c-merchant-id", async () => {
    const key = await importPKCS8(PEM, "RS256");
    const h = await buildJwtAuthHeaders({ method: "POST", host: "apitest.cybersource.com", path: "/p", body: BODY, merchantId: "m", kid: KID, key });
    assert.deepEqual(Object.keys(h).sort(), ["authorization", "host"]);
    assert.match(h.authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  });
});

describe("csRequest в режиме jwt", () => {
  it("уходит Authorization: Bearer, без signature/digest/date/v-c-merchant-id; SHA-256 тела совпадает с отправленным", async () => {
    enableJwt();
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    const r = await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { clientReferenceInformation: { code: "X" } } });
    assert.equal(r.requestId, "TX-1");
    const { headers, body } = seen[0];
    for (const k of ["signature", "digest", "date", "v-c-merchant-id"]) assert.equal(headers[k], undefined, k);
    const token = headers.authorization.replace(/^Bearer /, "");
    const c = decodeJwt(token);
    assert.equal(c.digest, crypto.createHash("sha256").update(body).digest("base64"));
    assert.equal(c["request-host"], "apitest.cybersource.com");
    assert.equal(headers["content-type"], "application/json;charset=utf-8");
    assert.equal(decodeProtectedHeader(token).kid, KID);
  });
  it("GET: токен без digest", async () => {
    enableJwt();
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    await csRequest({ op: "t", method: "GET", path: "/tss/v2/transactions/ABC", body: undefined });
    assert.equal("digest" in decodeJwt(seen[0].headers.authorization.replace(/^Bearer /, "")), false);
  });
});

describe("ошибки конфигурации в режиме jwt (fail-closed, без отката на signature)", () => {
  it("нет CS_JWT_KEY_PEM_B64 / CS_JWT_KID — ошибка с именами переменных; CS_SHARED_SECRET не нужен", () => {
    process.env.CS_AUTH_MODE = "jwt";
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_JWT_KEY_PEM_B64, CS_JWT_KID/.test(e.message));
    process.env.CS_JWT_KEY_PEM_B64 = PEM_B64;
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_JWT_KID/.test(e.message) && !/CS_JWT_KEY_PEM_B64/.test(e.message));
  });
  it("запрос без ключей не уходит и не откатывается на signature", async () => {
    process.env.CS_AUTH_MODE = "jwt";
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    const seen = mockTransport();
    await assert.rejects(csRequest({ op: "t", method: "GET", path: "/p" }), CsConfigError);
    assert.equal(seen.length, 0);
  });
  it("невалидный ключ: не base64-PEM, не PKCS8, не RSA — CsConfigError без значений в сообщении", async () => {
    process.env.CS_AUTH_MODE = "jwt";
    process.env.CS_JWT_KID = KID;
    const seen = mockTransport();
    const ecPem = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const broken = PEM.replace(/\n.*\n/, "\nAAAA\n"); // повреждённое тело ключа
    for (const bad of ["not-base64-pem", Buffer.from("hello", "utf8").toString("base64"), Buffer.from(ecPem).toString("base64"), Buffer.from(broken).toString("base64")]) {
      process.env.CS_JWT_KEY_PEM_B64 = bad;
      await assert.rejects(csRequest({ op: "t", method: "GET", path: "/p" }), (e: Error) => {
        assert.ok(e instanceof CsConfigError);
        assert.ok(!e.message.includes(bad) && !e.message.includes("BEGIN"), e.message);
        return true;
      });
    }
    assert.equal(seen.length, 0);
  });
});

describe("логи", () => {
  it("ключ, base64, JWT и kid не попадают в лог при успехе и при ошибке", async () => {
    enableJwt();
    const lines: string[] = [];
    mock.method(console, "info", (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    mock.method(console, "warn", (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    mock.method(console, "error", (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: { a: 1 } });
    process.env.CS_JWT_KEY_PEM_B64 = "garbage";
    await assert.rejects(csRequest({ op: "t", method: "GET", path: "/p" }));
    assert.ok(lines.length >= 1);
    const token = seen[0].headers.authorization.replace(/^Bearer /, "");
    const body = PEM.split("\n")[1];
    for (const l of lines) {
      for (const secret of [PEM_B64, body, token, "BEGIN PRIVATE KEY", "Bearer "]) assert.ok(!l.includes(secret), `лог содержит секрет: ${l.slice(0, 80)}`);
    }
  });
});
