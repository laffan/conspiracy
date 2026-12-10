// The board: an infinite, dot-papered canvas holding the lineage graph.
//
//   .cn-board            the viewport (dot grid is its background)
//     .cn-world          camera-transformed: areas, edges, nodes, notes, images
//     .cn-ink-host       the ported Hush ink layer (above the world)
//     .cn-overlay        screen-space chrome: marquee, drop hints
//
// Rendering is dirty-driven like Hush's: a change event schedules one
// animation frame; an idle board does no work.

import type { BoardState } from "./state";
import type { AreaShape, Bounds, Camera, DrawingSlot, LineageNode, NoteShape, Point, Shape } from "./types";
import { DEFAULT_NODE_WIDTH, isBox } from "./types";
import type { CanvasTheme } from "./themes";
import { NodeLayer } from "./node-layer";
import { EdgeLayer } from "./edge-layer";
import { layeredLayout, placeColumn } from "./layout";
import {
  alignDeltas, boxSize, distributeDeltas, generateId, getShapeBounds, moveShape,
  onMeasuredSizesChanged, screenToCanvas, unionBounds, type AlignDirection,
} from "./utils";
import { createDrawingLayer, type DrawingLayer } from "./ink/drawing-layer";
import type { ShimState } from "./ink/sync-shim-types";
import { installPointer } from "./pointer";
import { FieldEditor } from "./editing";
import { LineageView } from "./lineage";
import { installSelectionLink } from "./selection-link";

export const MIN_ZOOM = 0.08;
export const MAX_ZOOM = 4;
const GRID = 24;

export interface BoardHooks {
  expandLink(nodeId: string, linkId: string, instruct: boolean, at: Point): void;
  expandNode(nodeId: string, instruct: boolean, at: Point): void;
  fillNode(nodeId: string): void;
  chooseKind(nodeId: string, at: Point): void;
  /** A connection was drawn by hand (the AI may label it). */
  connected(edgeId: string): void;
  /** Ask the AI for a (new) label for a connection. */
  suggestLabel(edgeId: string): void;
  /** The Source button: set or look up a node's DOI / PDF. */
  editRef(nodeId: string, at: Point): void;
  /** A follow-up question typed under a node's summary. */
  askNode(nodeId: string, question: string): void;
  clearChat(nodeId: string): void;
  /** Take a person's photo off (it is not looked up again). */
  removePortrait(nodeId: string): void;
  /** A web address or DOI pasted onto a selected node. */
  pasteRef(nodeId: string, text: string): boolean;
  toast(message: string): void;
}

export class Board {
  readonly root: HTMLDivElement;
  readonly world: HTMLDivElement;
  readonly overlay: HTMLDivElement;
  readonly inkHost: HTMLDivElement;
  readonly nodes: NodeLayer;
  readonly edges: EdgeLayer;
  readonly editor: FieldEditor;
  readonly lineage: LineageView;
  /** What a wheel / two-finger swipe does (Settings → Appearance). */
  wheelMode: "zoom" | "pan" = "zoom";
  ink: DrawingLayer | null = null;
  theme: CanvasTheme;
  pencilOnly = false;
  /** Space is held: any drag pans. */
  spaceHeld = false;

  private frameQueued = false;
  private dirty = new Set<string>();
  private renderListeners = new Set<(keys: Set<string>) => void>();
  private cleanup: (() => void)[] = [];
  slot: DrawingSlot = {
    brushId: "brush-1", color: "auto", size: 3, streamline: 0.35, spacing: 0.2, mode: "normal",
  };

  constructor(parent: HTMLElement, readonly state: BoardState, theme: CanvasTheme, readonly hooks: BoardHooks) {
    this.theme = theme;
    this.root = document.createElement("div");
    this.root.className = "cn-board";
    this.root.tabIndex = -1;
    this.world = document.createElement("div");
    this.world.className = "cn-world";
    this.inkHost = document.createElement("div");
    this.inkHost.className = "cn-ink-host";
    this.overlay = document.createElement("div");
    this.overlay.className = "cn-overlay";
    this.root.append(this.world, this.inkHost, this.overlay);
    parent.append(this.root);

    this.edges = new EdgeLayer(this.world, state);
    this.nodes = new NodeLayer(this.world, state);
    this.editor = new FieldEditor(this);
    this.lineage = new LineageView(this);

    this.cleanup.push(state.onChange((keys) => {
      if (keys.includes("tool") || keys.includes("drawingSubTool")) this.applyTool();
      this.invalidate(keys);
    }));
    this.cleanup.push(onMeasuredSizesChanged(() => this.invalidate(["sizes"])));
    state.touchPanHandler = (phase, _id, x, y) => this.touchPan(phase, x, y);

    this.cleanup.push(installPointer(this));
    this.cleanup.push(installSelectionLink(this));
    const ro = new ResizeObserver(() => this.invalidate(["viewport"]));
    ro.observe(this.root);
    this.cleanup.push(() => ro.disconnect());

    this.mountInk();
    this.applyTool();
    this.invalidate(["shapes", "edges", "camera", "selectedIds"]);
  }

  // ---------- ink ----------

  private panStart: { cam: Camera; x: number; y: number } | null = null;
  private pinchStart: { cam: Camera; mid: Point; dist: number } | null = null;

  private mountInk(): void {
    try {
      this.ink = createDrawingLayer({
        container: this.inkHost,
        state: this.state as unknown as ShimState,
        theme: this.theme,
        camera: this.state.camera,
        onTouchGestureStart: () => { this.panStart = null; this.pinchStart = null; },
        onTouchPanStart: () => { this.panStart = { cam: { ...this.state.camera }, x: 0, y: 0 }; },
        onTouchPanMove: (dx, dy) => {
          if (!this.panStart || this.pinchStart) return;
          this.panStart.x += dx;
          this.panStart.y += dy;
          this.setCamera({ ...this.panStart.cam, x: this.panStart.cam.x + this.panStart.x, y: this.panStart.cam.y + this.panStart.y });
        },
        onTouchPanEnd: () => { this.panStart = null; },
        onTouchPinchStart: (mid, dist) => { this.pinchStart = { cam: { ...this.state.camera }, mid: this.toLocal(mid), dist }; },
        onTouchPinchMove: (mid, dist) => {
          if (!this.pinchStart) return;
          this.applyPinch(this.pinchStart.cam, this.pinchStart.mid, this.pinchStart.dist, this.toLocal(mid), dist);
        },
        onTouchPinchEnd: () => { this.pinchStart = null; },
      });
      this.ink.applySlot(this.slot);
      this.ink.setPencilOnly(this.pencilOnly);
    } catch (e) {
      console.error("ink layer failed to start", e);
      this.ink = null;
    }
  }

  /** The ink layer is panning or pinching with fingers. */
  touchGestureActive(): boolean {
    return this.panStart != null || this.pinchStart != null;
  }

  setPencilOnly(on: boolean): void {
    this.pencilOnly = on;
    this.ink?.setPencilOnly(on);
  }

  applySlot(slot: DrawingSlot): void {
    this.slot = slot;
    this.ink?.applySlot(slot);
  }

  private toLocal(p: Point): Point {
    const r = this.root.getBoundingClientRect();
    return { x: p.x - r.left, y: p.y - r.top };
  }

  // ---------- theme ----------

  setTheme(theme: CanvasTheme): void {
    this.theme = theme;
    this.ink?.setTheme(theme);
    this.invalidate(["theme"]);
  }

  // ---------- render loop ----------

  invalidate(keys: Iterable<string>): void {
    for (const k of keys) this.dirty.add(k);
    if (this.frameQueued) return;
    this.frameQueued = true;
    requestAnimationFrame(() => this.frame());
  }

  onRender(fn: (keys: Set<string>) => void): () => void {
    this.renderListeners.add(fn);
    return () => this.renderListeners.delete(fn);
  }

  private frame(): void {
    this.frameQueued = false;
    const keys = this.dirty;
    this.dirty = new Set();
    const has = (...k: string[]) => k.some((x) => keys.has(x));
    if (has("shapes", "selectedIds", "busy", "edges", "theme")) this.nodes.sync();
    if (has("shapes", "edges", "selectedIds", "sizes", "theme", "busy")) this.edges.render();
    if (has("camera", "viewport")) this.applyCamera();
    for (const fn of this.renderListeners) fn(keys);
  }

  private applyCamera(): void {
    const c = this.state.camera;
    this.world.style.transform = `translate(${c.x}px, ${c.y}px) scale(${c.zoom})`;
    // Dot paper: constant dot size, spacing doubles when zoomed far out.
    let step = GRID * c.zoom;
    while (step < 12) step *= 2;
    this.root.style.backgroundSize = `${step}px ${step}px`;
    this.root.style.backgroundPosition = `${c.x}px ${c.y}px`;
    this.ink?.setCamera(c);
  }

  applyTool(): void {
    const st = this.state;
    const pen = st.tool === "pen";
    this.root.dataset.tool = st.tool;
    this.inkHost.classList.toggle("is-active", pen);
    if (!this.ink) return;
    this.ink.setInputEnabled(pen);
    this.ink.setDrawingActive(pen);
    if (pen) this.ink.setTool(st.drawingSubTool);
  }

  // ---------- camera ----------

  get viewportSize(): { w: number; h: number } {
    return { w: this.root.clientWidth || window.innerWidth, h: this.root.clientHeight || window.innerHeight };
  }

  setCamera(cam: Camera): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cam.zoom));
    this.state.setCamera({ x: cam.x, y: cam.y, zoom });
  }

  /** Client coordinates → world. */
  toWorld(clientX: number, clientY: number): Point {
    const r = this.root.getBoundingClientRect();
    return screenToCanvas({ x: clientX - r.left, y: clientY - r.top }, this.state.camera);
  }

  /** World → client coordinates. */
  toClient(p: Point): Point {
    const r = this.root.getBoundingClientRect();
    const c = this.state.camera;
    return { x: r.left + c.x + p.x * c.zoom, y: r.top + c.y + p.y * c.zoom };
  }

  viewportWorld(): Bounds {
    const { w, h } = this.viewportSize;
    const c = this.state.camera;
    return { minX: -c.x / c.zoom, minY: -c.y / c.zoom, maxX: (w - c.x) / c.zoom, maxY: (h - c.y) / c.zoom };
  }

  viewCenter(): Point {
    const v = this.viewportWorld();
    return { x: (v.minX + v.maxX) / 2, y: (v.minY + v.maxY) / 2 };
  }

  zoomAt(local: Point, factor: number): void {
    const c = this.state.camera;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.zoom * factor));
    const k = zoom / c.zoom;
    this.setCamera({ x: local.x - (local.x - c.x) * k, y: local.y - (local.y - c.y) * k, zoom });
  }

  zoomBy(factor: number): void {
    const { w, h } = this.viewportSize;
    this.zoomAt({ x: w / 2, y: h / 2 }, factor);
  }

  applyPinch(start: Camera, startMid: Point, startDist: number, mid: Point, dist: number): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, start.zoom * (dist / Math.max(1, startDist))));
    const wx = (startMid.x - start.x) / start.zoom;
    const wy = (startMid.y - start.y) / start.zoom;
    this.setCamera({ x: mid.x - wx * zoom, y: mid.y - wy * zoom, zoom });
  }

  private touchPanOrigin: { cam: Camera; x: number; y: number } | null = null;
  touchPan(phase: "start" | "move" | "end", x: number, y: number): void {
    if (phase === "start") this.touchPanOrigin = { cam: { ...this.state.camera }, x, y };
    else if (phase === "move" && this.touchPanOrigin) {
      const o = this.touchPanOrigin;
      this.setCamera({ ...o.cam, x: o.cam.x + x - o.x, y: o.cam.y + y - o.y });
    } else this.touchPanOrigin = null;
  }

  /** Fit `b` (world) into the viewport with a margin. */
  fitBounds(b: Bounds, opts: { maxZoom?: number; margin?: number } = {}): void {
    const { w, h } = this.viewportSize;
    const m = opts.margin ?? 80;
    const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
    const zoom = Math.min(opts.maxZoom ?? 1, MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((w - m * 2) / bw, (h - m * 2) / bh)));
    this.setCamera({
      x: w / 2 - ((b.minX + b.maxX) / 2) * zoom,
      y: h / 2 - ((b.minY + b.maxY) / 2) * zoom,
      zoom,
    });
  }

  contentBounds(): Bounds | null {
    return unionBounds(this.state.visibleShapes().map(getShapeBounds));
  }

  fitAll(): void {
    const b = this.contentBounds();
    if (b) this.fitBounds(b);
    else this.setCamera({ x: this.viewportSize.w / 2, y: this.viewportSize.h / 2, zoom: 1 });
  }

  /** Bring a shape into view (centred, zoom kept unless it doesn't fit). */
  focusShape(id: string, select = true): void {
    const s = this.state.get(id);
    if (!s) return;
    const b = getShapeBounds(s);
    const { w, h } = this.viewportSize;
    const c = this.state.camera;
    const zoom = Math.max(c.zoom, 0.6);
    this.setCamera({ x: w / 2 - ((b.minX + b.maxX) / 2) * zoom, y: h / 2 - ((b.minY + b.maxY) / 2) * zoom, zoom });
    if (select) this.state.setSelection([id]);
  }

  // ---------- creation ----------

  addNode(at: Point, patch: Partial<LineageNode> = {}, edit = true): LineageNode {
    const node: LineageNode = {
      id: generateId("n"), type: "node",
      position: { x: at.x, y: at.y }, width: DEFAULT_NODE_WIDTH,
      title: "", summary: "", links: [], ...patch,
    };
    this.state.addShapes([node], { select: true });
    this.state.recordHistory();
    if (edit) this.nodes.sync(), this.editor.start(node.id, "title");
    return node;
  }

  addNote(at: Point, text = "", edit = true): NoteShape {
    const note: NoteShape = { id: generateId("t"), type: "note", position: { x: at.x, y: at.y }, text };
    this.state.addShapes([note], { select: true });
    this.state.recordHistory();
    if (edit) this.nodes.sync(), this.editor.start(note.id, "text");
    return note;
  }

  addArea(b: Bounds, title = ""): AreaShape {
    const area: AreaShape = {
      id: generateId("a"), type: "area",
      position: { x: b.minX, y: b.minY }, width: b.maxX - b.minX, height: b.maxY - b.minY, title,
    };
    this.state.addArea(area, { select: true });
    this.state.reparent(new Set(this.state.shapes.map((s) => s.id)));
    this.state.recordHistory();
    this.nodes.sync();
    this.editor.start(area.id, "title");
    return area;
  }

  // ---------- commands on the selection ----------

  deleteSelection(): void {
    const st = this.state;
    if (st.selectedEdgeId) {
      st.removeEdges([st.selectedEdgeId]);
      st.recordHistory();
      return;
    }
    if (st.selectedIds.size === 0) return;
    st.removeShapes(st.selectedIds);
    st.recordHistory();
  }

  align(dir: AlignDirection): void {
    this.applyDeltas(alignDeltas(this.state.selectedShapes(), dir));
  }

  distribute(axis: "horizontal" | "vertical"): void {
    this.applyDeltas(distributeDeltas(this.state.selectedShapes(), axis));
  }

  private applyDeltas(d: Map<string, Point>): void {
    if (d.size === 0) return;
    // An area carries its contents with it.
    const expanded = new Map(d);
    for (const s of this.state.shapes) {
      if (s.type !== "area" || !d.has(s.id)) continue;
      const delta = d.get(s.id)!;
      for (const id of this.state.dragSet([s.id], true)) if (!expanded.has(id)) expanded.set(id, delta);
    }
    this.state.patchShapes((s) => {
      const delta = expanded.get(s.id);
      return delta ? moveShape(s, delta.x, delta.y) : s;
    });
    this.state.recordHistory();
  }

  /** Re-lay out the lineage reachable from the selection (or everything),
   *  keeping the first root where it is. */
  tidy(): void {
    const st = this.state;
    const selected = st.selectedShapes().filter((s) => s.type === "node");
    const all = st.nodes();
    let ids: Set<string>;
    let roots: string[];
    if (selected.length) {
      ids = new Set<string>();
      const q = selected.map((s) => s.id);
      while (q.length) {
        const id = q.shift()!;
        if (ids.has(id)) continue;
        ids.add(id);
        for (const e of st.outgoing(id)) q.push(e.to);
      }
      roots = selected.map((s) => s.id);
    } else {
      ids = new Set(all.map((n) => n.id));
      roots = all.filter((n) => n.root).map((n) => n.id);
    }
    if (ids.size < 2) return;
    this.relayout(ids, roots);
    st.recordHistory();
  }

  /** Lay out `ids` with the layered layout, anchored on its first root. */
  relayout(ids: Set<string>, roots: string[] = []): void {
    const st = this.state;
    this.nodes.sync();
    this.nodes.measureNow(ids);
    const inputs = [...ids].map((id) => {
      const s = st.get(id)!;
      const { w, h } = isBox(s) ? boxSize(s) : { w: 0, h: 0 };
      return { id, w, h };
    });
    // Each connection's port: the link row it leaves from, as measured.
    const edges = st.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => {
      const from = st.get(e.from);
      const p = from && isBox(from) ? this.edges.sourcePoint(e.from, e.fromLink) : null;
      return { from: e.from, to: e.to, sy: p && from && isBox(from) ? p.y - from.position.y : undefined };
    });
    const pos = layeredLayout(inputs, edges, { roots });
    const anchorId = roots.find((r) => ids.has(r)) ?? inputs[0].id;
    const anchor = st.get(anchorId) as Shape & { position: Point };
    const lp = pos.get(anchorId)!;
    const dx = anchor.position.x - lp.x, dy = anchor.position.y - lp.y;
    st.patchShapes((s) => {
      const p = pos.get(s.id);
      if (!p || s.type === "draw") return s;
      return { ...s, position: { x: p.x + dx, y: p.y + dy } };
    });
  }

  /** Put the selected shapes in a new area drawn around them. */
  wrapSelectionInArea(): void {
    const sel = this.state.selectedShapes();
    const b = unionBounds(sel.map(getShapeBounds));
    if (!b) return;
    const pad = 28;
    this.addArea({ minX: b.minX - pad, minY: b.minY - pad - 22, maxX: b.maxX + pad, maxY: b.maxY + pad });
  }

  duplicateSelection(): void {
    const st = this.state;
    const sel = st.selectedShapes();
    if (sel.length === 0) return;
    const idMap = new Map<string, string>();
    const linkMap = new Map<string, string>();
    for (const s of sel) idMap.set(s.id, generateId(s.type[0]));
    // Connections leaving the selection to outside nodes stay behind, so
    // the rows that carried only those are not copied.
    const internal = new Set(st.edges.filter((e) => idMap.has(e.from) && idMap.has(e.to)).map((e) => e.fromLink));
    const external = new Set(st.edges.filter((e) => idMap.has(e.from) && !idMap.has(e.to)).map((e) => e.fromLink));
    const copies = sel.map((s) => {
      const c = moveShape({ ...s, id: idMap.get(s.id)! } as Shape, 24, 24);
      if (c.parentId && idMap.has(c.parentId)) c.parentId = idMap.get(c.parentId);
      if (c.type === "node") {
        c.links = c.links
          .filter((l) => !(l.auto && !l.label && external.has(l.id) && !internal.has(l.id)))
          .map((l) => {
            const id = generateId("l");
            linkMap.set(l.id, id);
            return { ...l, id };
          });
      }
      return c;
    });
    st.addShapes(copies, { select: true });
    st.addEdges(st.edges
      .filter((e) => idMap.has(e.from) && idMap.has(e.to))
      .map((e) => ({
        ...e, id: generateId("e"), from: idMap.get(e.from)!, to: idMap.get(e.to)!,
        fromLink: e.fromLink ? linkMap.get(e.fromLink) : undefined,
      })));
    st.recordHistory();
  }

  // ---------- Hush flowchart navigation ----------

  /** ⌘→ — a new node to the right of `id`, connected from it. */
  flowChild(id: string): void {
    const st = this.state;
    const s = st.get(id);
    if (!s || s.type === "draw") return;
    this.nodes.measureNow([id]);
    const b = getShapeBounds(s);
    const obstacles = st.boxes().filter((x) => x.type !== "area" && x.id !== id).map(getShapeBounds);
    const [p] = placeColumn(b, (b.minY + b.maxY) / 2, [{ w: DEFAULT_NODE_WIDTH, h: 64 }], obstacles);
    this.addConnected(p, id);
  }

  /** ⌘↓ — a new node below `id`, sharing its first parent. */
  flowSibling(id: string): void {
    const st = this.state;
    const s = st.get(id);
    if (!s || s.type === "draw") return;
    this.nodes.measureNow([id]);
    const b = getShapeBounds(s);
    const obstacles = st.boxes().filter((x) => x.type !== "area").map(getShapeBounds);
    let y = b.maxY + 28;
    const w = DEFAULT_NODE_WIDTH, h = 64;
    for (let i = 0; i < 60; i++) {
      const box = { minX: b.minX, minY: y, maxX: b.minX + w, maxY: y + h };
      const hit = obstacles.find((o) => o.minX < box.maxX && o.maxX > box.minX && o.minY < box.maxY && o.maxY > box.minY);
      if (!hit) break;
      y = hit.maxY + 28;
    }
    const parent = st.incoming(id)[0];
    this.addConnected({ x: b.minX, y }, parent?.from, parent?.fromLink);
  }

  /** ⌘← — back to the first parent of `id`. */
  flowParent(id: string): void {
    const parent = this.state.incoming(id)[0];
    if (!parent) return;
    this.state.setSelection([parent.from]);
    const s = this.state.get(parent.from);
    if (s?.type === "node" || s?.type === "area") this.editor.start(parent.from, "title");
    else if (s?.type === "note") this.editor.start(parent.from, "text");
  }

  private addConnected(at: Point, from?: string, fromLink?: string): void {
    const node = this.addNode(at, {}, false);
    if (from) this.state.addEdges([{ id: generateId("e"), from, to: node.id, fromLink, label: "" }]);
    this.state.recordHistory();
    this.nodes.sync();
    this.editor.start(node.id, "title");
  }

  destroy(): void {
    this.lineage.close();
    for (const fn of this.cleanup) fn();
    this.ink?.destroy();
    this.nodes.destroy();
    this.root.remove();
  }
}
