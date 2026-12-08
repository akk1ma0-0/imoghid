// Геометрия участка (GeoJSON EPSG:4026, [E, N]): внешнее кольцо, точка гарантированно внутри
// полигона и упрощение кольца для CQL (длина URL).

import type { EN } from "@/lib/geo/cad-key";

type Geometry = { type: string; coordinates: unknown };

function ringArea(r: EN[]): number {
  let s = 0;
  for (let i = 0; i < r.length - 1; i++) s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return s / 2;
}

function isPos(v: unknown): v is EN {
  return Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number";
}

// Внешнее кольцо Polygon или самого большого полигона MultiPolygon.
export function outerRing(g: Geometry | null | undefined): EN[] | null {
  if (!g || !Array.isArray(g.coordinates)) return null;
  const polys: unknown[] = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? (g.coordinates as unknown[]) : [];
  let best: EN[] | null = null;
  for (const poly of polys) {
    const ring = Array.isArray(poly) ? poly[0] : null;
    if (!Array.isArray(ring) || ring.length < 4 || !ring.every(isPos)) continue;
    const r = ring.map((p) => [p[0], p[1]] as EN);
    if (!best || Math.abs(ringArea(r)) > Math.abs(ringArea(best))) best = r;
  }
  return best;
}

export function pointInRing(p: EN, r: EN[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function centroid(r: EN[]): EN | null {
  const a = ringArea(r);
  if (Math.abs(a) < 1e-9) return null;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < r.length - 1; i++) {
    const f = r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
    cx += (r[i][0] + r[i + 1][0]) * f;
    cy += (r[i][1] + r[i + 1][1]) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

// Середина самого широкого отрезка горизонтали y внутри кольца (или null).
function scanline(r: EN[], y: number): { p: EN; w: number } | null {
  const xs: number[] = [];
  for (let i = 0; i < r.length - 1; i++) {
    const [x1, y1] = r[i];
    const [x2, y2] = r[i + 1];
    if (y1 > y !== y2 > y) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
  }
  xs.sort((a, b) => a - b);
  let best: { p: EN; w: number } | null = null;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const w = xs[i + 1] - xs[i];
    if (!best || w > best.w) best = { p: [(xs[i] + xs[i + 1]) / 2, y], w };
  }
  return best;
}

// Точка внутри полигона: центроид, если он внутри; иначе — середина самого широкого отрезка среди
// нескольких горизонталей (для вогнутых участков центроид бывает снаружи).
export function interiorPoint(r: EN[]): EN | null {
  if (r.length < 4) return null;
  const c = centroid(r);
  if (c && pointInRing(c, r)) return c;
  const ys = r.map((p) => p[1]);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  let best: { p: EN; w: number } | null = null;
  for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const s = scanline(r, minY + (maxY - minY) * t);
    if (s && (!best || s.w > best.w)) best = s;
  }
  return best && pointInRing(best.p, r) ? best.p : null;
}

// Упрощение для CQL: не больше max вершин (равномерная выборка, кольцо замкнуто).
export function simplifyRing(r: EN[], max = 120): EN[] {
  if (r.length <= max) return r;
  const step = (r.length - 1) / (max - 1);
  const out: EN[] = [];
  for (let i = 0; i < max - 1; i++) out.push(r[Math.round(i * step)]);
  out.push(out[0]);
  return out;
}
