// CyberSource request MLE (CS_MLE_REQUEST=true): шифрование тела запроса JWE и конфигурация.
// Ключи RSA и тестовый сертификат (с serialNumber в subject, как у сертификата CyberSource)
// генерируются прямо в тесте утилитой openssl во временной папке; реальные ключи не используются.
// Нет openssl — тесты пропускаются. Сеть подменена.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import { compactDecrypt, decodeJwt, decodeProtectedHeader, importPKCS8 } from "jose";

import { csConfig, CsConfigError, csMleRequestEnabled, csRequest, encryptRequestBody, isMleRequest, parseMleCert } from "@/lib/cybersource/client";

let haveOpenssl = true;
try {
  execFileSync("openssl", ["version"], { stdio: "ignore" });
} catch {
  haveOpenssl = false;
}

const SERIAL = "7000000000123456";
const dir = haveOpenssl ? mkdtempSync(join(tmpdir(), "mle-test-")) : "";
let CERT_PEM = "";
let CERT_PRIV_PEM = "";
let JWT_PEM_B64 = "";
const KID = "test-kid-0001";
const ENV_KEYS = ["CS_ENV", "CS_MERCHANT_ID", "CS_KEY_ID", "CS_SHARED_SECRET", "CS_AUTH_MODE", "CS_JWT_KEY_PEM_B64", "CS_JWT_KID", "CS_MLE_REQUEST", "CS_MLE_REQUEST_CERT_PEM_B64"] as const;
const saved: Record<string, string | undefined> = {};
const BODY_OBJ = { clientReferenceInformation: { code: "ORD-1" }, orderInformation: { amountDetails: { totalAmount: "300.00", currency: "MDL" } } };

function genCert(subj: string, days = 30) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-subj", subj, "-days", String(days)], { stdio: "ignore" });
  return { cert: readFileSync(join(dir, "c.pem"), "utf8"), key: readFileSync(join(dir, "k.pem"), "utf8") };
}

before(() => {
  if (!haveOpenssl) return;
  const a = genCert(`/C=US/O=CyberSource/CN=CyberSource_SJC_US/serialNumber=${SERIAL}`);
  CERT_PEM = a.cert;
  CERT_PRIV_PEM = a.key;
  const jwtKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  JWT_PEM_B64 = Buffer.from(jwtKey).toString("base64");
});
after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});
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

const enableMle = (certPem = CERT_PEM) => {
  process.env.CS_AUTH_MODE = "jwt";
  process.env.CS_JWT_KEY_PEM_B64 = JWT_PEM_B64;
  process.env.CS_JWT_KID = KID;
  process.env.CS_MLE_REQUEST = "true";
  process.env.CS_MLE_REQUEST_CERT_PEM_B64 = Buffer.from(certPem).toString("base64");
};

function mockTransport() {
  const seen: { headers: Record<string, string>; body: string; path: string; method: string }[] = [];
  mock.method(https, "request", ((o: { headers: Record<string, string>; path: string; method: string }, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) => {
    let body = "";
    return Object.assign(new EventEmitter(), {
      write: (c: string) => void (body += c),
      destroy: () => {},
      end: () => {
        seen.push({ headers: o.headers, body, path: o.path, method: o.method });
        const res = Object.assign(new EventEmitter(), { statusCode: 201, headers: {} as Record<string, string> });
        cb(res);
        res.emit("data", Buffer.from(JSON.stringify({ id: "TX-1", status: "AUTHORIZED" })));
        res.emit("end");
      },
    });
  }) as unknown as typeof https.request);
  return seen;
}
const opts = { skip: !haveOpenssl && "нет openssl" };

describe("какие запросы шифруются", () => {
  it("POST /pts/v2/payments и /{id}/(voids|refunds|captures|reversals) — да; остальное — нет", () => {
    for (const p of ["/pts/v2/payments", "/pts/v2/payments/7000-ABC_1/voids", "/pts/v2/payments/ABC/refunds", "/pts/v2/payments/ABC/captures", "/pts/v2/payments/ABC/reversals"]) {
      assert.equal(isMleRequest("POST", p), true, p);
    }
    for (const [m, p] of [
      ["GET", "/pts/v2/payments"],
      ["GET", "/tss/v2/transactions/ABC"],
      ["POST", "/tss/v2/searches"],
      ["POST", "/uc/v1/sessions"],
      ["DELETE", "/tms/v2/customers/ABC"],
      ["GET", "/tms/v2/customers/ABC/payment-instruments/XYZ"],
      ["POST", "/pts/v2/payments/ABC/unknown"],
      ["POST", "/pts/v2/payments/ABC"],
    ] as const) {
      assert.equal(isMleRequest(m, p), false, `${m} ${p}`);
    }
  });
});

describe("шифрование тела", opts, () => {
  it("JWE: alg RSA-OAEP-256, enc A256GCM, cty JWT, kid = serialNumber из subject, iat; расшифровка даёт исходное тело", async () => {
    const plain = JSON.stringify(BODY_OBJ);
    const out = JSON.parse(await encryptRequestBody(plain, CERT_PEM, 1_800_000_000)) as { encryptedRequest: string };
    assert.deepEqual(Object.keys(out), ["encryptedRequest"]);
    const header = decodeProtectedHeader(out.encryptedRequest);
    assert.deepEqual(header, { alg: "RSA-OAEP-256", enc: "A256GCM", cty: "JWT", kid: SERIAL, iat: 1_800_000_000 });
    const priv = await importPKCS8(CERT_PRIV_PEM, "RSA-OAEP-256");
    const { plaintext } = await compactDecrypt(out.encryptedRequest, priv);
    assert.equal(new TextDecoder().decode(plaintext), plain);
  });
  it("csRequest: уходит {encryptedRequest}, тот же Content-Type; digest в JWT — по зашифрованному телу; content-length по нему же", async () => {
    enableMle();
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ });
    const { headers, body } = seen[0];
    const sent = JSON.parse(body) as { encryptedRequest: string };
    assert.deepEqual(Object.keys(sent), ["encryptedRequest"]);
    assert.ok(!body.includes("ORD-1") && !body.includes("300.00"), "открытые данные в теле");
    assert.equal(headers["content-type"], "application/json;charset=utf-8");
    assert.equal(headers["content-length"], String(Buffer.byteLength(body)));
    const claims = decodeJwt(headers.authorization.replace(/^Bearer /, ""));
    assert.equal(claims.digest, crypto.createHash("sha256").update(body).digest("base64"));
    const { plaintext } = await compactDecrypt(sent.encryptedRequest, await importPKCS8(CERT_PRIV_PEM, "RSA-OAEP-256"));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(plaintext)), BODY_OBJ);
  });
  it("void/refund/capture/reversal шифруются, поиск, GET и DELETE — нет", async () => {
    enableMle();
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments/ABC123/refunds", body: { a: 1 } });
    await csRequest({ op: "t", method: "POST", path: "/tss/v2/searches", body: { query: "q" } });
    await csRequest({ op: "t", method: "GET", path: "/tss/v2/transactions/ABC123" });
    await csRequest({ op: "t", method: "DELETE", path: "/tms/v2/customers/ABC123" });
    assert.ok("encryptedRequest" in JSON.parse(seen[0].body));
    assert.equal(seen[1].body, JSON.stringify({ query: "q" }));
    assert.equal(seen[2].body, "");
    assert.equal(seen[3].body, "");
  });
});

describe("флаг выключен — как раньше", opts, () => {
  it("по умолчанию: csMleRequestEnabled=false; тело не меняется даже в режиме jwt и при заданном сертификате", async () => {
    assert.equal(csMleRequestEnabled(), false);
    enableMle();
    process.env.CS_MLE_REQUEST = "false";
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ });
    assert.equal(seen[0].body, JSON.stringify(BODY_OBJ));
    assert.equal(csConfig().mleRequest, false);
  });
  it("режим signature без флага: тело открытое, подпись HTTP Signature", async () => {
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    mock.method(console, "info", () => {});
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ });
    assert.equal(seen[0].body, JSON.stringify(BODY_OBJ));
    assert.ok(seen[0].headers.signature);
  });
});

describe("ошибки конфигурации (fail-closed)", opts, () => {
  it("CS_MLE_REQUEST=true без CS_AUTH_MODE=jwt — ошибка", () => {
    process.env.CS_KEY_ID = "k";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    process.env.CS_MLE_REQUEST = "true";
    process.env.CS_MLE_REQUEST_CERT_PEM_B64 = Buffer.from(CERT_PEM).toString("base64");
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_AUTH_MODE=jwt/.test(e.message));
  });
  it("неизвестное значение CS_MLE_REQUEST — ошибка", () => {
    process.env.CS_MLE_REQUEST = "yes";
    assert.throws(() => csMleRequestEnabled(), CsConfigError);
  });
  it("нет сертификата — ошибка с именем переменной; запрос не уходит", async () => {
    enableMle();
    delete process.env.CS_MLE_REQUEST_CERT_PEM_B64;
    assert.throws(() => csConfig(), (e: Error) => e instanceof CsConfigError && /CS_MLE_REQUEST_CERT_PEM_B64/.test(e.message));
    const seen = mockTransport();
    await assert.rejects(csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ }), CsConfigError);
    assert.equal(seen.length, 0);
  });
  it("невалидный сертификат (мусор, не PEM, без serialNumber, не RSA, просрочен): запрос не уходит, открытое тело не отправляется", async () => {
    const noSerial = genCert("/C=US/CN=NoSerial").cert;
    const ec = (() => {
      execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(dir, "ek.pem"), "-out", join(dir, "ec.pem"), "-subj", "/CN=EC/serialNumber=1", "-days", "30"], { stdio: "ignore" });
      return readFileSync(join(dir, "ec.pem"), "utf8");
    })();
    const brokenBody = CERT_PEM.replace(/\n.*\n/, "\nAAAA\n");
    const seen = mockTransport();
    for (const bad of ["garbage", brokenBody, noSerial, ec]) {
      enableMle(bad);
      await assert.rejects(csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ }), (e: Error) => {
        assert.ok(e instanceof CsConfigError, e.message);
        assert.ok(!e.message.includes("BEGIN") && !e.message.includes("AAAA"), e.message);
        return true;
      });
    }
    assert.equal(seen.length, 0, "запрос ушёл в сеть");
    const future = new Date(Date.now() + 365 * 24 * 3600 * 1000);
    assert.throws(() => parseMleCert(CERT_PEM, future), (e: Error) => e instanceof CsConfigError && /просрочен/.test(e.message));
    assert.throws(() => parseMleCert(CERT_PEM, new Date(Date.now() - 365 * 24 * 3600 * 1000)), CsConfigError);
  });
});

describe("логи", opts, () => {
  it("сертификат, JWE и открытое тело не попадают в лог", async () => {
    enableMle();
    const lines: string[] = [];
    for (const m of ["info", "warn", "error"] as const) mock.method(console, m, (...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const seen = mockTransport();
    await csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ });
    process.env.CS_MLE_REQUEST_CERT_PEM_B64 = "garbage";
    await assert.rejects(csRequest({ op: "t", method: "POST", path: "/pts/v2/payments", body: BODY_OBJ }));
    const jwe = (JSON.parse(seen[0].body) as { encryptedRequest: string }).encryptedRequest;
    assert.ok(lines.length >= 1);
    for (const l of lines) for (const secret of [jwe, CERT_PEM.split("\n")[1], Buffer.from(CERT_PEM).toString("base64"), "ORD-1", "BEGIN CERTIFICATE"]) assert.ok(!l.includes(secret), l.slice(0, 80));
  });
});
