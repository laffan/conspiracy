// Edge geometry. The node-to-node case is Hush's flowchart "closest"
// routing (flowchart-geometry.ts): connect the pair of facing sides with
// the larger gap, leave and arrive perpendicular to them, stop the line at
// the arrowhead's base. The link case is new: the edge leaves from a
// link's attachment dot on the source's right edge, heading right, and
// enters whichever side of the target faces it.

import type { Bounds } from "./types";

export interface Pt { x: number; y: number }

export interface EdgeGeometry {
  p0: Pt;
  cp1: Pt;
  cp2: Pt;
  /** End of the line — base of the arrowhead. */
  p3: Pt;
  /** Arrowhead tip, just short of the target's side. */
  tip: Pt;
  /** Unit direction the arrow travels as it arrives. */
  dir: Pt;
  /** Which side of the target it enters. */
  side: "left" | "right" | "top" | "bottom";
}

export const ARROW_SIZE = 7;
const TIP_GAP = 4;
/** How far a line runs straight out of its source before turning (Hush's
 *  EXIT_JUT, ×3 because a cubic hugs its first control arm for about a
 *  third of its length). */
const EXIT_ARM = 9;

export function bezier(g: EdgeGeometry, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return {
    x: a * g.p0.x + b * g.cp1.x + c * g.cp2.x + d * g.p3.x,
    y: a * g.p0.y + b * g.cp1.y + c * g.cp2.y + d * g.p3.y,
  };
}

function center(b: Bounds): Pt {
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

function finish(p0: Pt, out: Pt, side: EdgeGeometry["side"], entry: Pt, dir: Pt, outArm: number): EdgeGeometry {
  const tip = { x: entry.x - dir.x * TIP_GAP, y: entry.y - dir.y * TIP_GAP };
  const p3 = { x: tip.x - dir.x * ARROW_SIZE, y: tip.y - dir.y * ARROW_SIZE };
  const span = Math.max(40, (Math.abs(p3.x - p0.x) + Math.abs(p3.y - p0.y)) * 0.45);
  return {
    p0,
    cp1: { x: p0.x + out.x * outArm, y: p0.y + out.y * outArm },
    cp2: { x: p3.x - dir.x * span, y: p3.y - dir.y * span },
    p3, tip, dir, side,
  };
}

/** Node → node: the facing sides with the clearer separation. */
export function boxToBox(a: Bounds, b: Bounds): EdgeGeometry {
  const ac = center(a), bc = center(b);
  const horizGap = bc.x >= ac.x ? b.minX - a.maxX : a.minX - b.maxX;
  const vertGap = bc.y >= ac.y ? b.minY - a.maxY : a.minY - b.maxY;
  if (horizGap >= vertGap) {
    const right = bc.x >= ac.x;
    const dir = { x: right ? 1 : -1, y: 0 };
    const p0 = { x: right ? a.maxX : a.minX, y: ac.y };
    const entry = { x: right ? b.minX : b.maxX, y: bc.y };
    return finish(p0, dir, right ? "left" : "right", entry, dir, EXIT_ARM);
  }
  const down = bc.y >= ac.y;
  const dir = { x: 0, y: down ? 1 : -1 };
  const p0 = { x: ac.x, y: down ? a.maxY : a.minY };
  const entry = { x: bc.x, y: down ? b.minY : b.maxY };
  return finish(p0, dir, down ? "top" : "bottom", entry, dir, EXIT_ARM);
}

/** Link dot → node. The line always leaves rightward from the dot. */
export function dotToBox(dot: Pt, b: Bounds): EdgeGeometry {
  const out = { x: 1, y: 0 };
  const bc = center(b);
  const arm = (span: number) => Math.max(36, span * 0.45);
  if (b.minX >= dot.x + 24) {
    const dir = { x: 1, y: 0 };
    const entry = { x: b.minX, y: bc.y };
    return finish(dot, out, "left", entry, dir, arm(entry.x - dot.x));
  }
  if (b.maxX <= dot.x - 24 && Math.abs(bc.y - dot.y) < (b.maxY - b.minY) / 2 + 40) {
    // Target sits behind the source on the same row: loop round to its right side.
    const dir = { x: -1, y: 0 };
    const entry = { x: b.maxX, y: bc.y };
    return finish(dot, out, "right", entry, dir, 60);
  }
  const down = bc.y >= dot.y;
  const dir = { x: 0, y: down ? 1 : -1 };
  const entry = { x: bc.x, y: down ? b.minY : b.maxY };
  return finish(dot, out, down ? "top" : "bottom", entry, dir, arm(Math.abs(entry.y - dot.y)));
}

/** Slide an arrow's arriving end along the side it enters. */
export function offsetEnd(g: EdgeGeometry, d: number): EdgeGeometry {
  if (!d) return g;
  const along = g.side === "left" || g.side === "right" ? { x: 0, y: d } : { x: d, y: 0 };
  const mv = (p: Pt) => ({ x: p.x + along.x, y: p.y + along.y });
  return { ...g, cp2: mv(g.cp2), p3: mv(g.p3), tip: mv(g.tip) };
}

export function pathD(g: EdgeGeometry): string {
  const f = (n: number) => Math.round(n * 10) / 10;
  return `M${f(g.p0.x)},${f(g.p0.y)} C${f(g.cp1.x)},${f(g.cp1.y)} ${f(g.cp2.x)},${f(g.cp2.y)} ${f(g.p3.x)},${f(g.p3.y)}`;
}

export function arrowD(g: EdgeGeometry): string {
  const { tip, dir } = g;
  const px = -dir.y, py = dir.x;
  const bx = tip.x - dir.x * ARROW_SIZE, by = tip.y - dir.y * ARROW_SIZE;
  const w = ARROW_SIZE * 0.55;
  const f = (n: number) => Math.round(n * 10) / 10;
  return `M${f(tip.x)},${f(tip.y)} L${f(bx + px * w)},${f(by + py * w)} L${f(bx - px * w)},${f(by - py * w)} Z`;
}
