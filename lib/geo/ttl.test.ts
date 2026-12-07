// Сроки кэша гео-данных: служебные ключи gislocal подняты (слои 7 дней, колонка геометрии 30),
// данные блоков — без изменений (оценка 7 дней: обновляется в течение года). Без сети и БД.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NO_DATA_TTL_DAYS } from "@/lib/geo/cache";
import { EVALUARE_TTL_DAYS } from "@/lib/geo/evaluare";
import { GISLOCAL_GEOMCOL_TTL_DAYS, GISLOCAL_LAYERS_TTL_DAYS } from "@/lib/geo/gislocal";
import { PARCEL_TTL_DAYS } from "@/lib/geo/parcel";
import { PLANURI_TTL_DAYS } from "@/lib/geo/planuri";
import { ZONARE_TTL_DAYS } from "@/lib/geo/zonare";

describe("TTL кэша гео-данных", () => {
  it("служебные ключи gislocal: слои 7 дней, колонка геометрии 30", () => {
    assert.equal(GISLOCAL_LAYERS_TTL_DAYS, 7);
    assert.equal(GISLOCAL_GEOMCOL_TTL_DAYS, 30);
  });
  it("данные блоков не менялись: оценка 7, зонирование 7, PUZ/PUD 7, участок 30; «нет данных» ≤ 1 дня", () => {
    assert.equal(EVALUARE_TTL_DAYS, 7);
    assert.equal(ZONARE_TTL_DAYS, 7);
    assert.equal(PLANURI_TTL_DAYS, 7);
    assert.equal(PARCEL_TTL_DAYS, 30);
    assert.equal(NO_DATA_TTL_DAYS, 1);
  });
});
