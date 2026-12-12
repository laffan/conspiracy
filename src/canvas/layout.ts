// Layout for lineage graphs. The app decides where every lineage node
// goes; `arrange` works out all of their places at once.
//
// Maps:
// - The graph is split into maps: trees grown breadth first from the
//   nodes a graph was built from, then from nodes nothing points to, then
//   from whatever is left (cycles). A node with several parents belongs to
//   the first that reaches it; its other connections are drawn as they fall.
// - A map's root stays where it is (the user moves maps by their roots).
//   Everything hanging from it is placed by the layout.
//
// Within a map (a child-first tidy tree laid on its side):
// - Columns are generations, each as wide as its widest node. The gap
//   after a column grows with how far its connections have to travel up
//   or down (a node with many children fans out widely), so the curves
//   keep running forwards instead of doubling back. The gap is worked out
//   from the nodes at rest, so opening one never moves the columns.
// - Children are ordered by the link row their connection leaves from,
//   then by the order of the connections, so the map's own connections
//   never cross.
// - Subtrees are laid out before their parents. A child's middle is level
//   with the link row it hangs from, so a lone child's connection is
//   straight. Siblings that would overlap are pushed apart only as far as
//   their outlines require, column by column, and the family is then
//   centred on its rows.
// - A node has two heights. `h` is its height at rest; alignment and the
//   centring above use it. `hx` is what it shows now: a selected node
//   opens its chat and actions, a busy one a status line. That extra
//   height is made room for below the node, by pushing what comes after
//   it further down, so neither it nor anything above it moves.
//
// Between maps: maps that would come closer than `mapGap` are pushed
// apart. Pinned maps (one the user just dropped) stay put; then maps
// whose layout changed; then the rest, top to bottom; maps made only of
// new nodes give way to everything.

import type { Bounds, Point } from "./types";

export interface LayoutNode {
  id: string;
  w: number;
  /** Height at rest. */
  h: number;
  /** Height as shown now (≥ h). */
  hx?: number;
  /** Where it is now: a map's root keeps this place. */
  x: number;
  y: number;
  /** The node a graph was built from: maps grow from these first. */
  root?: boolean;
}

export interface LayoutEdge {
  id: string;
  from: string;
  to: string;
  /** Where the connection leaves its source, from the source's top. */
  sy?: number;
}

export interface LayoutOptions {
  /** Between columns. */
  gapX?: number;
  /** Between siblings. */
  gapY?: number;
  /** Between nodes of different families in the same column. */
  familyGap?: number;
  /** Between separate maps. */
  mapGap?: number;
  /** Maps (any of their nodes' ids) that keep their place, first first. */
  pinned?: string[];
  /** Nodes that were not on the board last time. */
  fresh?: Set<string>;
}

export interface Arrangement {
  /** Top-left of every node. */
  pos: Map<string, Point>;
  /** The root of each node's map. */
  rootOf: Map<string, string>;
  /** The connection each node hangs from in its map (none for roots). */
  parentEdge: Map<string, string>;
  /** Each node's children in its map, in order. */
  children: Map<string, string[]>;
}

/** The least room the layout ever leaves between two nodes. */
export const MIN_GAP = 15;

export const LAYOUT_DEFAULTS = { gapX: 260, gapY: 36, familyGap: 76, mapGap: 56 };

/** A subtree's outline: for each column, the top and bottom of what it
 *  holds there, relative to the subtree root's top. */
type Contour = Map<number, { top: number; bottom: number }>;

type Dir = "down" | "up" | "right" | "left";

export function arrange(nodes: LayoutNode[], edges: LayoutEdge[], opts: LayoutOptions = {}): Arrangement {
  const gapX = opts.gapX ?? LAYOUT_DEFAULTS.gapX;
  const gapY = Math.max(MIN_GAP, opts.gapY ?? LAYOUT_DEFAULTS.gapY);
  const familyGap = Math.max(gapY, opts.familyGap ?? LAYOUT_DEFAULTS.familyGap);
  const mapGap = Math.max(MIN_GAP, opts.mapGap ?? LAYOUT_DEFAULTS.mapGap);
  const fresh = opts.fresh ?? new Set<string>();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rank = new Map(edges.map((e, i) => [e.id, i]));
  const result: Arrangement = { pos: new Map(), rootOf: new Map(), parentEdge: new Map(), children: new Map() };
  if (nodes.length === 0) return result;

  const succ = new Map<string, LayoutEdge[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) { succ.set(n.id, []); indeg.set(n.id, 0); }
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    succ.get(e.from)!.push(e);
    indeg.set(e.to, indeg.get(e.to)! + 1);
  }
  const port = (e: LayoutEdge) => e.sy ?? byId.get(e.from)!.h / 2;
  for (const list of succ.values()) list.sort((a, b) => port(a) - port(b) || rank.get(a.id)! - rank.get(b.id)!);

  // ---------- maps: breadth-first trees ----------

  const layer = new Map<string, number>();
  const kids = new Map<string, LayoutEdge[]>();
  const roots: string[] = [];
  const grow = (start: string) => {
    if (layer.has(start)) return;
    layer.set(start, 0);
    result.rootOf.set(start, start);
    roots.push(start);
    const q = [start];
    while (q.length) {
      const id = q.shift()!;
      const mine: LayoutEdge[] = [];
      for (const e of succ.get(id)!) {
        if (layer.has(e.to)) continue;
        layer.set(e.to, layer.get(id)! + 1);
        result.rootOf.set(e.to, start);
        result.parentEdge.set(e.to, e.id);
        mine.push(e);
        q.push(e.to);
      }
      kids.set(id, mine);
      result.children.set(id, mine.map((e) => e.to));
    }
  };
  for (const n of nodes) if (n.root) grow(n.id);
  for (const n of nodes) if (indeg.get(n.id) === 0) grow(n.id);
  for (const n of nodes) grow(n.id);

  // ---------- within a map: subtrees, bottom up ----------

  const rel = new Map<string, Map<string, number>>();
  /** As `rel`, with every node at rest (no room made for open ones). */
  const relRest = new Map<string, Map<string, number>>();
  const restOutline = new Map<string, Contour>();
  const shownOutline = new Map<string, Contour>();
  const merge = (into: Contour, c: Contour, dy: number) => {
    for (const [l, r] of c) {
      const cur = into.get(l);
      const top = r.top + dy, bottom = r.bottom + dy;
      into.set(l, cur ? { top: Math.min(cur.top, top), bottom: Math.max(cur.bottom, bottom) } : { top, bottom });
    }
  };
  /** Least offset of `lower` that clears `upper` in every shared column. */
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
    const restPositions = new Map<string, number>([[id, 0]]);
    const rest: Contour = new Map([[l, { top: 0, bottom: n.h }]]);
    const shown: Contour = new Map([[l, { top: 0, bottom: Math.max(n.h, n.hx ?? n.h) }]]);
    const children = kids.get(id) ?? [];
    for (const e of children) visit(e.to);
    if (children.length) {
      // At rest: each child's middle level with its row, pushed apart
      // where outlines meet, then the family centred on its rows.
      const ideal = children.map((e) => port(e) - byId.get(e.to)!.h / 2);
      const atRest: number[] = [];
      const restBlock: Contour = new Map();
      children.forEach((e, i) => {
        const c = restOutline.get(e.to)!;
        const dy = i > 0 ? Math.max(ideal[i], clearance(restBlock, c, l + 1)) : ideal[i];
        atRest.push(dy);
        merge(restBlock, c, dy);
      });
      const shift = atRest.reduce((s, dy, i) => s + (ideal[i] - dy), 0) / atRest.length;
      // As shown: room for open nodes, made only by pushing later ones
      // further down.
      const placed: number[] = [];
      const shownBlock: Contour = new Map();
      children.forEach((e, i) => {
        const c = shownOutline.get(e.to)!;
        const dy = i > 0 ? Math.max(atRest[i], clearance(shownBlock, c, l + 1)) : atRest[i];
        placed.push(dy);
        merge(shownBlock, c, dy);
      });
      children.forEach((e, i) => {
        for (const [k, v] of rel.get(e.to)!) positions.set(k, v + placed[i] + shift);
        for (const [k, v] of relRest.get(e.to)!) restPositions.set(k, v + atRest[i] + shift);
        merge(rest, restOutline.get(e.to)!, atRest[i] + shift);
        merge(shown, shownOutline.get(e.to)!, placed[i] + shift);
      });
    }
    rel.set(id, positions);
    relRest.set(id, restPositions);
    restOutline.set(id, rest);
    shownOutline.set(id, shown);
  };

  // Columns per map, each as wide as its widest node, and further apart
  // where the connections between them travel far up or down.
  const members = new Map<string, string[]>(roots.map((r) => [r, []]));
  for (const n of nodes) members.get(result.rootOf.get(n.id)!)!.push(n.id);
  for (const r of roots) {
    visit(r);
    const width: number[] = [];
    const spread: number[] = [];
    const atRest = relRest.get(r)!;
    for (const id of members.get(r)!) {
      const l = layer.get(id)!;
      width[l] = Math.max(width[l] ?? 0, byId.get(id)!.w);
      for (const e of kids.get(id) ?? []) {
        const rise = Math.abs(atRest.get(e.to)! + byId.get(e.to)!.h / 2 - (atRest.get(id)! + port(e)));
        spread[l] = Math.max(spread[l] ?? 0, rise);
      }
    }
    const colX: number[] = [];
    let x = 0;
    for (let l = 0; l < width.length; l++) {
      colX[l] = x;
      x += (width[l] ?? 0) + gapX + extraGap(spread[l] ?? 0, gapX);
    }
    const a = byId.get(r)!;
    for (const [id, dy] of rel.get(r)!) result.pos.set(id, { x: a.x + colX[layer.get(id)!], y: a.y + dy });
  }

  // ---------- between maps ----------

  interface MapUnit { root: string; ids: string[]; dx: number; dy: number; changed: boolean; fresh: boolean }
  const units = roots.map((r): MapUnit => {
    const ids = members.get(r)!;
    const moved = (id: string) => {
      const p = result.pos.get(id)!, n = byId.get(id)!;
      return Math.abs(p.x - n.x) > 0.5 || Math.abs(p.y - n.y) > 0.5;
    };
    return {
      root: r, ids, dx: 0, dy: 0,
      changed: ids.some((id) => fresh.has(id) || moved(id)),
      fresh: ids.every((id) => fresh.has(id)),
    };
  });
  if (units.length > 1) {
    const pinned = new Map<string, number>();
    for (const id of opts.pinned ?? []) {
      const r = result.rootOf.get(id);
      if (r && !pinned.has(r)) pinned.set(r, pinned.size);
    }
    const tier = (u: MapUnit) => (pinned.has(u.root) ? 0 : u.fresh ? 3 : u.changed ? 1 : 2);
    const rootPos = (u: MapUnit) => byId.get(u.root)!;
    units.sort((a, b) => tier(a) - tier(b)
      || (pinned.get(a.root) ?? 0) - (pinned.get(b.root) ?? 0)
      || rootPos(a).y - rootPos(b).y || rootPos(a).x - rootPos(b).x);

    const boxOf = (id: string, u: MapUnit): Bounds => {
      const p = result.pos.get(id)!, n = byId.get(id)!;
      return { minX: p.x + u.dx, minY: p.y + u.dy, maxX: p.x + u.dx + n.w, maxY: p.y + u.dy + n.h };
    };
    const placed: { boxes: Bounds[]; bbox: Bounds }[] = [];
    for (const u of units) {
      let dir: Dir | null = null;
      let boxes = u.ids.map((id) => boxOf(id, u));
      let bbox = union(boxes);
      for (let guard = 0; guard < 400; guard++) {
        const hit = firstHit(placed, boxes, bbox, mapGap);
        if (!hit) break;
        const [a, b, other] = hit;
        dir ??= chooseDir(other, bbox);
        if (dir === "down") u.dy += a.maxY + mapGap - b.minY;
        else if (dir === "up") u.dy += a.minY - mapGap - b.maxY;
        else if (dir === "right") u.dx += a.maxX + mapGap - b.minX;
        else u.dx += a.minX - mapGap - b.maxX;
        boxes = u.ids.map((id) => boxOf(id, u));
        bbox = union(boxes);
      }
      placed.push({ boxes, bbox });
      if (u.dx || u.dy) {
        for (const id of u.ids) {
          const p = result.pos.get(id)!;
          result.pos.set(id, { x: p.x + u.dx, y: p.y + u.dy });
        }
      }
    }
  }
  return result;
}

/** Room added after a column whose connections rise or fall by `rise`:
 *  none while the rise is within the usual gap, then half of what is
 *  beyond it, up to 1.2 gaps more, in steps of 20 so that small changes
 *  in height leave the columns where they are. */
export function extraGap(rise: number, gapX: number): number {
  const extra = Math.min(gapX * 1.2, Math.max(0, (rise - gapX) * 0.5));
  return Math.round(extra / 20) * 20;
}

function union(list: Bounds[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of list) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

/** Do `a` and `b` come closer than `gap`? */
function near(a: Bounds, b: Bounds, gap: number): boolean {
  const g = gap - 0.5;
  return a.minX - g < b.maxX && b.minX < a.maxX + g && a.minY - g < b.maxY && b.minY < a.maxY + g;
}

/** A node of an already placed map that one of `boxes` comes too near. */
function firstHit(
  placed: { boxes: Bounds[]; bbox: Bounds }[], boxes: Bounds[], bbox: Bounds, gap: number,
): [Bounds, Bounds, Bounds] | null {
  for (const p of placed) {
    if (!near(p.bbox, bbox, gap)) continue;
    for (const a of p.boxes) {
      if (!near(a, bbox, gap)) continue;
      for (const b of boxes) if (near(a, b, gap)) return [a, b, p.bbox];
    }
  }
  return null;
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
