// Layout for lineage graphs.
//
// `layeredLayout` is a small Sugiyama-style pass: each node's layer is its
// distance from the roots, layers run left → right, nodes within a layer
// are ordered by the average position of their parents (to cut crossings)
// and then pulled toward their parents' height with overlaps pushed apart.
// A lineage is a DAG, so a node with two parents sits between them.
//
// `placeColumn` puts freshly generated nodes in a column beside their
// source, nudged clear of anything already on the board.

import type { Bounds, Point } from "./types";
import { boundsOverlap } from "./utils";

export interface LayoutInput {
  id: string;
  w: number;
  h: number;
}

export interface LayoutOptions {
  gapX?: number;
  gapY?: number;
  /** Preferred roots; otherwise nodes with no incoming edge. */
  roots?: string[];
}

export function layeredLayout(
  nodes: LayoutInput[],
  edges: { from: string; to: string }[],
  opts: LayoutOptions = {},
): Map<string, Point> {
  const gapX = opts.gapX ?? 260;
  const gapY = opts.gapY ?? 36;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Point>();
  if (nodes.length === 0) return out;

  const succ = new Map<string, string[]>();
  const pred = new Map<string, string[]>();
  for (const n of nodes) { succ.set(n.id, []); pred.set(n.id, []); }
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    succ.get(e.from)!.push(e.to);
    pred.get(e.to)!.push(e.from);
  }

  // Layers by BFS distance from the roots; anything unreachable starts a
  // new root of its own.
  const layer = new Map<string, number>();
  let roots = (opts.roots ?? []).filter((id) => byId.has(id));
  if (roots.length === 0) roots = nodes.filter((n) => pred.get(n.id)!.length === 0).map((n) => n.id);
  if (roots.length === 0) roots = [nodes[0].id];
  const bfs = (starts: string[]) => {
    const q = [...starts];
    for (const r of starts) if (!layer.has(r)) layer.set(r, 0);
    while (q.length) {
      const id = q.shift()!;
      const l = layer.get(id)!;
      for (const c of succ.get(id)!) {
        if (!layer.has(c)) { layer.set(c, l + 1); q.push(c); }
      }
    }
  };
  bfs(roots);
  for (const n of nodes) if (!layer.has(n.id)) bfs([n.id]);

  const layers: string[][] = [];
  for (const n of nodes) {
    const l = layer.get(n.id)!;
    (layers[l] ??= []).push(n.id);
  }

  // Crossing reduction: order by parents' barycenter, a few sweeps.
  const index = new Map<string, number>();
  layers.forEach((ids) => ids.forEach((id, i) => index.set(id, i)));
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let l = 1; l < layers.length; l++) {
      const ids = layers[l];
      if (!ids) continue;
      const bary = (id: string) => {
        const ps = pred.get(id)!.filter((p) => (layer.get(p) ?? 0) < l);
        if (ps.length === 0) return index.get(id)!;
        return ps.reduce((s, p) => s + index.get(p)!, 0) / ps.length;
      };
      ids.sort((a, b) => bary(a) - bary(b));
      ids.forEach((id, i) => index.set(id, i));
    }
  }

  // x by layer: each column as wide as its widest node.
  let x = 0;
  const colX: number[] = [];
  for (let l = 0; l < layers.length; l++) {
    colX[l] = x;
    const ids = layers[l] ?? [];
    x += Math.max(0, ...ids.map((id) => byId.get(id)!.w)) + gapX;
  }

  // y: first layer stacked and centred on 0; later layers pulled toward
  // their parents' centres, then de-overlapped.
  const cy = new Map<string, number>();
  const stack = (ids: string[], desired: Map<string, number>) => {
    // Pack in order, each at its desired centre or just below the previous.
    const placed: { id: string; top: number; h: number }[] = [];
    let cursor = -Infinity;
    for (const id of ids) {
      const h = byId.get(id)!.h;
      const top = Math.max(desired.get(id)! - h / 2, cursor);
      placed.push({ id, top, h });
      cursor = top + h + gapY;
    }
    // Shift the block so its mean displacement is zero.
    const shift = placed.reduce((s, p) => s + (desired.get(p.id)! - (p.top + p.h / 2)), 0) / Math.max(1, placed.length);
    for (const p of placed) cy.set(p.id, p.top + p.h / 2 + shift);
  };
  for (let l = 0; l < layers.length; l++) {
    const ids = layers[l] ?? [];
    const desired = new Map<string, number>();
    if (l === 0) {
      const total = ids.reduce((s, id) => s + byId.get(id)!.h, 0) + gapY * Math.max(0, ids.length - 1);
      let top = -total / 2;
      for (const id of ids) {
        const h = byId.get(id)!.h;
        desired.set(id, top + h / 2);
        top += h + gapY;
      }
    } else {
      let fallback = 0;
      for (const id of ids) {
        const ps = pred.get(id)!.filter((p) => cy.has(p));
        const v = ps.length ? ps.reduce((s, p) => s + cy.get(p)!, 0) / ps.length : fallback;
        desired.set(id, v);
        fallback = v + byId.get(id)!.h + gapY;
      }
    }
    stack(ids, desired);
  }

  for (const n of nodes) {
    const l = layer.get(n.id)!;
    out.set(n.id, { x: colX[l], y: cy.get(n.id)! - n.h / 2 });
  }
  return out;
}

/** Top-left positions for a column of new boxes to the right of `source`,
 *  as near `anchorY` as possible without overlapping `obstacles`. The
 *  nearest column is preferred; a column further right is used when the
 *  nearest free slot in it would be far above or below the anchor. */
export function placeColumn(
  source: Bounds, anchorY: number, sizes: { w: number; h: number }[],
  obstacles: Bounds[], gapX = 240, gapY = 28,
): Point[] {
  const total = sizes.reduce((s, z) => s + z.h, 0) + gapY * Math.max(0, sizes.length - 1);
  const width = Math.max(...sizes.map((z) => z.w));
  const start = anchorY - total / 2;
  const clear = (x: number, top: number) => {
    const col: Bounds = { minX: x - 12, minY: top - 12, maxX: x + width + 12, maxY: top + total + 12 };
    return !obstacles.some((o) => boundsOverlap(o, col));
  };
  let best: { x: number; top: number; cost: number } | null = null;
  for (let k = 0; k < 5; k++) {
    const x = source.maxX + gapX + k * (width + gapX * 0.5);
    // Each further column costs about as much as moving 2.5 rows away.
    const colCost = k * 260;
    if (best && colCost >= best.cost) break;
    for (let i = 0; i < 120; i++) {
      const offset = Math.ceil(i / 2) * 20 * (i % 2 === 0 ? 1 : -1);
      const cost = colCost + Math.abs(offset);
      if (best && cost >= best.cost) break;
      if (clear(x, start + offset)) {
        best = { x, top: start + offset, cost };
        break;
      }
    }
  }
  const pick = best ?? { x: source.maxX + gapX, top: start };
  const out: Point[] = [];
  let y = pick.top;
  for (const z of sizes) {
    out.push({ x: pick.x, y });
    y += z.h + gapY;
  }
  return out;
}
