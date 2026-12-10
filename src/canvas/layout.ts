// Layout for lineage graphs.
//
// `layeredLayout` is a child-first tidy tree laid on its side:
// - Columns are generations: a node's column is its distance from the
//   roots, and columns run left → right.
// - Each node keeps the parent that reached it first (the others stay as
//   extra connections) and its children are ordered by the link row their
//   connection leaves from, so the tree's own connections never cross.
// - Subtrees are laid out before their parents. A child is placed with its
//   middle level with the link row it hangs from, so a lone child's
//   connection is straight. Siblings that would overlap are pushed apart
//   only as far as their outlines require, column by column, and the group
//   is then centred on the rows it hangs from, so a fan is symmetric.
// - A parent therefore gets as much room as its descendants need, and the
//   gap between two families is wider than the gap between siblings.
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

export interface LayoutEdge {
  from: string;
  to: string;
  /** Where the connection leaves its source, measured from the source's
   *  top (its link row); the source's middle when unknown. */
  sy?: number;
}

export interface LayoutOptions {
  gapX?: number;
  /** Between siblings. */
  gapY?: number;
  /** Between nodes of different families in the same column. */
  familyGap?: number;
  /** Preferred roots; otherwise nodes with no incoming edge. */
  roots?: string[];
}

/** A subtree's outline: for each column, the top and bottom of what it
 *  holds there, relative to the subtree root's top. */
type Contour = Map<number, { top: number; bottom: number }>;

export function layeredLayout(
  nodes: LayoutInput[],
  edges: LayoutEdge[],
  opts: LayoutOptions = {},
): Map<string, Point> {
  const gapX = opts.gapX ?? 260;
  const gapY = opts.gapY ?? 36;
  const familyGap = opts.familyGap ?? gapY + 40;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  const out = new Map<string, Point>();
  if (nodes.length === 0) return out;

  const succ = new Map<string, LayoutEdge[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) { succ.set(n.id, []); indeg.set(n.id, 0); }
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    succ.get(e.from)!.push(e);
    indeg.set(e.to, indeg.get(e.to)! + 1);
  }
  const port = (e: LayoutEdge) => e.sy ?? byId.get(e.from)!.h / 2;
  // Children in the order their connections leave the parent.
  for (const list of succ.values()) list.sort((a, b) => port(a) - port(b) || order.get(a.to)! - order.get(b.to)!);

  // Generations and the spanning tree, breadth first from the roots.
  const layer = new Map<string, number>();
  const kids = new Map<string, LayoutEdge[]>();
  let roots = (opts.roots ?? []).filter((id) => byId.has(id));
  if (roots.length === 0) roots = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  if (roots.length === 0) roots = [nodes[0].id];
  const treeRoots: string[] = [];
  const bfs = (start: string) => {
    if (layer.has(start)) return;
    layer.set(start, 0);
    treeRoots.push(start);
    const q = [start];
    while (q.length) {
      const id = q.shift()!;
      const mine: LayoutEdge[] = [];
      for (const e of succ.get(id)!) {
        if (layer.has(e.to)) continue;
        layer.set(e.to, layer.get(id)! + 1);
        mine.push(e);
        q.push(e.to);
      }
      kids.set(id, mine);
    }
  };
  for (const r of roots) bfs(r);
  for (const n of nodes) bfs(n.id);

  // Bottom-up: each subtree's relative positions (tops, relative to its
  // root's top) and outline.
  const rel = new Map<string, Map<string, number>>();
  const contourOf = new Map<string, Contour>();
  const merge = (into: Contour, c: Contour, dy: number) => {
    for (const [l, r] of c) {
      const cur = into.get(l);
      const top = r.top + dy, bottom = r.bottom + dy;
      into.set(l, cur ? { top: Math.min(cur.top, top), bottom: Math.max(cur.bottom, bottom) } : { top, bottom });
    }
  };
  /** Least shift of `lower` so it clears `upper` in every shared column. */
  const clearance = (upper: Contour, lower: Contour, siblingLayer: number) => {
    let need = -Infinity;
    for (const [l, r] of lower) {
      const u = upper.get(l);
      if (!u) continue;
      need = Math.max(need, u.bottom + (l === siblingLayer ? gapY : familyGap) - r.top);
    }
    return need;
  };
  const visit = (id: string) => {
    const n = byId.get(id)!;
    const l = layer.get(id)!;
    const positions = new Map<string, number>([[id, 0]]);
    const contour: Contour = new Map([[l, { top: 0, bottom: n.h }]]);
    const children = kids.get(id) ?? [];
    for (const e of children) visit(e.to);
    if (children.length) {
      // Ideal offsets: each child's middle level with its port.
      const ideal = children.map((e) => port(e) - byId.get(e.to)!.h / 2);
      const placed: number[] = [];
      const block: Contour = new Map();
      children.forEach((e, i) => {
        const c = contourOf.get(e.to)!;
        let dy = ideal[i];
        if (i > 0) dy = Math.max(dy, clearance(block, c, l + 1));
        placed.push(dy);
        merge(block, c, dy);
      });
      // Centre the family on its ports: undo the mean push.
      const shift = placed.reduce((s, dy, i) => s + (ideal[i] - dy), 0) / placed.length;
      children.forEach((e, i) => {
        const dy = placed[i] + shift;
        for (const [k, v] of rel.get(e.to)!) positions.set(k, v + dy);
        merge(contour, contourOf.get(e.to)!, dy);
      });
    }
    rel.set(id, positions);
    contourOf.set(id, contour);
  };
  for (const r of treeRoots) visit(r);

  // Separate trees stack down the page, each clear of the one above.
  const y = new Map<string, number>();
  const all: Contour = new Map();
  let first = true;
  for (const r of treeRoots) {
    const c = contourOf.get(r)!;
    const dy = first ? 0 : clearance(all, c, -1);
    first = false;
    for (const [k, v] of rel.get(r)!) y.set(k, v + (Number.isFinite(dy) ? dy : 0));
    merge(all, c, Number.isFinite(dy) ? dy : 0);
  }

  // x by column: each as wide as its widest node.
  const width: number[] = [];
  for (const n of nodes) {
    const l = layer.get(n.id)!;
    width[l] = Math.max(width[l] ?? 0, n.w);
  }
  const colX: number[] = [];
  let x = 0;
  for (let l = 0; l < width.length; l++) {
    colX[l] = x;
    x += (width[l] ?? 0) + gapX;
  }

  for (const n of nodes) out.set(n.id, { x: colX[layer.get(n.id)!], y: y.get(n.id)! });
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
