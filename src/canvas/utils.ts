// Geometry helpers. Camera math, bounds, align and distribute follow
// Hush's notebook/utils.ts; the difference is that box shapes here are
// DOM elements, so their heights come from a measured-size cache that the
// node layer keeps up to date, not from canvas text metrics.

import type { BoxShape, Bounds, Camera, Point, Shape } from "./types";
import { DEFAULT_NODE_WIDTH } from "./types";

let nextId = 0;
export function generateId(prefix = "s"): string {
  return `${prefix}_${Date.now().toString(36)}_${(nextId++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// screen = (camera.x, camera.y) + R(rotation) · (zoom · world)
export function screenToCanvas(screenPoint: Point, camera: Camera): Point {
  const sx = screenPoint.x - camera.x;
  const sy = screenPoint.y - camera.y;
  const rot = camera.rotation || 0;
  if (!rot) return { x: sx / camera.zoom, y: sy / camera.zoom };
  const cos = Math.cos(rot), sin = Math.sin(rot);
  return { x: (sx * cos + sy * sin) / camera.zoom, y: (-sx * sin + sy * cos) / camera.zoom };
}

export function canvasToScreen(canvasPoint: Point, camera: Camera): Point {
  const zx = canvasPoint.x * camera.zoom;
  const zy = canvasPoint.y * camera.zoom;
  const rot = camera.rotation || 0;
  if (!rot) return { x: zx + camera.x, y: zy + camera.y };
  const cos = Math.cos(rot), sin = Math.sin(rot);
  return { x: zx * cos - zy * sin + camera.x, y: zx * sin + zy * cos + camera.y };
}

// ---------- measured sizes ----------

/** Last measured CSS-px size of each DOM shape (unscaled world units).
 *  Written by the node layer's ResizeObserver; read by bounds, layout,
 *  edges and the minimap. Derived data — never saved, never undone. */
const measured = new Map<string, { w: number; h: number }>();
const sizeListeners = new Set<() => void>();

export function setMeasuredSize(id: string, w: number, h: number): boolean {
  const prev = measured.get(id);
  if (prev && Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5) return false;
  measured.set(id, { w, h });
  return true;
}
export function getMeasuredSize(id: string): { w: number; h: number } | undefined {
  return measured.get(id);
}
export function forgetMeasuredSize(id: string): void { measured.delete(id); }
export function onMeasuredSizesChanged(fn: () => void): () => void {
  sizeListeners.add(fn);
  return () => sizeListeners.delete(fn);
}
export function emitMeasuredSizesChanged(): void {
  for (const fn of sizeListeners) fn();
}

/** Best estimate of a box shape's size before it has been measured. */
function estimatedSize(s: BoxShape): { w: number; h: number } {
  switch (s.type) {
    case "node": {
      const w = s.width || DEFAULT_NODE_WIDTH;
      const summaryLines = Math.ceil((s.summary?.length || 0) / Math.max(20, w / 7.5));
      return { w, h: 46 + summaryLines * 18 + s.links.length * 24 + (s.image ? 120 : 0) };
    }
    case "note": {
      const lines = (s.text || " ").split("\n");
      const longest = Math.max(...lines.map((l) => l.length));
      const w = s.width ?? Math.min(320, Math.max(60, longest * 8 + 16));
      return { w, h: Math.max(28, lines.length * 21 + 10) };
    }
    case "area":
    case "image":
      return { w: s.width, h: s.height };
  }
}

export function boxSize(s: BoxShape): { w: number; h: number } {
  if (s.type === "area" || s.type === "image") return { w: s.width, h: s.height };
  const m = measured.get(s.id);
  if (m) return m;
  return estimatedSize(s);
}

export function getPointsBounds(points: Point[]): Bounds {
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function getShapeBounds(s: Shape): Bounds {
  if (s.type === "draw") {
    const b = getPointsBounds(s.points);
    const r = s.size;
    return { minX: b.minX - r, minY: b.minY - r, maxX: b.maxX + r, maxY: b.maxY + r };
  }
  const { w, h } = boxSize(s);
  return { minX: s.position.x, minY: s.position.y, maxX: s.position.x + w, maxY: s.position.y + h };
}

export function unionBounds(list: Bounds[]): Bounds | null {
  if (list.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of list) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

export function boundsContain(outer: Bounds, inner: Bounds): boolean {
  return inner.minX >= outer.minX && inner.maxX <= outer.maxX
    && inner.minY >= outer.minY && inner.maxY <= outer.maxY;
}

export function pointInBounds(p: Point, b: Bounds, pad = 0): boolean {
  return p.x >= b.minX - pad && p.x <= b.maxX + pad && p.y >= b.minY - pad && p.y <= b.maxY + pad;
}

/** Translate a shape by (dx, dy), returning a new object. */
export function moveShape<S extends Shape>(s: S, dx: number, dy: number): S {
  if (!dx && !dy) return s;
  if (s.type === "draw") {
    return { ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) };
  }
  return { ...s, position: { x: s.position.x + dx, y: s.position.y + dy } };
}

// ---------- align / distribute (Hush's units-by-group logic) ----------

export type AlignDirection = "left" | "center" | "right" | "top" | "middle" | "bottom";

interface Unit { ids: string[]; bounds: Bounds }

function unitsOf(shapes: Shape[]): Unit[] {
  const units: Unit[] = [];
  const groups = new Map<string, Shape[]>();
  for (const s of shapes) {
    if (s.groupId) {
      const arr = groups.get(s.groupId) ?? [];
      arr.push(s);
      groups.set(s.groupId, arr);
    } else {
      units.push({ ids: [s.id], bounds: getShapeBounds(s) });
    }
  }
  for (const members of groups.values()) {
    units.push({ ids: members.map((m) => m.id), bounds: unionBounds(members.map(getShapeBounds))! });
  }
  return units;
}

/** Offsets per shape id that align the given shapes. */
export function alignDeltas(shapes: Shape[], dir: AlignDirection): Map<string, Point> {
  const out = new Map<string, Point>();
  const units = unitsOf(shapes);
  if (units.length < 2) return out;
  const bs = units.map((u) => u.bounds);
  const minX = Math.min(...bs.map((b) => b.minX)), maxX = Math.max(...bs.map((b) => b.maxX));
  const minY = Math.min(...bs.map((b) => b.minY)), maxY = Math.max(...bs.map((b) => b.maxY));
  for (const u of units) {
    const b = u.bounds;
    let dx = 0, dy = 0;
    switch (dir) {
      case "left": dx = minX - b.minX; break;
      case "right": dx = maxX - b.maxX; break;
      case "center": dx = (minX + maxX) / 2 - (b.minX + b.maxX) / 2; break;
      case "top": dy = minY - b.minY; break;
      case "bottom": dy = maxY - b.maxY; break;
      case "middle": dy = (minY + maxY) / 2 - (b.minY + b.maxY) / 2; break;
    }
    for (const id of u.ids) out.set(id, { x: dx, y: dy });
  }
  return out;
}

/** Offsets per shape id that space the shapes evenly along an axis. */
export function distributeDeltas(shapes: Shape[], axis: "horizontal" | "vertical"): Map<string, Point> {
  const out = new Map<string, Point>();
  const units = unitsOf(shapes);
  if (units.length < 3) return out;
  const horiz = axis === "horizontal";
  const lo = (b: Bounds) => (horiz ? b.minX : b.minY);
  const hi = (b: Bounds) => (horiz ? b.maxX : b.maxY);
  units.sort((a, b) => lo(a.bounds) - lo(b.bounds));
  const span = hi(units[units.length - 1].bounds) - lo(units[0].bounds);
  const sizes = units.reduce((sum, u) => sum + hi(u.bounds) - lo(u.bounds), 0);
  const gap = (span - sizes) / (units.length - 1);
  let at = lo(units[0].bounds);
  for (const u of units) {
    const d = at - lo(u.bounds);
    for (const id of u.ids) out.set(id, horiz ? { x: d, y: 0 } : { x: 0, y: d });
    at += hi(u.bounds) - lo(u.bounds) + gap;
  }
  return out;
}
