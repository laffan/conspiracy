// Make room on drop: nodes a dropped node lands on move out of its way.
//
// Each node it overlaps is pushed away from it along the axis it came
// from: down (or up) when the two overlap mostly one above the other,
// right (or left) when side by side, so that a gap is left between them.
// A pushed node pushes whatever it then overlaps the same way, so a column
// shifts down as one rather than piling up.

import type { Bounds } from "./types";

export interface RoomBox { id: string; b: Bounds }
type Dir = "down" | "up" | "right" | "left";

export const ROOM_GAP = 28;
const MAX_PUSHES = 2000;

function overlaps(a: Bounds, b: Bounds): boolean {
  return a.minX < b.maxX - 1 && b.minX < a.maxX - 1 && a.minY < b.maxY - 1 && b.minY < a.maxY - 1;
}

/** Which way `o` gets out of `p`'s way: away from it, along the axis on
 *  which their centres are further apart for their sizes. */
function chooseDir(p: Bounds, o: Bounds): Dir {
  const pw = p.maxX - p.minX, ph = p.maxY - p.minY;
  const ow = o.maxX - o.minX, oh = o.maxY - o.minY;
  const dx = (o.minX + ow / 2) - (p.minX + pw / 2);
  const dy = (o.minY + oh / 2) - (p.minY + ph / 2);
  const nx = Math.abs(dx) / ((pw + ow) / 2 || 1);
  const ny = Math.abs(dy) / ((ph + oh) / 2 || 1);
  if (ny >= nx) return dy >= 0 ? "down" : "up";
  return dx >= 0 ? "right" : "left";
}

/** How far each of `others` must move so none overlaps `moved` (or one
 *  another, where a push caused it). Only those that move are returned. */
export function makeRoom(moved: Bounds[], others: RoomBox[], gap = ROOM_GAP): Map<string, { dx: number; dy: number }> {
  const pos = new Map(others.map((o) => [o.id, { ...o.b }]));
  const queue: { b: Bounds; dir: Dir | null; self: string | null }[] = moved.map((b) => ({ b, dir: null, self: null }));
  let pushes = 0;
  while (queue.length && pushes < MAX_PUSHES) {
    const p = queue.shift()!;
    for (const o of others) {
      if (o.id === p.self) continue;
      const ob = pos.get(o.id)!;
      if (!overlaps(p.b, ob)) continue;
      const dir = p.dir ?? chooseDir(p.b, ob);
      let dx = 0, dy = 0;
      if (dir === "down") dy = p.b.maxY + gap - ob.minY;
      else if (dir === "up") dy = p.b.minY - gap - ob.maxY;
      else if (dir === "right") dx = p.b.maxX + gap - ob.minX;
      else dx = p.b.minX - gap - ob.maxX;
      if (!dx && !dy) continue;
      const nb = { minX: ob.minX + dx, minY: ob.minY + dy, maxX: ob.maxX + dx, maxY: ob.maxY + dy };
      pos.set(o.id, nb);
      queue.push({ b: nb, dir, self: o.id });
      pushes++;
    }
  }
  const out = new Map<string, { dx: number; dy: number }>();
  for (const o of others) {
    const nb = pos.get(o.id)!;
    const dx = Math.round(nb.minX - o.b.minX), dy = Math.round(nb.minY - o.b.minY);
    if (dx || dy) out.set(o.id, { dx, dy });
  }
  return out;
}
