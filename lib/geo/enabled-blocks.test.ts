// Список включённых гео-блоков: что показывается, что предзагружается, и что отключённый блок не
// обращается ни к участку, ни к обработчику (а значит, ни к порталам, ни к БД). Сеть и БД не нужны.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GEO_BLOCKS } from "@/lib/geo/blocks-meta";
import { ENABLED_GEO_BLOCKS, displayedBlocks, isBlockEnabled, prefetchBlocks } from "@/lib/geo/enabled-blocks";
import { HANDLERS, runGeoBlock } from "@/lib/geo/run";
import type { CadKeys } from "@/lib/geo/cad-key";

describe("enabled-blocks", () => {
  it("включены оценка, зонирование и PUZ/PUD; «Construcții», «Riscuri», «Sol» — нет", () => {
    assert.deepEqual([...ENABLED_GEO_BLOCKS], ["evaluare", "zonare", "planuri"]);
    for (const b of ["constructii", "riscuri", "sol"] as const) assert.equal(isBlockEnabled(b), false, b);
    for (const b of ["evaluare", "zonare", "planuri"] as const) assert.equal(isBlockEnabled(b), true, b);
  });
  it("«Apartamente» включены вместе с «Evaluare fiscală»", () => {
    assert.equal(isBlockEnabled("apartamente"), isBlockEnabled("evaluare"));
  });
  it("порядок на экране и в предзагрузке: geodata первым, gislocal после; «Apartamente» не предзагружается", () => {
    assert.deepEqual(displayedBlocks(), ["evaluare", "zonare", "planuri"]);
    assert.deepEqual(prefetchBlocks(), ["evaluare", "zonare", "planuri"]);
    assert.equal(prefetchBlocks().includes("apartamente"), false);
  });
  it("все известные блоки классифицированы (нет блока без решения)", () => {
    for (const b of GEO_BLOCKS) assert.equal(typeof isBlockEnabled(b), "boolean");
  });
  it("runGeoBlock отключённого блока: участок и обработчик не вызываются, reason not_enabled", async () => {
    let parcelCalls = 0;
    let handlerCalls = 0;
    const saved = HANDLERS.sol;
    HANDLERS.sol = async () => {
      handlerCalls++;
      return { status: "ok", cache: "miss", fetchedAt: new Date() };
    };
    try {
      const { res, log } = await runGeoBlock("sol", { parcelKey: "01004210105", uat: "0100", sector: "0100421" } as CadKeys, async () => {
        parcelCalls++;
        return { status: "ok", cache: "miss", fetchedAt: new Date() };
      });
      assert.equal(res.status, "unavailable");
      assert.equal(log.reason, "not_enabled");
      assert.equal(parcelCalls, 0);
      assert.equal(handlerCalls, 0);
    } finally {
      if (saved) HANDLERS.sol = saved;
      else delete HANDLERS.sol;
    }
  });
});
