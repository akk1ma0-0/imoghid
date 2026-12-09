// CyberSource (Visa Acceptance Platform) — REST-клиент с HTTP Signature аутентификацией.
//
// Подпись — как в официальном SDK cybersource-rest-client-node
// (src/authentication/http/HTTPSigToken.js, SignatureParameterGenerator.js) и в
// «Construct Messages Using HTTP Signature Security» (developer.cybersource.com):
//   digest:     "SHA-256=" + base64(sha256(тело запроса)) — только POST/PUT/PATCH;
//   строка:     строки "имя: значение", разделитель "\n", без завершающего "\n",
//               в порядке списка headers: host, date, request-target, [digest], v-c-merchant-id;
//               request-target = "<метод в нижнем регистре> <путь>";
//   ключ HMAC:  base64-декодированный Shared Secret; подпись = base64(HMAC-SHA256(строка));
//   заголовок:  signature: keyid="…", algorithm="HmacSHA256", headers="…", signature="…".
// ⚠️ CyberSource выводит HTTP Signature из обращения к марту 2027 (переход на JWT).
//
// Режим JWT (CS_AUTH_MODE=jwt; по умолчанию — signature, поведение не меняется). Ключ типа
// «REST – Certificate (P12)», подпись RS256 приватным ключом (PKCS8 PEM в CS_JWT_KEY_PEM_B64).
// Состав сверен с «Construct Messages Using JSON Web Tokens» (developer.cybersource.com, JWT
// message intro) и с исходником официального SDK cybersource-rest-client-node 0.0.79
// (authentication/jwt/JWTSigToken.js, ApiClient.js):
//   header:  alg=RS256, kid=<ключ из CS_JWT_KID>, typ=JWT;
//   claims:  iat, exp (iat + 60 с; максимум по документации — 2 мин), jti (UUID v4), iss и
//            v-c-merchant-id (= CS_MERCHANT_ID), v-c-jwt-version="2", request-host,
//            request-method (нижний регистр), request-resource-path (путь с query, как уходит
//            в запрос); для POST/PUT/PATCH — digest (base64 SHA-256 тела, без префикса) и
//            digest-algorithm="SHA-256" (как в SDK; на странице документации — «digestAlgorithm»);
//   заголовок: Authorization: Bearer <jwt>. Заголовки digest/date/signature/v-c-merchant-id
//            в этом режиме не отправляются (документация: не поддерживаются).
// Ключ, JWT и base64 не логируются; ошибка конфигурации — при первом запросе, без отката на signature.
//
// Request MLE (CS_MLE_REQUEST=true, только вместе с CS_AUTH_MODE=jwt; по умолчанию выключено).
// Формат — по исходнику SDK cybersource-rest-client 0.0.79 (authentication/util/MLEUtility.js,
// encryptRequestPayload; api/*Api.js) и документации MLE:
//   JWE compact (jose CompactEncrypt): protected header {alg:"RSA-OAEP-256", enc:"A256GCM",
//   cty:"JWT", kid:<serialNumber из subject сертификата CyberSource>, iat}; payload — JSON тела;
//   тело запроса — {"encryptedRequest":"<jwe>"}; Content-Type не меняется (application/json;charset=utf-8).
//   digest в JWT считается по тому телу, которое уходит в сеть (зашифрованному).
// Шифруются только POST на /pts/v2/payments и /pts/v2/payments/{id}/(voids|refunds|captures|reversals)
// (в SDK это операции с optional-MLE); поиск, детали, TMS DELETE/GET и capture context не шифруются.
// Сертификат — CS_MLE_REQUEST_CERT_PEM_B64 (base64 PEM, публичный). Нет/невалиден/просрочен —
// запрос не уходит (без отката на открытое тело). Сертификат и JWE не логируются.
//
// Response MLE (CS_MLE_RESPONSE=true, только с CS_AUTH_MODE=jwt; по SDK связка с request MLE не
// нужна). Ключ «REST – API Response MLE»: CS_MLE_RESPONSE_KID (Key ID) и CS_MLE_RESPONSE_KEY_PEM_B64
// (PKCS8 PEM приватного ключа). Как в SDK (JWTSigToken.js, MLEUtility.js) и документации JWT:
// KID передаётся CLAIM'ом `v-c-response-mle-kid` внутри JWT (не HTTP-заголовком) — для тех же
// запросов, что шифруются request MLE; ответ приходит как {"encryptedResponse":"<JWE>"} и
// расшифровывается нашим ключом (jose compactDecrypt, алгоритм из заголовка JWE — RSA-OAEP или
// RSA-OAEP-256). Открытый ответ (ошибка шлюза, 401 по JWT) обрабатывается как раньше. Если ответ
// не расшифровался, исход операции у CS неизвестен → CsTransportError("decrypt") → UNKNOWN и
// сверка поиском (TSS-ответы не шифруются). Содержимое ответа и ключ не логируются.
//
// Секреты — только из env (CS_ENV, CS_MERCHANT_ID, CS_KEY_ID, CS_SHARED_SECRET). Тела
// запросов/ответов не логируются: в лог попадают операция, HTTP-код, статус и id запроса.
import crypto, { X509Certificate } from "node:crypto";
import https from "node:https";

import { CompactEncrypt, compactDecrypt, importPKCS8, SignJWT } from "jose";

export type CsEnv = "test" | "production";

const HOSTS: Record<CsEnv, string> = {
  test: "apitest.cybersource.com",
  production: "api.cybersource.com",
};

export const CS_TIMEOUT_MS = 15_000;

export class CsConfigError extends Error {}

// Сеть/таймаут: исход операции у CyberSource НЕИЗВЕСТЕН — не повторять, а сверять (search.ts).
export class CsTransportError extends Error {
  constructor(
    readonly kind: "timeout" | "network" | "decrypt",
    message: string,
  ) {
    super(message);
  }
}

export type CsAuthMode = "signature" | "jwt";

export type CsConfig = {
  env: CsEnv;
  host: string;
  merchantId: string;
  authMode: CsAuthMode;
  // signature: keyId + sharedSecret; в режиме jwt — пустые.
  keyId: string;
  sharedSecret: string;
  // jwt: kid и приватный ключ PKCS8 PEM (декодирован из base64); в режиме signature — пустые.
  jwtKid: string;
  jwtKeyPem: string;
  // request MLE (CS_MLE_REQUEST=true): сертификат CyberSource PEM; иначе false и пустая строка.
  mleRequest: boolean;
  mleCertPem: string;
  // response MLE (CS_MLE_RESPONSE=true): Key ID и приватный ключ PKCS8 PEM; иначе false и пустые строки.
  mleResponse: boolean;
  mleResponseKid: string;
  mleResponseKeyPem: string;
};

// CS_AUTH_MODE: не задан/пустой → signature (прежнее поведение). Неизвестное значение — ошибка
// конфигурации (а не тихий выбор режима).
export function csAuthMode(): CsAuthMode {
  const raw = (process.env.CS_AUTH_MODE ?? "").trim().toLowerCase();
  if (raw === "" || raw === "signature") return "signature";
  if (raw === "jwt") return "jwt";
  throw new CsConfigError("CyberSource не настроен: CS_AUTH_MODE (допустимо signature или jwt)");
}

// CS_MLE_REQUEST: не задан/пустой/false → выключено; true → включено; иное — ошибка конфигурации.
export function csMleRequestEnabled(): boolean {
  const raw = (process.env.CS_MLE_REQUEST ?? "").trim().toLowerCase();
  if (raw === "" || raw === "false") return false;
  if (raw === "true") return true;
  throw new CsConfigError("CyberSource не настроен: CS_MLE_REQUEST (допустимо true или false)");
}

const PEM_CERT = /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/;
// CS_MLE_RESPONSE: не задан/пустой/false → выключено; true → включено; иное — ошибка конфигурации.
export function csMleResponseEnabled(): boolean {
  const raw = (process.env.CS_MLE_RESPONSE ?? "").trim().toLowerCase();
  if (raw === "" || raw === "false") return false;
  if (raw === "true") return true;
  throw new CsConfigError("CyberSource не настроен: CS_MLE_RESPONSE (допустимо true или false)");
}

const PEM_PKCS8 = /^-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----\s*$/;

export function csConfig(): CsConfig {
  const rawEnv = process.env.CS_ENV;
  const env: CsEnv | null = rawEnv === "production" ? "production" : rawEnv === "test" ? "test" : null;
  const authMode = csAuthMode();
  const merchantId = process.env.CS_MERCHANT_ID ?? "";
  const keyId = process.env.CS_KEY_ID ?? "";
  const sharedSecret = process.env.CS_SHARED_SECRET ?? "";
  const jwtKid = (process.env.CS_JWT_KID ?? "").trim();
  const jwtKeyB64 = (process.env.CS_JWT_KEY_PEM_B64 ?? "").trim();
  const mleRequest = csMleRequestEnabled();
  const mleCertB64 = (process.env.CS_MLE_REQUEST_CERT_PEM_B64 ?? "").trim();
  const mleResponse = csMleResponseEnabled();
  const mleRespKid = (process.env.CS_MLE_RESPONSE_KID ?? "").trim();
  const mleRespKeyB64 = (process.env.CS_MLE_RESPONSE_KEY_PEM_B64 ?? "").trim();
  // Response MLE работает только с JWT (как в SDK: «Response MLE is only supported in JWT auth type»).
  if (mleResponse && authMode !== "jwt") throw new CsConfigError("CyberSource не настроен: CS_MLE_RESPONSE=true требует CS_AUTH_MODE=jwt");
  // Request MLE работает только с JWT (с HTTP Signature CyberSource его не поддерживает).
  if (mleRequest && authMode !== "jwt") throw new CsConfigError("CyberSource не настроен: CS_MLE_REQUEST=true требует CS_AUTH_MODE=jwt");
  const missing = [
    !env && "CS_ENV",
    !merchantId && "CS_MERCHANT_ID",
    ...(authMode === "jwt"
      ? [!jwtKeyB64 && "CS_JWT_KEY_PEM_B64", !jwtKid && "CS_JWT_KID"]
      : [!keyId && "CS_KEY_ID", !sharedSecret && "CS_SHARED_SECRET"]),
    mleRequest && !mleCertB64 && "CS_MLE_REQUEST_CERT_PEM_B64",
    mleResponse && !mleRespKid && "CS_MLE_RESPONSE_KID",
    mleResponse && !mleRespKeyB64 && "CS_MLE_RESPONSE_KEY_PEM_B64",
  ].filter(Boolean);
  // Только имена переменных — значения в сообщения об ошибке не попадают.
  if (missing.length || !env) throw new CsConfigError(`CyberSource не настроен: ${missing.join(", ")}`);
  let jwtKeyPem = "";
  if (authMode === "jwt") {
    // Форма ключа проверяется сразу (без разбора): base64 от PKCS8 PEM. Само содержимое — в importJwtKey.
    jwtKeyPem = Buffer.from(jwtKeyB64, "base64").toString("utf8");
    if (!PEM_PKCS8.test(jwtKeyPem)) throw new CsConfigError("CyberSource не настроен: CS_JWT_KEY_PEM_B64 (ожидается base64 от PKCS8 PEM)");
  }
  let mleCertPem = "";
  if (mleRequest) {
    mleCertPem = Buffer.from(mleCertB64, "base64").toString("utf8");
    if (!PEM_CERT.test(mleCertPem)) throw new CsConfigError("CyberSource не настроен: CS_MLE_REQUEST_CERT_PEM_B64 (ожидается base64 от PEM сертификата)");
  }
  let mleResponseKeyPem = "";
  if (mleResponse) {
    mleResponseKeyPem = Buffer.from(mleRespKeyB64, "base64").toString("utf8");
    if (!PEM_PKCS8.test(mleResponseKeyPem)) throw new CsConfigError("CyberSource не настроен: CS_MLE_RESPONSE_KEY_PEM_B64 (ожидается base64 от PKCS8 PEM)");
  }
  return {
    env,
    host: HOSTS[env],
    merchantId,
    authMode,
    keyId: authMode === "jwt" ? "" : keyId,
    sharedSecret: authMode === "jwt" ? "" : sharedSecret,
    jwtKid: authMode === "jwt" ? jwtKid : "",
    jwtKeyPem,
    mleRequest,
    mleCertPem,
    mleResponse,
    mleResponseKid: mleResponse ? mleRespKid : "",
    mleResponseKeyPem,
  };
}

// ── JWT (CS_AUTH_MODE=jwt) ──────────────────────────────────────────────────────────────────
export const JWT_TTL_SECONDS = 60;

type JwtKey = Awaited<ReturnType<typeof importPKCS8>>;
let jwtKeyCache: { pem: string; key: JwtKey } | null = null;

// Разбор приватного ключа — один раз на значение PEM. Любая ошибка jose → CsConfigError без
// деталей (сообщения библиотеки могут содержать фрагменты ввода).
async function importJwtKey(pem: string): Promise<JwtKey> {
  if (jwtKeyCache?.pem === pem) return jwtKeyCache.key;
  try {
    const key = await importPKCS8(pem, "RS256");
    jwtKeyCache = { pem, key };
    return key;
  } catch {
    throw new CsConfigError("CyberSource не настроен: CS_JWT_KEY_PEM_B64 (ключ не читается как RSA PKCS8)");
  }
}

// Токен для одного запроса (не кэшируется: digest и путь у каждого запроса свои).
export async function buildJwtToken(input: {
  method: HttpMethod;
  host: string;
  path: string; // путь с query-строкой, как он уходит в запрос
  body: string; // для GET/DELETE игнорируется
  merchantId: string;
  kid: string;
  key: JwtKey;
  nowSeconds?: number;
  jti?: string;
  responseMleKid?: string; // claim v-c-response-mle-kid: CyberSource зашифрует ответ этим ключом
}): Promise<string> {
  const iat = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const claims: Record<string, string | number> = {
    ...(hasBody(input.method)
      ? { digest: crypto.createHash("sha256").update(input.body, "utf8").digest("base64"), "digest-algorithm": "SHA-256" }
      : {}),
    iat,
    exp: iat + JWT_TTL_SECONDS,
    "request-host": input.host,
    "request-resource-path": input.path,
    "request-method": input.method.toLowerCase(),
    iss: input.merchantId,
    jti: input.jti ?? crypto.randomUUID(),
    "v-c-jwt-version": "2",
    "v-c-merchant-id": input.merchantId,
    ...(input.responseMleKid ? { "v-c-response-mle-kid": input.responseMleKid } : {}),
  };
  return new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: input.kid, typ: "JWT" }).sign(input.key);
}

export async function buildJwtAuthHeaders(input: Parameters<typeof buildJwtToken>[0]): Promise<Record<string, string>> {
  return { host: input.host, authorization: `Bearer ${await buildJwtToken(input)}` };
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const hasBody = (m: HttpMethod) => m === "POST" || m === "PUT" || m === "PATCH";

export function digestOf(body: string): string {
  return "SHA-256=" + crypto.createHash("sha256").update(body, "utf8").digest("base64");
}

// Детерминированная подпись (без сети и env) — проверяется юнит-тестами.
export function buildAuthHeaders(input: {
  method: HttpMethod;
  host: string;
  path: string; // путь с query-строкой, как он уходит в запрос
  body: string; // для GET/DELETE игнорируется
  merchantId: string;
  keyId: string;
  sharedSecret: string; // base64
  date: string; // RFC 1123 (Date#toUTCString)
}): Record<string, string> {
  const withDigest = hasBody(input.method);
  const digest = withDigest ? digestOf(input.body) : null;
  const names = withDigest
    ? ["host", "date", "request-target", "digest", "v-c-merchant-id"]
    : ["host", "date", "request-target", "v-c-merchant-id"];
  const values: Record<string, string> = {
    host: input.host,
    date: input.date,
    "request-target": `${input.method.toLowerCase()} ${input.path}`,
    ...(digest ? { digest } : {}),
    "v-c-merchant-id": input.merchantId,
  };
  const signingString = names.map((n) => `${n}: ${values[n]}`).join("\n");
  const signature = crypto
    .createHmac("sha256", Buffer.from(input.sharedSecret, "base64"))
    .update(signingString, "utf8")
    .digest("base64");
  return {
    host: input.host,
    date: input.date,
    ...(digest ? { digest } : {}),
    "v-c-merchant-id": input.merchantId,
    signature: `keyid="${input.keyId}", algorithm="HmacSHA256", headers="${names.join(" ")}", signature="${signature}"`,
  };
}

// ── Request MLE (CS_MLE_REQUEST=true) ───────────────────────────────────────────────────────
// Эндпоинты с поддержкой request MLE среди наших вызовов (в SDK — optional-MLE операции
// createPayment, voidPayment, refundPayment, capturePayment, authReversal). Остальное не шифруется.
const MLE_PATHS = /^\/pts\/v2\/payments(\/[A-Za-z0-9_-]{1,64}\/(voids|refunds|captures|reversals))?$/;
export function isMleRequest(method: HttpMethod, path: string): boolean {
  return method === "POST" && MLE_PATHS.test(path.split("?")[0]);
}

type MleCert = { key: crypto.KeyObject; kid: string; validFrom: number; validTo: number };
let mleCertCache: { pem: string; cert: MleCert } | null = null;

// kid = serialNumber из subject сертификата (как в SDK getSerialNumberFromCert), а не X.509 serial.
// Любая ошибка разбора — CsConfigError без деталей (сообщения библиотек могут содержать ввод).
export function parseMleCert(pem: string, now: Date = new Date()): MleCert {
  const fail = (what: string): never => {
    throw new CsConfigError(`CyberSource не настроен: CS_MLE_REQUEST_CERT_PEM_B64 (${what})`);
  };
  let cert: MleCert;
  if (mleCertCache?.pem === pem) {
    cert = mleCertCache.cert;
  } else {
    let x: X509Certificate;
    try {
      x = new X509Certificate(pem);
    } catch {
      return fail("сертификат не читается");
    }
    const key = x.publicKey;
    if (key.asymmetricKeyType !== "rsa") fail("ожидается RSA");
    const line = x.subject.split(/\r?\n|,\s*/).map((l) => l.trim()).find((l) => l.startsWith("serialNumber="));
    const kid = line ? line.slice("serialNumber=".length).trim() : "";
    if (!kid) fail("в subject нет serialNumber");
    cert = { key, kid, validFrom: new Date(x.validFrom).getTime(), validTo: new Date(x.validTo).getTime() };
    mleCertCache = { pem, cert };
  }
  // Срок действия проверяется при каждом запросе (долгоживущий инстанс не должен шифровать просроченным).
  if (cert.validTo < now.getTime()) fail("сертификат просрочен");
  if (cert.validFrom > now.getTime()) fail("сертификат ещё не действует");
  return cert;
}

// Тело запроса → {"encryptedRequest":"<JWE compact>"}. JWE не логируется.
export async function encryptRequestBody(plainBody: string, certPem: string, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<string> {
  const { key, kid } = parseMleCert(certPem);
  const jwe = await new CompactEncrypt(Buffer.from(plainBody, "utf8"))
    .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", cty: "JWT", kid, iat: nowSeconds })
    .encrypt(key);
  return JSON.stringify({ encryptedRequest: jwe });
}

// ── Response MLE (CS_MLE_RESPONSE=true) ─────────────────────────────────────────────────────
let mleRespKeyCache: { pem: string; key: crypto.KeyObject } | null = null;

// Приватный ключ — KeyObject (а не CryptoKey из importPKCS8): подходит и для RSA-OAEP, и для
// RSA-OAEP-256 (алгоритм берётся из заголовка JWE), как в SDK (crypto.createPrivateKey).
function mleResponseKey(pem: string): crypto.KeyObject {
  if (mleRespKeyCache?.pem === pem) return mleRespKeyCache.key;
  try {
    const key = crypto.createPrivateKey(pem);
    if (key.asymmetricKeyType !== "rsa") throw new Error("not rsa");
    mleRespKeyCache = { pem, key };
    return key;
  } catch {
    throw new CsConfigError("CyberSource не настроен: CS_MLE_RESPONSE_KEY_PEM_B64 (ключ не читается как RSA PKCS8)");
  }
}

// Ответ CyberSource {"encryptedResponse":"<JWE>"} → расшифрованный JSON-текст. Любой другой
// ответ (открытый: ошибка шлюза, 401 по JWT, не-JSON) возвращается как есть. Ошибка расшифровки
// → CsTransportError("decrypt") без содержимого ответа и ключа (исход операции у CS неизвестен).
export async function decryptResponseText(text: string, keyPem: string): Promise<string> {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return text;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return text;
  const keys = Object.keys(obj);
  const enc = (obj as { encryptedResponse?: unknown }).encryptedResponse;
  if (keys.length !== 1 || keys[0] !== "encryptedResponse" || typeof enc !== "string") return text;
  const key = mleResponseKey(keyPem); // CsConfigError — ошибка настройки, не ответа
  try {
    const { plaintext } = await compactDecrypt(enc, key);
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new CsTransportError("decrypt", "response MLE: расшифровка не удалась");
  }
}

export type CsResponse = {
  httpStatus: number;
  json: Record<string, unknown> | null; // null — пустое тело (204) или не JSON
  text: string; // сырое тело (нужно для JWT-ответов); НЕ логируется
  requestId: string | null; // id ресурса/транзакции CyberSource из тела ответа
  correlationId: string | null; // заголовок v-c-correlation-id
  ms: number;
};

// Один подписанный запрос. Не бросает на 4xx/5xx (их разбирает вызывающий); бросает
// CsTransportError на таймаут/сеть и CsConfigError без конфигурации.
export async function csRequest(args: {
  op: string; // имя операции для лога (без идентификаторов карт/токенов)
  method: HttpMethod;
  path: string;
  body?: unknown;
}): Promise<CsResponse> {
  const cfg = csConfig();
  let body = args.body === undefined ? "" : JSON.stringify(args.body);
  // Request MLE: шифруем ДО подписи — digest в JWT считается по телу, которое уходит в сеть.
  // Ошибка сертификата = CsConfigError (fail-closed, открытого тела в сеть не отправляем).
  const mleEligible = isMleRequest(args.method, args.path);
  if (cfg.mleRequest && body && mleEligible) body = await encryptRequestBody(body, cfg.mleCertPem);
  // Response MLE: для тех же запросов просим зашифровать ответ (claim JWT v-c-response-mle-kid).
  const responseMle = cfg.mleResponse && mleEligible;
  if (responseMle) mleResponseKey(cfg.mleResponseKeyPem); // ключ проверяем до отправки запроса
  const headers: Record<string, string> = {
    ...(cfg.authMode === "jwt"
      ? await buildJwtAuthHeaders({
          method: args.method,
          host: cfg.host,
          path: args.path,
          body,
          merchantId: cfg.merchantId,
          kid: cfg.jwtKid,
          key: await importJwtKey(cfg.jwtKeyPem),
          ...(responseMle ? { responseMleKid: cfg.mleResponseKid } : {}),
        })
      : buildAuthHeaders({
          method: args.method,
          host: cfg.host,
          path: args.path,
          body,
          merchantId: cfg.merchantId,
          keyId: cfg.keyId,
          sharedSecret: cfg.sharedSecret,
          date: new Date().toUTCString(),
        })),
    accept: acceptFor(args.path),
    "user-agent": "imoghid-cs-client/1",
  };
  if (hasBody(args.method)) {
    headers["content-type"] = "application/json;charset=utf-8";
    headers["content-length"] = String(Buffer.byteLength(body, "utf8"));
  }

  const started = Date.now();
  const raw = await new Promise<{ status: number; text: string; correlationId: string | null }>(
    (resolve, reject) => {
      const req = https.request(
        { hostname: cfg.host, port: 443, method: args.method, path: args.path, headers, timeout: CS_TIMEOUT_MS },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const cid = res.headers["v-c-correlation-id"];
            resolve({
              status: res.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
              correlationId: typeof cid === "string" ? cid : null,
            });
          });
          res.on("error", (e) => reject(new CsTransportError("network", e.message)));
        },
      );
      req.on("timeout", () => req.destroy(new CsTransportError("timeout", `timeout ${CS_TIMEOUT_MS}ms`)));
      req.on("error", (e) => reject(e instanceof CsTransportError ? e : new CsTransportError("network", e.message)));
      if (body && hasBody(args.method)) req.write(body);
      req.end();
    },
  ).catch((e: unknown) => {
    logCs({ op: args.op, http: 0, status: e instanceof CsTransportError ? e.kind : "error", requestId: null, correlationId: null, ms: Date.now() - started });
    throw e;
  });

  if (responseMle && raw.text) {
    try {
      raw.text = await decryptResponseText(raw.text, cfg.mleResponseKeyPem);
    } catch (e) {
      logCs({ op: args.op, http: raw.status, status: e instanceof CsTransportError ? e.kind : "error", requestId: null, correlationId: raw.correlationId, ms: Date.now() - started });
      throw e;
    }
  }
  let json: Record<string, unknown> | null = null;
  if (raw.text) {
    try {
      const parsed: unknown = JSON.parse(raw.text);
      json = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      json = null; // не JSON (напр. HTML прокси) — разбор статуса только по HTTP-коду
    }
  }
  const requestId = typeof json?.id === "string" ? json.id : null;
  const result: CsResponse = { httpStatus: raw.status, json, text: raw.text, requestId, correlationId: raw.correlationId, ms: Date.now() - started };
  logCs({ op: args.op, http: raw.status, status: typeof json?.status === "string" ? json.status : null, requestId, correlationId: raw.correlationId, ms: result.ms });
  return result;
}

// Лог одной операции: id запроса нужен для приёмки банка. Без тел, токенов и данных карты.
function logCs(line: { op: string; http: number; status: string | null; requestId: string | null; correlationId: string | null; ms: number }) {
  const s = JSON.stringify({ evt: "cs_request", ...line });
  if (line.http >= 200 && line.http < 300) console.info(s);
  else console.warn(s);
}

// Accept зависит от эндпоинта (проверено на тестовой среде, совпадает с accepts в SDK):
//   /pts/*               (платежи)            — только application/hal+json (с json → 404);
//   /tss/v2/transactions (детали транзакции)  — только application/hal+json (с json → 406);
//   /tss/v2/searches     (поиск), /tms/*      — только application/json (с hal+json → 406);
//   /uc/v1/sessions      (capture context)    — application/jwt (ответ — JWT-строка).
export function acceptFor(path: string): string {
  if (path.startsWith("/uc/")) return "application/jwt";
  if (path.startsWith("/pts/") || path.startsWith("/tss/v2/transactions")) return "application/hal+json;charset=utf-8";
  return "application/json;charset=utf-8";
}

// Идентификаторы в путях (id транзакций и токенов TMS) — только безопасные символы.
export function safePathId(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("Некорректный идентификатор CyberSource");
  return id;
}
