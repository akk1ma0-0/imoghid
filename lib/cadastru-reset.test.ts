// Сброс экрана по логотипу: когда перехватывать клик и что событие ничего не отправляет на сервер.
// Перемонтирование React-экрана проверяется вручную на Preview. Сеть и БД не нужны.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CADASTRU_RESET_EVENT, onCadastruReset, requestCadastruReset, shouldResetOnLogoClick, type ClickLike } from "@/lib/cadastru-reset";

const click = (over: Partial<ClickLike> = {}): ClickLike => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...over });

describe("shouldResetOnLogoClick", () => {
  it("обычный левый клик на /app/cadastru → сброс", () => {
    assert.equal(shouldResetOnLogoClick("/app/cadastru", click()), true);
    assert.equal(shouldResetOnLogoClick("/app/cadastru/", click()), true);
  });
  it("на других страницах — обычная навигация", () => {
    for (const p of ["/app/objects", "/app/cadastru-x", "/app", "/", null, undefined]) assert.equal(shouldResetOnLogoClick(p, click()), false, String(p));
  });
  it("средний клик и модификаторы (новая вкладка/окно) — как обычная ссылка", () => {
    for (const over of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true }]) {
      assert.equal(shouldResetOnLogoClick("/app/cadastru", click(over)), false, JSON.stringify(over));
    }
  });
});

describe("событие сброса", () => {
  it("подписка получает событие; после отписки — нет", () => {
    const bus = new EventTarget();
    let n = 0;
    const off = onCadastruReset(() => n++, bus);
    requestCadastruReset(bus);
    assert.equal(n, 1);
    off();
    requestCadastruReset(bus);
    assert.equal(n, 1);
    assert.equal(CADASTRU_RESET_EVENT, "imoghid:cadastru-reset");
  });
  it("сброс ничего не отправляет на сервер (нет платных запросов, лимит не трогается)", () => {
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("");
    }) as typeof fetch;
    try {
      const bus = new EventTarget();
      onCadastruReset(() => {}, bus);
      requestCadastruReset(bus);
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = real;
    }
  });
});
