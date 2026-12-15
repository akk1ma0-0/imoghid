// Порядок флагов на шаге 3 (юрист 1.16): критичное — первым.
// Ярус 0: нет правоустанавливающих документов; 1: блокаторы (interdicții, grevări); 2: прочие RED;
// 3: AMBER; 4: GREEN/информационные. Внутри яруса сохраняется исходный порядок (устойчивая сортировка).
// Группировка по объекту (Schimb) сохраняется: сначала objectIndex, потом ярус.

const TIER0 = new Set(["MISSING_BASIS_DOC", "FUTURE_GOOD_CONTRACT_NO_HANDOVER", "NO_EXTRAS_RBI"]);
const TIER1 = new Set(["VER_INTERDICTII", "ENCUMBRANCE_FOUND"]);

export function flagTier(f: { code: string; severity: string }): number {
  if (TIER0.has(f.code)) return 0;
  if (TIER1.has(f.code)) return 1;
  if (f.severity === "RED") return 2;
  if (f.severity === "GREEN") return 4;
  return 3;
}

export function sortFlags<T extends { code: string; severity: string; objectIndex?: number }>(flags: T[]): T[] {
  return flags
    .map((f, i) => ({ f, i }))
    .sort(
      (a, b) =>
        (a.f.objectIndex ?? 1) - (b.f.objectIndex ?? 1) ||
        flagTier(a.f) - flagTier(b.f) ||
        a.i - b.i,
    )
    .map((x) => x.f);
}
