// billTo: данные плательщика для capture context. Сеть не используется. Все данные — вымышленные.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { buildBillTo, normalizePhone, splitName } from "@/lib/cybersource/bill-to";
import { captureContextBody } from "@/lib/cybersource/checkout";
import { csRequest } from "@/lib/cybersource/client";

describe("splitName", () => {
  it("два слова → имя и фамилия", () => assert.deepEqual(splitName("Ion Testescu"), { firstName: "Ion", lastName: "Testescu" }));
  it("три слова → первое и остальное", () => assert.deepEqual(splitName("Ion Testescu Petrovici"), { firstName: "Ion", lastName: "Testescu Petrovici" }));
  it("одно слово → в оба поля", () => assert.deepEqual(splitName("Madonna"), { firstName: "Madonna", lastName: "Madonna" }));
  it("лишние пробелы схлопываются", () => assert.deepEqual(splitName("  Ion \t  Testescu  "), { firstName: "Ion", lastName: "Testescu" }));
  it("обрезка до 60 символов", () => {
    const r = splitName(`${"A".repeat(80)} ${"B".repeat(80)}`);
    assert.equal(r.firstName?.length, 60);
    assert.equal(r.lastName?.length, 60);
  });
  it("пусто → без полей", () => {
    for (const v of ["", "   ", null, undefined]) assert.deepEqual(splitName(v), {});
  });
});

describe("normalizePhone", () => {
  it("+373 69 123 456 → E.164", () => assert.equal(normalizePhone("+373 69 123 456"), "+37369123456"));
  it("069123456 → +37369123456", () => assert.equal(normalizePhone("069123456"), "+37369123456"));
  it("0 (69) 123-456 → +37369123456", () => assert.equal(normalizePhone("0 (69) 123-456"), "+37369123456"));
  it("невалидный → null", () => {
    for (const v of ["123", "+40721123456", "abc", "+373 69 12", "0691234567", "", null, undefined]) assert.equal(normalizePhone(v), null, String(v));
  });
});

describe("buildBillTo", () => {
  it("полный набор: имя, e-mail, телефон, страна MD; адреса нет", () => {
    const b = buildBillTo({ name: "Ion Testescu", email: "ion@example.test", phone: "069 123 456" });
    assert.deepEqual(b, { country: "MD", firstName: "Ion", lastName: "Testescu", email: "ion@example.test", phoneNumber: "+37369123456" });
    for (const k of ["address1", "address2", "locality", "administrativeArea", "postalCode"]) assert.equal(k in b, false);
  });
  it("пустые поля не попадают в объект; country остаётся", () => {
    const b = buildBillTo({ name: "", email: "  ", phone: "мусор" });
    assert.deepEqual(b, { country: "MD" });
    assert.equal(Object.values(b).some((v) => v === ""), false);
  });
  it("e-mail обрезается до 255", () => {
    assert.equal(buildBillTo({ name: null, email: `${"a".repeat(300)}@x.test`, phone: null }).email?.length, 255);
  });
});

describe("captureContextBody — billTo", () => {
  const base = { amount: "30.00", currency: "MDL", referenceCode: "ORD1" };
  it("billTo лежит в data.orderInformation рядом с amountDetails, без пустых строк", () => {
    const billTo = buildBillTo({ name: "Ion Testescu", email: "ion@example.test", phone: "" });
    const body = captureContextBody({ ...base, billTo }, ["https://imoghid.md"]) as {
      data: { orderInformation: { amountDetails: unknown; billTo: Record<string, unknown> } };
    };
    assert.deepEqual(body.data.orderInformation.amountDetails, { totalAmount: "30.00", currency: "MDL" });
    assert.deepEqual(body.data.orderInformation.billTo, { country: "MD", firstName: "Ion", lastName: "Testescu", email: "ion@example.test" });
    assert.equal(Object.values(body.data.orderInformation.billTo).some((v) => v === ""), false);
  });
  it("без billTo тело прежнее (в orderInformation только amountDetails)", () => {
    const body = captureContextBody(base, ["https://imoghid.md"]) as { data: { orderInformation: Record<string, unknown> } };
    assert.deepEqual(Object.keys(body.data.orderInformation), ["amountDetails"]);
  });
  it("captureMandate не меняется: форма карты не запрашивает адрес, e-mail и телефон", () => {
    const body = captureContextBody({ ...base, billTo: buildBillTo({ name: "A B", email: "a@b.test", phone: null }) }, ["https://imoghid.md"]) as {
      captureMandate: Record<string, unknown>;
    };
    assert.equal(body.captureMandate.billingType, "NONE");
    assert.equal(body.captureMandate.requestEmail, false);
    assert.equal(body.captureMandate.requestPhone, false);
  });
});

describe("csRequest не логирует данные плательщика", () => {
  const ENV_KEYS = ["CS_ENV", "CS_MERCHANT_ID", "CS_KEY_ID", "CS_SHARED_SECRET"] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.CS_ENV = "test";
    process.env.CS_MERCHANT_ID = "test_merchant";
    process.env.CS_KEY_ID = "00000000-0000-0000-0000-000000000000";
    process.env.CS_SHARED_SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    mock.restoreAll();
  });

  it("ни в console.info/warn/error/log нет имени, e-mail, телефона из тела запроса", async () => {
    let sent = "";
    mock.method(https, "request", ((_opts: unknown, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) => {
      const req = Object.assign(new EventEmitter(), {
        write: (chunk: string) => {
          sent += chunk;
        },
        destroy: () => {},
        end: () => {
          const res = Object.assign(new EventEmitter(), { statusCode: 400, headers: {} as Record<string, string> });
          cb(res);
          res.emit("data", Buffer.from(JSON.stringify({ status: "INVALID_REQUEST", reason: "INVALID_DATA", message: "Ion Testescu ion@example.test +37369123456" })));
          res.emit("end");
        },
      });
      return req;
    }) as unknown as typeof https.request);

    const lines: string[] = [];
    for (const m of ["info", "warn", "error", "log"] as const) {
      mock.method(console, m, (...a: unknown[]) => {
        lines.push(a.map(String).join(" "));
      });
    }
    const billTo = buildBillTo({ name: "Ion Testescu", email: "ion@example.test", phone: "069123456" });
    const body = captureContextBody({ amount: "30.00", currency: "MDL", referenceCode: "ORD1", billTo }, ["https://imoghid.md"]);
    const res = await csRequest({ op: "uc_session", method: "POST", path: "/uc/v1/sessions", body });

    assert.equal(res.httpStatus, 400);
    assert.ok(sent.includes("ion@example.test"), "billTo действительно ушёл в запрос");
    assert.ok(lines.length > 0, "лог операции есть");
    const all = lines.join("\n");
    for (const pii of ["Ion", "Testescu", "ion@example.test", "37369123456", "069123456"]) {
      assert.equal(all.includes(pii), false, `в логе найдено: ${pii}`);
    }
  });
});
