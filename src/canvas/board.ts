// The board: an infinite, dot-papered canvas holding the lineage graph.
//
//   .cn-board            the viewport
//     .cn-paper          the dot paper: fixed on screen, moved by pans only
//     .cn-world          camera-transformed: areas, edges, nodes, notes, images
//     .cn-ink-host       the ported Hush ink layer (above the world)
//     .cn-overlay        screen-space chrome: marquee, drop hints
//
// Rendering is dirty-driven like Hush's: a change event schedules one
// animation frame; an idle board does no work.

import type { BoardState } from "./state";
import type { AreaShape, Bounds, Camera, DrawingSlot, LineageNode, NoteShape, Point, Shape } from "./types";
import { DEFAULT_NODE_WIDTH } from "./types";
import type { CanvasTheme } from "./themes";
import { NodeLayer } from "./node-layer";
import { EdgeLayer } from "./edge-layer";
import { Arranger } from "./arranger";
import { applySlot, siblingSlots, type Slots } from "./siblings";
import {
  alignDeltas, distributeDeltas, generateId, getShapeBounds, moveShape,
  onMeasuredSizesChanged, screenToCanvas, unionBounds, type AlignDirection,
} from "./utils";
import { createDrawingLayer, type DrawingLayer } from "./ink/drawing-layer";
import type { ShimState } from "./ink/sync-shim-types";
import { installPointer } from "./pointer";
import { FieldEditor } from "./editing";
import { LineageView } from "./lineage";
import { TimelineView } from "./timeline";
import { installSelectionLink } from "./selection-link";

export const MIN_ZOOM = 0.08;
/** Never past 100%: nodes are drawn at their natural size there. */
export const MAX_ZOOM = 1;
/** Dot paper spacing on screen, at every zoom. */
const PAPER = 24;
/** Zoomed out past the first, a set twice as dense has faded in by the second. */
const PAPER_FADE: [number, number] = [0.6, 0.3];

export interface BoardHooks {
  expandLink(nodeId: string, linkId: string, instruct: boolean, at: Point): void;
  expandNode(nodeId: string, instruct: boolean, at: Point): void;
  fillNode(nodeId: string): void;
  chooseKind(nodeId: string, at: Point): void;
  /** An untitled node was given a title by hand. */
  titled(nodeId: string): void;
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
  /** Make a new graph from a node (asks how to use it first). */
  createSubgraph(nodeId: string): void;
  /** Open a subgraph made from a node. */
  openProject(projectId: string): void;
  /** Ask the AI for the years of these nodes (timeline). */
  findDates(nodeIds: string[]): Promise<void>;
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
  readonly timeline: TimelineView;
  /** Places the lineage nodes (arranger.ts). */
  readonly arranger: Arranger;
  private cancellers = new Set<() => boolean>();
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
    this.paper = document.createElement("div");
    this.paper.className = "cn-paper";
    this.paperFine = document.createElement("div");
    this.paperFine.className = "cn-paper-fine";
    this.paper.append(this.paperFine);
    this.root.append(this.paper, this.world, this.inkHost, this.overlay);
    parent.append(this.root);

    this.edges = new EdgeLayer(this.world, state);
    this.nodes = new NodeLayer(this.world, state);
    this.editor = new FieldEditor(this);
    this.lineage = new LineageView(this);
    this.timeline = new TimelineView(this);
    this.arranger = new Arranger(this);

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
    if (has("shapes", "selectedIds", "busy", "edges", "theme", "subgraphs")) this.nodes.sync();
    if (has("shapes", "edges", "selectedIds", "sizes", "theme", "busy")) this.edges.render();
    if (has("camera", "viewport")) this.applyCamera();
    for (const fn of this.renderListeners) fn(keys);
  }

  private applyCamera(): void {
    const c = this.state.camera;
    this.world.style.transform = `translate(${c.x}px, ${c.y}px) scale(${c.zoom})`;
    this.movePaper(c);
    this.ink?.setCamera(c);
  }

  private readonly paper: HTMLDivElement;
  private readonly paperFine: HTMLDivElement;
  private paperOffset = { x: 0, y: 0 };
  private paperCam: Camera | null = null;
  /** The point a zoom is centred on (screen), until the next frame. */
  private zoomFocus: Point | null = null;

  /** Dot paper. Its dots keep their size and spacing on screen at every
   *  zoom, so nothing is redrawn at a fractional size (which made them
   *  shimmer). Panning moves it with the content. Zooming leaves it still,
   *  apart from any pan the zoom carries (the content under the zoom's
   *  centre moving, as in a pinch). Zoomed out, a set twice as dense fades
   *  in between the dots: every dot of the first set is also one of the
   *  second, so only the new ones appear. */
  private movePaper(c: Camera): void {
    const prev = this.paperCam;
    this.paperCam = { ...c };
    if (prev) {
      let dx = c.x - prev.x, dy = c.y - prev.y;
      if (Math.abs(prev.zoom - c.zoom) > 1e-9) {
        const { w, h } = this.viewportSize;
        const f = this.zoomFocus ?? { x: w / 2, y: h / 2 };
        // Where the content that was under the focus is now.
        dx = c.x + ((f.x - prev.x) / prev.zoom) * c.zoom - f.x;
        dy = c.y + ((f.y - prev.y) / prev.zoom) * c.zoom - f.y;
      }
      const wrap = (v: number) => ((v % PAPER) + PAPER) % PAPER;
      this.paperOffset = { x: wrap(this.paperOffset.x + dx), y: wrap(this.paperOffset.y + dy) };
    }
    this.zoomFocus = null;
    // Whole device pixels, so the dots are drawn the same way every frame.
    const dpr = window.devicePixelRatio || 1;
    const snap = (v: number) => Math.round(v * dpr) / dpr - PAPER;
    this.paper.style.transform = `translate3d(${snap(this.paperOffset.x)}px, ${snap(this.paperOffset.y)}px, 0)`;
    const [from, to] = PAPER_FADE;
    const t = Math.min(1, Math.max(0, Math.log(c.zoom / from) / Math.log(to / from)));
    this.paperFine.style.opacity = (t * t * (3 - 2 * t)).toFixed(3);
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
    this.zoomFocus = local;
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
    this.zoomFocus = mid;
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

  /** A new node at `at`. On its own (`standalone`) it starts a map there
   *  and other maps make room; a caller about to connect it passes false,
   *  and the layout places it once it is connected. */
  addNode(at: Point, patch: Partial<LineageNode> = {}, edit = true, standalone = true): LineageNode {
    const node: LineageNode = {
      id: generateId("n"), type: "node",
      position: { x: at.x, y: at.y }, width: DEFAULT_NODE_WIDTH,
      title: "", summary: "", links: [], origin: "human", ...patch,
    };
    this.state.addShapes([node], { select: true });
    if (standalone) this.arranger.run({ pinned: [node.id] });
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

  /** Turn a text note into a card (a lineage node) where it stands: its
   *  text becomes the summary, and the title is next to be typed. */
  noteToCard(id: string): void {
    const st = this.state;
    if (this.editor.isEditing(id)) {
      // Committing an empty note would discard it; it becomes an empty card.
      if (this.editor.text().trim()) this.editor.commit();
      else this.editor.cancel();
    }
    const note = st.get(id);
    if (note?.type !== "note") return;
    const card: LineageNode = {
      id, type: "node", position: note.position, width: DEFAULT_NODE_WIDTH,
      title: "", summary: note.text.trim(), links: [], origin: "human",
      parentId: note.parentId, groupId: note.groupId, createdAt: note.createdAt,
    };
    st.replaceShape(card);
    st.setSelection([id]);
    this.arranger.run({ pinned: [id] });
    st.recordHistory();
    this.nodes.sync();
    this.editor.start(id, "title");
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

  /** The selected shapes that can be put anywhere: everything but nodes
   *  the layout places (maps move by their roots). */
  freeSelection(): Shape[] {
    return this.state.selectedShapes().filter((s) => s.type !== "node" || !this.arranger.isPlaced(s.id));
  }

  align(dir: AlignDirection): void {
    this.applyDeltas(alignDeltas(this.freeSelection(), dir));
  }

  distribute(axis: "horizontal" | "vertical"): void {
    this.applyDeltas(distributeDeltas(this.freeSelection(), axis));
  }

  private applyDeltas(d: Map<string, Point>): void {
    if (d.size === 0) return;
    // An area carries its contents with it, a root its map.
    const expanded = new Map<string, Point>();
    for (const [id, delta] of d) {
      for (const m of this.arranger.freeMoveSet([id])) if (!expanded.has(m)) expanded.set(m, delta);
    }
    this.state.patchShapes((s) => {
      const delta = expanded.get(s.id);
      return delta ? moveShape(s, delta.x, delta.y) : s;
    });
    this.arranger.run({ pinned: [...d.keys()] });
    this.state.recordHistory();
  }

  /** ⇧T: line the maps up one under another — the selected ones, or all.
   *  (Within a map, the layout keeps everything in place by itself.) */
  tidy(): void {
    const st = this.state;
    this.arranger.settle();
    const sel = st.selectedShapes().filter((s) => s.type === "node");
    const roots = sel.length ? [...new Set(sel.map((s) => this.arranger.last?.rootOf.get(s.id) ?? s.id))] : undefined;
    this.arranger.stack(roots);
  }

  /** Register a way to abandon a drag in progress (canvas, outline). */
  onCancelGesture(fn: () => boolean): () => void {
    this.cancellers.add(fn);
    return () => this.cancellers.delete(fn);
  }

  /** Esc: abandon whatever drag is in progress. */
  cancelGesture(): boolean {
    for (const fn of this.cancellers) if (fn()) return true;
    return false;
  }

  // ---------- reordering branches ----------

  /** The places a node can move to among its siblings on the canvas: it
   *  moves among the children its parent's map hangs from it. */
  siblingSlots(nodeId: string): Slots | null {
    const a = this.arranger.last;
    const edgeId = a?.parentEdge.get(nodeId);
    if (!a || !edgeId) return null;
    return siblingSlots(this.state, edgeId, (e) => a.parentEdge.get(e.to) === e.id);
  }

  /** Move a branch to slot `k` (siblings.ts) and lay the map out again. */
  reorder(slots: Slots, k: number): boolean {
    if (!applySlot(this.state, slots, k)) return false;
    this.arranger.run();
    this.state.recordHistory();
    return true;
  }

  /** ⌥↑ / ⌥↓: move a node one place up or down among its siblings. */
  moveAmongSiblings(nodeId: string, delta: -1 | 1): boolean {
    this.arranger.settle();
    const slots = this.siblingSlots(nodeId);
    if (!slots) return false;
    const k = slots.index + delta;
    if (k < 0 || k >= slots.units.length) return false;
    return this.reorder(slots, k);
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

  /** ⌘→ — a new node connected from `id` (the layout places it). */
  flowChild(id: string): void {
    const s = this.state.get(id);
    if (!s || s.type === "draw") return;
    const b = getShapeBounds(s);
    this.addConnected({ x: b.maxX + 260, y: b.minY }, id);
  }

  /** ⌘↓ — a new node just below `id`, sharing its parent. */
  flowSibling(id: string): void {
    const st = this.state;
    const s = st.get(id);
    if (!s || s.type === "draw") return;
    const b = getShapeBounds(s);
    const treeEdge = this.arranger.last?.parentEdge.get(id);
    const parent = st.edges.find((e) => e.id === treeEdge) ?? st.incoming(id)[0];
    this.addConnected({ x: b.minX, y: b.maxY + 40 }, parent?.from, parent?.fromLink, parent?.id);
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

  /** A new node connected from `from`; `after` is a sibling connection
   *  it goes just after. */
  private addConnected(at: Point, from?: string, fromLink?: string, after?: string): void {
    const st = this.state;
    const node = this.addNode(at, {}, false, !from);
    if (from) {
      const edge = { id: generateId("e"), from, to: node.id, fromLink, label: "" };
      st.addEdges([edge]);
      const i = after ? st.edges.findIndex((e) => e.id === after) : -1;
      const added = st.edges.find((e) => e.id === edge.id);
      if (i >= 0 && added) {
        const order = st.edges.filter((e) => e !== added);
        order.splice(i + 1, 0, added);
        st.setEdgeOrder(order);
      }
      this.arranger.run();
    }
    st.recordHistory();
    this.nodes.sync();
    this.editor.start(node.id, "title");
  }

  destroy(): void {
    this.arranger.destroy();
    this.lineage.close();
    for (const fn of this.cleanup) fn();
    this.ink?.destroy();
    this.nodes.destroy();
    this.root.remove();
  }
}
