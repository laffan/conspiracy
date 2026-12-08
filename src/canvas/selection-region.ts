// Region → selection hit test, shared by the marquee (select tool) and the
// ink engine's lasso / finger marquee (pen tool). Ported in spirit from
// Hush's selection-region.ts: a shape is caught when its bounds intersect
// the polygon, except ink, which must have a point inside it.

import type { Bounds, Point, Shape } from "./types";
import { getShapeBounds } from "./utils";

export function rectPolygon(a: Point, b: Point): Point[] {
  const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
  return [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
}

export function polygonBounds(poly: Point[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function pointInPolygon(x: number, y: number, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const o = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

export function boundsIntersectPolygon(b: Bounds, poly: Point[], pb: Bounds): boolean {
  if (b.maxX < pb.minX || b.minX > pb.maxX || b.maxY < pb.minY || b.minY > pb.maxY) return false;
  const corners: Point[] = [
    { x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY },
  ];
  if (corners.some((c) => pointInPolygon(c.x, c.y, poly))) return true;
  if (poly.some((p) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY)) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], c = poly[(i + 1) % poly.length];
    for (let k = 0; k < 4; k++) {
      if (segmentsCross(a, c, corners[k], corners[(k + 1) % 4])) return true;
    }
  }
  return false;
}

export function shapeIntersectsPolygon(s: Shape, poly: Point[], pb: Bounds): boolean {
  if (s.type === "draw") {
    const b = getShapeBounds(s);
    if (b.maxX < pb.minX || b.minX > pb.maxX || b.maxY < pb.minY || b.minY > pb.maxY) return false;
    return s.points.some((p) => pointInPolygon(p.x, p.y, poly));
  }
  // An area is only caught when the region covers it entirely, so a
  // marquee swept inside an area selects its contents, not the area.
  if (s.type === "area") {
    const b = getShapeBounds(s);
    return b.minX >= pb.minX && b.maxX <= pb.maxX && b.minY >= pb.minY && b.maxY <= pb.maxY;
  }
  return boundsIntersectPolygon(getShapeBounds(s), poly, pb);
}

export function collectShapesInPolygon(shapes: Shape[], poly: Point[]): Set<string> {
  const out = new Set<string>();
  if (poly.length < 3) return out;
  const pb = polygonBounds(poly);
  for (const s of shapes) if (shapeIntersectsPolygon(s, poly, pb)) out.add(s.id);
  return out;
}

/** Union bounds of a set of shapes, or null when the set is empty. The
 *  ink selection bridge frames non-stroke shapes with it in pen mode. */
export function unionBoundsOf(
  shapes: Shape[], ids: Set<string>, _fontFamily?: string,
  filter?: (s: Shape) => boolean,
): Bounds | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let any = false;
  for (const s of shapes) {
    if (!ids.has(s.id) || s.pocketed) continue;
    if (filter && !filter(s)) continue;
    const b = getShapeBounds(s);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
    any = true;
  }
  return any ? { minX, minY, maxX, maxY } : null;
}
