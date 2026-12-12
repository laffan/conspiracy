// Edge geometry. The node-to-node case is Hush's flowchart "closest"
// routing (flowchart-geometry.ts): connect the pair of facing sides with
// the larger gap, leave and arrive perpendicular to them. Both ends sit on
// the boxes' borders, where the departure and arrival dots are drawn. The link case is new: the edge leaves from a
// link's attachment dot on the source's right edge, heading right, and
// enters whichever side of the target faces it.

import type { Bounds } from "./types";

export interface Pt { x: number; y: number }

export interface EdgeGeometry {
  p0: Pt;
  cp1: Pt;
  cp2: Pt;
  /** End of the line: the arrival point on the target's border. */
  p3: Pt;
  /** Same as p3 (kept for callers that place things at the arrival). */
  tip: Pt;
  /** Unit direction the line travels as it arrives. */
  dir: Pt;
  /** Which side of the target it enters. */
  side: "left" | "right" | "top" | "bottom";
}

/** Radius of the departure and arrival dots. */
export const END_DOT_R = 4.5;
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
  const tip = { ...entry };
  const p3 = { ...entry };
  let span = Math.max(40, (Math.abs(p3.x - p0.x) + Math.abs(p3.y - p0.y)) * 0.45);
  // Leaving and arriving the same way (out of one node's right side into
  // the next one's left): a far rise or fall lengthens the arriving arm,
  // and past a point the curve doubles back on itself. Keep the arm short
  // enough that the line always moves forwards along `dir`. (The curve's
  // progress along dir has Bernstein coefficients a, d − span − a, span;
  // it never goes backwards while d − span − a ≥ −√(a·span).)
  const d = (p3.x - p0.x) * dir.x + (p3.y - p0.y) * dir.y;
  if (out.x * dir.x + out.y * dir.y > 0.99 && d > 0) {
    const a = Math.min(outArm, d);
    const u = (Math.sqrt(a) + Math.sqrt(Math.max(0, 4 * d - 3 * a))) / 2;
    span = Math.min(span, Math.max(d * 0.5, 0.85 * u * u));
  }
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

/** Slide an edge's arriving end along the side it enters. */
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

/** A dot centred on `p`, as an SVG path (departure and arrival dots). */
export function dotD(p: Pt, r = END_DOT_R): string {
  const f = (n: number) => Math.round(n * 10) / 10;
  return `M${f(p.x - r)},${f(p.y)} a${r},${r} 0 1,0 ${r * 2},0 a${r},${r} 0 1,0 ${-r * 2},0 Z`;
}
