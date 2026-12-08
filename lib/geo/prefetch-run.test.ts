// Поток предзагрузки (серверная часть): участок один раз, порядок запуска, независимость блоков,
// отмена, отключённые блоки, тайминги без номера. Обработчики и участок подменены — сеть и БД не нужны.
import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";

import type { CadKeys } from "@/lib/geo/cad-key";
import type { CachedOutcome } from "@/lib/geo/cache";
import type { GeoBlockId } from "@/lib/geo/blocks-meta";
import type { Parcel } from "@/lib/geo/parcel";
import { HANDLERS, type BlockHandler } from "@/lib/geo/run";
import { runPrefetch, type PrefetchBlockLine, type PrefetchLine } from "@/lib/geo/prefetch-run";

const keys = { input: "0100421.0105", parcelKey: "01004210105", sector: "0100421", uat: "0100", buildingKey: null, unitKey: null } as CadKeys;
const parcelOk = (): CachedOutcome<Parcel> => ({
  status: "ok",
  cache: "miss",
  fetchedAt: new Date(),
  data: { key: keys.parcelKey, ring: [[0, 0], [1, 0], [1, 1], [0, 0]], point: [0.5, 0.2], landuse: null, property: null, area: null },
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("runPrefetch", () => {
  const saved: Partial<Record<GeoBlockId, BlockHandler>> = {};
  let started: string[] = [];
  const stub = (block: GeoBlockId, ms: number, behave: "ok" | "throw" = "ok"): BlockHandler => async () => {
    started.push(block);
    await wait(ms);
    if (behave === "throw") throw new Error("boom");
    return { status: "ok", data: { block }, cache: "miss", fetchedAt: new Date() };
  };
  before(() => {
    for (const b of ["evaluare", "zonare", "planuri", "sol"] as GeoBlockId[]) saved[b] = HANDLERS[b];
    mock.method(console, "info", () => {});
  });
  after(() => {
    for (const [b, h] of Object.entries(saved) as [GeoBlockId, BlockHandler | undefined][]) {
      if (h) HANDLERS[b] = h;
      else delete HANDLERS[b];
    }
    mock.restoreAll();
  });

  async function collect(opts: Parameters<typeof runPrefetch>[2] = {}) {
    const lines: PrefetchLine[] = [];
    let parcelCalls = 0;
    await runPrefetch(keys, (l) => lines.push(l), {
      getParcelImpl: async () => {
        parcelCalls++;
        return parcelOk();
      },
      ...opts,
    });
    return { lines, parcelCalls, blockLines: lines.filter((l): l is PrefetchBlockLine => "block" in l) };
  }

  it("участок — один запрос на все блоки; запуск geodata → gislocal; строки — по готовности", async () => {
    started = [];
    HANDLERS.evaluare = stub("evaluare", 40);
    HANDLERS.zonare = stub("zonare", 5);
    HANDLERS.planuri = stub("planuri", 20);
    const { blockLines, parcelCalls, lines } = await collect();
    assert.equal(parcelCalls, 1);
    assert.deepEqual(started, ["evaluare", "zonare", "planuri"]);
    assert.deepEqual(blockLines.map((l) => l.block), ["zonare", "planuri", "evaluare"]);
    assert.ok(blockLines.every((l) => l.status === "ok"));
    assert.deepEqual(lines[lines.length - 1], { ...(lines[lines.length - 1] as object), done: true, blocks: 3 });
  });

  it("ошибка одного блока не мешает остальным", async () => {
    started = [];
    HANDLERS.evaluare = stub("evaluare", 5, "throw");
    HANDLERS.zonare = stub("zonare", 5);
    HANDLERS.planuri = stub("planuri", 5);
    const { blockLines } = await collect();
    const by = Object.fromEntries(blockLines.map((l) => [l.block, l.status]));
    assert.deepEqual(by, { evaluare: "unavailable", zonare: "ok", planuri: "ok" });
  });

  it("участка нет в открытых данных → все блоки notFound, обработчики не вызываются", async () => {
    started = [];
    HANDLERS.evaluare = stub("evaluare", 1);
    HANDLERS.zonare = stub("zonare", 1);
    HANDLERS.planuri = stub("planuri", 1);
    const lines: PrefetchLine[] = [];
    await runPrefetch(keys, (l) => lines.push(l), { getParcelImpl: async () => ({ status: "no_data", cache: "miss", fetchedAt: new Date() }) });
    const bl = lines.filter((l): l is PrefetchBlockLine => "block" in l);
    assert.equal(bl.length, 3);
    assert.ok(bl.every((l) => l.status === "no_data" && l.notFound));
    assert.deepEqual(started, []);
  });

  it("отключённые блоки не запускаются, даже если их передать явно", async () => {
    started = [];
    HANDLERS.sol = stub("sol", 1);
    HANDLERS.zonare = stub("zonare", 1);
    const { blockLines } = await collect({ blocks: ["sol", "zonare"] });
    assert.deepEqual(started, ["zonare"]);
    assert.deepEqual(blockLines.map((l) => l.block), ["zonare"]);
  });

  it("отмена: после abort новые строки не отдаются", async () => {
    started = [];
    HANDLERS.evaluare = stub("evaluare", 5);
    HANDLERS.zonare = stub("zonare", 60);
    HANDLERS.planuri = stub("planuri", 60);
    const ac = new AbortController();
    const lines: PrefetchLine[] = [];
    await runPrefetch(
      keys,
      (l) => {
        lines.push(l);
        if ("block" in l && l.block === "evaluare") ac.abort();
      },
      { signal: ac.signal, getParcelImpl: async () => parcelOk() },
    );
    assert.deepEqual(lines.map((l) => ("block" in l ? l.block : "done")), ["evaluare"]);
  });

  it("тайминги в строке блока — только числа и имена хостов, без номера участка", async () => {
    HANDLERS.evaluare = stub("evaluare", 1);
    HANDLERS.zonare = stub("zonare", 1);
    HANDLERS.planuri = stub("planuri", 1);
    const { lines } = await collect();
    const text = lines.map((l) => JSON.stringify(l)).join("\n");
    for (const secret of ["01004210105", "0100421.0105", "0100421"]) assert.equal(text.includes(secret), false, secret);
    const bl = lines.find((l): l is PrefetchBlockLine => "block" in l)!;
    assert.equal(typeof bl.t.total, "number");
    assert.equal(typeof bl.t.parcel, "number");
  });
});
