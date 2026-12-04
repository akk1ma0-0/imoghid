import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { logoHref } from "@/lib/brand-links";

describe("ссылка логотипа", () => {
  it("внутри /app → Verificare imobil, на публичных страницах → «/»", () => {
    assert.equal(logoHref("app"), "/app/cadastru");
    assert.equal(logoHref("public"), "/");
  });
});
