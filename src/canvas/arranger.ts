// The app places the lineage nodes. Whenever the graph or a node's size
// changes, every map is laid out again (layout.ts) and the nodes glide to
// their new places. A map's root stays where it is put; everything that
// hangs from it is placed for it.
//
// - Passes are coalesced to one per frame and wait while something is
//   being dragged, resized or typed into; a call to `run` places at once.
// - Nodes that were not on the board last time appear in their places;
//   the rest move there over a short animation.
// - Positions stay in the saved document, so undo, export and the
//   minimap see them as before. A pass that only moves nodes is folded
//   into the latest undo step rather than being a step of its own.

import type { Board } from "./board";
import type { Point, Shape } from "./types";
import { arrange, type Arrangement, type LayoutEdge, type LayoutNode } from "./layout";
import { restingMetrics } from "./node-layer";
import { boxSize, getMeasuredSize, onMeasuredSizesChanged } from "./utils";
import type { Variant } from "./siblings";

const DURATION = 260;

export interface RunOptions {
  /** Glide to the new places (default) or jump. */
  animate?: boolean;
  /** Maps (by any of their nodes) that keep their place; others make room. */
  pinned?: string[];
  /** New places for map roots (⇧T). */
  anchors?: Map<string, Point>;
}

interface Glide {
  from: Map<string, Point>;
  to: Map<string, Point>;
  t0: number;
  raf: number;
  /** A drag's preview: not a settled arrangement. */
  preview: boolean;
}

export class Arranger {
  /** The arrangement of the board as it is (or is heading to). */
  last: Arrangement | null = null;
  private holds = 0;
  private queued = false;
  private glide: Glide | null = null;
  /** Nodes that were on the board at the last pass. */
  private known = new Set<string>();
  private off: (() => void)[] = [];

  constructor(private board: Board) {
    const st = board.state;
    this.off.push(st.onChange((keys) => {
      if (keys.includes("loaded") || keys.includes("restored")) this.stop();
      if (keys.includes("loaded")) this.known = new Set(st.nodes().map((n) => n.id));
      if (keys.some((k) => k === "shapes" || k === "edges" || k === "history")) this.schedule();
    }));
    this.off.push(onMeasuredSizesChanged(() => this.schedule()));
  }

  // ---------- when ----------

  /** Hold automatic passes (a drag in progress); returns the release. */
  hold(): () => void {
    this.holds++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.holds--;
      this.schedule();
    };
  }

  private get held(): boolean {
    const st = this.board.state;
    return this.holds > 0 || !!this.board.editor.active || st.strokeEngineDragging || st.externalMoving;
  }

  /** A pass on the next frame, unless one is queued or passes are held
   *  (releasing the hold, or the editor committing, asks again). */
  schedule(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      if (!this.held) this.run();
    });
  }

  /** Finish any glide at once and catch up on a pass that was waiting. */
  settle(): void {
    if (this.glide) this.finish(this.glide);
    if (!this.held) this.run({ animate: false });
  }

  // ---------- what ----------

  /** Lay everything out now and move nodes there. Returns the places. */
  run(opts: RunOptions = {}): Map<string, Point> {
    const b = this.board;
    b.nodes.sync();
    b.nodes.measureNow();
    const a = this.compute(null, opts);
    this.last = a;
    this.apply(a.pos, { animate: opts.animate !== false, preview: false });
    this.known = new Set(b.state.nodes().map((n) => n.id));
    return a.pos;
  }

  /** The arrangement of the board, or of `variant` of it, without moving
   *  anything. */
  compute(variant: Variant | null = null, opts: RunOptions = {}): Arrangement {
    const st = this.board.state;
    const nodes = st.nodes();
    const fresh = new Set(nodes.filter((n) => !this.known.has(n.id)).map((n) => n.id));
    const layoutNodes: LayoutNode[] = nodes.map((n) => {
      const m = restingMetrics(n.id);
      const est = boxSize(n);
      const w = m?.w ?? est.w, h = m?.h ?? est.h;
      const shown = getMeasuredSize(n.id)?.h ?? h;
      const at = opts.anchors?.get(n.id) ?? this.destination(n.id) ?? n.position;
      return { id: n.id, w, h, hx: Math.max(h, shown), x: at.x, y: at.y, root: !!n.root };
    });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges: LayoutEdge[] = [];
    for (const e of variant?.edges ?? st.edges) {
      const from = byId.get(e.from);
      if (!from || !byId.has(e.to)) continue;
      const links = variant?.links && variant.parent === e.from ? variant.links : from.links;
      edges.push({ id: e.id, from: e.from, to: e.to, sy: portOf(e.from, e.fromLink, links.map((l) => l.id)) });
    }
    return arrange(layoutNodes, edges, { pinned: opts.pinned, fresh });
  }

  /** Move nodes toward `to` for a drag's preview, leaving `exclude` (what
   *  is being dragged) alone. Nothing is recorded. */
  preview(to: Map<string, Point>, exclude: Set<string>): void {
    const only = new Map([...to].filter(([id]) => !exclude.has(id)));
    this.apply(only, { animate: true, preview: true });
  }

  /** Map roots and everything that hangs from them. */
  members(root: string): string[] {
    const a = this.last;
    if (!a) return [root];
    return [...a.rootOf].filter(([, r]) => r === root).map(([id]) => id);
  }

  /** A node and the branch below it in its map. */
  branch(id: string): Set<string> {
    const out = new Set<string>();
    const q = [id];
    while (q.length) {
      const x = q.shift()!;
      if (out.has(x)) continue;
      out.add(x);
      q.push(...(this.last?.children.get(x) ?? []));
    }
    return out;
  }

  /** Is `id` a node the layout places (it hangs from another)? */
  isPlaced(id: string): boolean {
    return !!this.last?.parentEdge.has(id);
  }

  /** What moves when `ids` are dragged or nudged: notes, images, ink and
   *  areas (with what is in them), and whole maps by their roots. A node
   *  that hangs from another is placed by the layout and stays. */
  freeMoveSet(ids: Iterable<string>): Set<string> {
    const st = this.board.state;
    if (!this.last || st.nodes().some((n) => !this.last!.rootOf.has(n.id))) this.last = this.compute();
    const out = new Set<string>();
    const add = (id: string) => {
      if (out.has(id)) return;
      const s = st.get(id);
      if (!s) return;
      if (s.type === "node") {
        if (this.isPlaced(id)) return;
        for (const m of this.members(id)) out.add(m);
        return;
      }
      out.add(id);
      if (s.type === "area") for (const c of st.shapes) if (c.parentId === id) add(c.id);
    };
    for (const id of ids) add(id);
    return out;
  }

  /** ⇧T: line maps up one under another, in the order they are from the
   *  top, starting where the first is. `roots` limits it to those maps. */
  stack(roots?: string[]): void {
    const st = this.board.state;
    this.settle();
    const a = this.last;
    if (!a) return;
    const all = [...new Set(a.rootOf.values())];
    const list = (roots ? all.filter((r) => roots.includes(r)) : all)
      .map((r) => st.getNode(r)!).filter(Boolean)
      .sort((p, q) => p.position.y - q.position.y || p.position.x - q.position.x);
    if (list.length < 2) return;
    const x0 = Math.min(...list.map((n) => n.position.x));
    const anchors = new Map<string, Point>();
    let next = -Infinity;
    for (const r of list) {
      let top = Infinity, bottom = -Infinity;
      for (const id of this.members(r.id)) {
        const n = st.getNode(id);
        if (!n) continue;
        const h = restingMetrics(id)?.h ?? boxSize(n).h;
        top = Math.min(top, n.position.y);
        bottom = Math.max(bottom, n.position.y + h);
      }
      const dy = Number.isFinite(next) ? next - top : 0;
      anchors.set(r.id, { x: x0, y: r.position.y + dy });
      next = bottom + dy + 80;
    }
    this.run({ anchors, pinned: list.map((n) => n.id) });
    st.recordHistory();
  }

  // ---------- moving ----------

  /** Where a node is heading, if it is gliding. */
  private destination(id: string): Point | undefined {
    return this.glide?.to.get(id);
  }

  private apply(to: Map<string, Point>, opts: { animate: boolean; preview: boolean }): void {
    const st = this.board.state;
    const jump = new Map<string, Point>();
    const targets = new Map<string, Point>();
    for (const n of st.nodes()) {
      const t = to.get(n.id);
      if (!t || same(this.destination(n.id) ?? n.position, t)) continue;
      // New nodes appear in their places; the rest glide there.
      if (!opts.animate || (!opts.preview && !this.known.has(n.id))) jump.set(n.id, t);
      else targets.set(n.id, t);
    }
    if (jump.size === 0 && targets.size === 0) return;
    // A glide under way carries on, from where it has got to, for
    // whatever this pass leaves where it was heading.
    const prev = this.glide;
    if (prev) {
      cancelAnimationFrame(prev.raf);
      this.glide = null;
      for (const [id, t] of prev.to) if (!targets.has(id) && !jump.has(id)) targets.set(id, t);
    }
    if (jump.size) {
      st.patchShapes((s) => {
        const p = jump.get(s.id);
        return p && s.type === "node" ? { ...s, position: { x: p.x, y: p.y } } : s;
      });
    }
    const from = new Map<string, Point>();
    for (const [id, t] of targets) {
      const n = st.getNode(id);
      if (n && !same(n.position, t)) from.set(id, n.position);
      else targets.delete(id);
    }
    if (from.size === 0) {
      if (!opts.preview) this.settled();
      return;
    }
    const glide: Glide = { from, to: targets, t0: performance.now(), raf: 0, preview: opts.preview };
    this.glide = glide;
    const step = () => {
      if (this.glide !== glide) return;
      const t = Math.min(1, (performance.now() - glide.t0) / DURATION);
      if (t >= 1) {
        this.finish(glide);
        return;
      }
      const k = 1 - Math.pow(1 - t, 3);
      st.patchShapes((s) => moveAlong(s, glide, k));
      glide.raf = requestAnimationFrame(step);
    };
    glide.raf = requestAnimationFrame(step);
  }

  private finish(glide: Glide): void {
    cancelAnimationFrame(glide.raf);
    if (this.glide === glide) this.glide = null;
    this.board.state.patchShapes((s) => moveAlong(s, glide, 1));
    if (!glide.preview) this.settled();
  }

  /** Stop gliding where things are (the board was replaced). */
  private stop(): void {
    if (this.glide) cancelAnimationFrame(this.glide.raf);
    this.glide = null;
  }

  /** Nodes are in their places: areas take in what now lies in them, and
   *  the latest undo step learns where everything went. */
  private settled(): void {
    const st = this.board.state;
    if (st.shapes.some((s) => s.type === "area")) st.reparent(new Set(st.nodes().map((n) => n.id)));
    st.settleHistory();
  }

  destroy(): void {
    this.stop();
    for (const fn of this.off) fn();
  }
}

function same(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;
}

function moveAlong(s: Shape, glide: Glide, k: number): Shape {
  if (s.type !== "node") return s;
  const a = glide.from.get(s.id), b = glide.to.get(s.id);
  if (!a || !b) return s;
  const x = k >= 1 ? b.x : a.x + (b.x - a.x) * k;
  const y = k >= 1 ? b.y : a.y + (b.y - a.y) * k;
  if (s.position.x === x && s.position.y === y) return s;
  return { ...s, position: { x, y } };
}

/** Where a connection leaves its node, from the node's top: the middle of
 *  its link row with the rows in `order` (they stack one under another),
 *  or the title row for a connection without a row. */
function portOf(nodeId: string, linkId: string | undefined, order: string[]): number | undefined {
  const m = restingMetrics(nodeId);
  if (!m) return undefined;
  if (!linkId) return m.title;
  if (!m.rows.has(linkId)) return undefined;
  let top = Infinity;
  for (const r of m.rows.values()) top = Math.min(top, r.top);
  for (const id of order) {
    const h = m.rows.get(id)?.h ?? 24;
    if (id === linkId) return top + h / 2;
    top += h;
  }
  return undefined;
}
