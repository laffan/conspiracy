// BoardState — everything on the canvas and every mutation of it.
//
// Modelled on Hush's DrawingState: an EventTarget whose mutations go
// through methods or `notify(key)`; notifications batch through a
// microtask into a single "change" event carrying `{ keys }`. Shapes are
// immutable once stored (see types.ts). The ported ink layer talks to
// this class through the `ShimState` contract (ink/sync-shim-types.ts).

import type {
  AreaShape, BoxShape, Camera, DrawingSubTool, Edge, Layer, LineageNode, Point, Shape, Tool,
} from "./types";
import { isBox } from "./types";
import { UndoManager, sameList, type Checkpoint } from "./undo";
import { boundsContain, generateId, getShapeBounds, moveShape } from "./utils";
import { collectShapesInPolygon } from "./selection-region";

/** Keys whose change means the saved document changed. */
export const CONTENT_KEYS = new Set(["shapes", "edges", "layers"]);

export interface ChangeDetail { keys: string[] }

/** A project made from a node, shown on that node as a way to open it. */
export interface SubgraphLink { projectId: string; title: string }

const DEFAULT_LAYER: Layer = { id: "layer_ink", name: "Ink", locked: false, hidden: false };

export class BoardState extends EventTarget {
  shapes: Shape[] = [];
  edges: Edge[] = [];
  layers: Layer[] = [{ ...DEFAULT_LAYER }];
  activeLayerId = DEFAULT_LAYER.id;

  selectedIds = new Set<string>();
  selectedEdgeId: string | null = null;

  tool: Tool = "select";
  drawingSubTool: DrawingSubTool = "draw";
  /** True while the ink engine drags its own bbox (ShimState). */
  strokeEngineDragging = false;
  fontFamily = "";

  camera: Camera = { x: 0, y: 0, zoom: 1 };

  /** Nodes the AI is working on → a short status line. */
  busyNodes = new Map<string, string>();
  /** Links being expanded (by link id). */
  busyLinks = new Set<string>();
  /** Nodes whose DOI / PDF is being looked up. */
  refPending = new Set<string>();
  /** Answers being streamed into node chats ("" until the first words). */
  chatStreams = new Map<string, string>();
  /** Node kinds the outline's filter has switched off: faded on the canvas. */
  fadedKinds = new Set<string>();
  /** Subgraphs made from each node (other projects; set by the app). */
  subgraphs = new Map<string, SubgraphLink[]>();

  private pending = new Set<string>();
  private flushQueued = false;
  private undoManager = new UndoManager();

  /** Set by the board: a one-finger pan the ink engine reports. */
  touchPanHandler: ((phase: "start" | "move" | "end", pointerId: number | null, x: number, y: number) => void) | null = null;

  // ---------- notifications ----------

  notify(key: string): void {
    this.pending.add(key);
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      const keys = [...this.pending];
      this.pending.clear();
      this.dispatchEvent(new CustomEvent<ChangeDetail>("change", { detail: { keys } }));
    });
  }

  onChange(fn: (keys: string[]) => void): () => void {
    const h = (e: Event) => fn((e as CustomEvent<ChangeDetail>).detail.keys);
    this.addEventListener("change", h);
    return () => this.removeEventListener("change", h);
  }

  // ShimState declares these with CustomEvent listeners.
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | ((e: CustomEvent) => void) | null, opts?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener as EventListenerOrEventListenerObject | null, opts);
  }
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | ((e: CustomEvent) => void) | null, opts?: boolean | EventListenerOptions): void {
    super.removeEventListener(type, listener as EventListenerOrEventListenerObject | null, opts);
  }

  // ---------- load / history ----------

  load(doc: { shapes: Shape[]; edges: Edge[]; layers?: Layer[]; camera?: Camera }): void {
    this.shapes = doc.shapes.slice();
    this.edges = [];
    this.edges = this.linkEdges(doc.edges);
    this.layers = doc.layers && doc.layers.length ? doc.layers.slice() : [{ ...DEFAULT_LAYER }];
    this.activeLayerId = this.layers[this.layers.length - 1].id;
    if (doc.camera) this.camera = { ...doc.camera };
    this.selectedIds = new Set();
    this.selectedEdgeId = null;
    this.busyNodes.clear();
    this.busyLinks.clear();
    this.refPending.clear();
    this.chatStreams.clear();
    this.undoManager.init(this.checkpoint());
    for (const k of ["layers", "activeLayerId", "shapes", "edges", "selectedIds", "camera", "busy", "history", "loaded"]) this.notify(k);
  }

  private checkpoint(): Checkpoint {
    return { shapes: this.shapes, edges: this.edges, layers: this.layers };
  }

  /** Call after a completed action (pointer-up, commit), never per frame. */
  recordHistory(): void {
    if (this.undoManager.record(this.checkpoint())) this.notify("history");
  }

  undo(): void { this.restore(this.undoManager.undo()); }
  redo(): void { this.restore(this.undoManager.redo()); }
  get canUndo(): boolean { return this.undoManager.canUndo; }
  get canRedo(): boolean { return this.undoManager.canRedo; }

  private restore(cp: Checkpoint | null): void {
    if (!cp) return;
    this.shapes = cp.shapes;
    this.edges = cp.edges;
    this.layers = cp.layers;
    const ids = new Set(this.shapes.map((s) => s.id));
    const kept = [...this.selectedIds].filter((id) => ids.has(id));
    if (kept.length !== this.selectedIds.size) this.selectedIds = new Set(kept);
    if (this.selectedEdgeId && !this.edges.some((e) => e.id === this.selectedEdgeId)) this.selectedEdgeId = null;
    for (const k of ["layers", "shapes", "edges", "selectedIds", "history", "restored"]) this.notify(k);
  }

  /** Fold where the layout has put nodes into the latest undo step, when
   *  that step differs from the board only in node positions (and the
   *  areas they sit in). Anything else unrecorded waits for the next
   *  step, which will carry the positions with it. */
  settleHistory(): void {
    this.undoManager.amend(this.checkpoint(), (a, b) => sameButPlaces(a.shapes, b.shapes)
      && sameList(a.edges, b.edges) && sameList(a.layers, b.layers));
  }

  // ---------- lookups ----------

  get(id: string): Shape | undefined {
    return this.shapes.find((s) => s.id === id);
  }
  getNode(id: string): LineageNode | undefined {
    const s = this.get(id);
    return s && s.type === "node" ? s : undefined;
  }
  nodes(): LineageNode[] {
    return this.shapes.filter((s): s is LineageNode => s.type === "node");
  }
  incoming(id: string): Edge[] { return this.edges.filter((e) => e.to === id); }
  outgoing(id: string): Edge[] { return this.edges.filter((e) => e.from === id); }

  // ---------- shape mutations ----------

  addShapes(list: Shape[], opts: { select?: boolean } = {}): void {
    if (list.length === 0) return;
    const now = Date.now();
    this.shapes = [...this.shapes, ...list.map((s) => (s.createdAt ? s : { ...s, createdAt: now }))];
    this.notify("shapes");
    if (opts.select) this.setSelection(list.map((s) => s.id));
  }

  /** Areas belong under everything else; keep them at the front. */
  addArea(area: AreaShape, opts: { select?: boolean } = {}): void {
    this.shapes = [{ ...area, createdAt: Date.now() }, ...this.shapes];
    this.notify("shapes");
    if (opts.select) this.setSelection([area.id]);
  }

  patchShape<S extends Shape>(id: string, patch: Partial<S> | ((s: S) => S)): void {
    let changed = false;
    this.shapes = this.shapes.map((s) => {
      if (s.id !== id) return s;
      changed = true;
      return typeof patch === "function" ? patch(s as S) : ({ ...s, ...patch } as Shape);
    });
    if (changed) this.notify("shapes");
  }

  /** A person's change to what a node says (its text, kind, year, links,
   *  source or picture). An AI-written node stops being a blueprint with
   *  the first one. Anything the app or the AI does itself, and moving or
   *  resizing, goes through `patchShape`. */
  editNode(id: string, patch: Partial<LineageNode> | ((n: LineageNode) => LineageNode)): void {
    this.patchShape<LineageNode>(id, (n) => {
      const next = typeof patch === "function" ? patch(n) : { ...n, ...patch };
      return next === n || n.origin !== "ai" || n.edited ? next : { ...next, edited: true };
    });
  }

  /** Put a different kind of shape in the place of one, under the same id:
   *  its connections stay (those leaving a new node get their link rows). */
  replaceShape(next: Shape): void {
    this.shapes = this.shapes.map((s) => (s.id === next.id ? next : s));
    this.edges = this.linkEdges(this.edges);
    this.notify("shapes");
    this.notify("edges");
  }

  patchShapes(fn: (s: Shape) => Shape): void {
    let changed = false;
    this.shapes = this.shapes.map((s) => {
      const n = fn(s);
      if (n !== s) changed = true;
      return n;
    });
    if (changed) this.notify("shapes");
  }

  /** Remove shapes, the edges touching them, and release their children. */
  removeShapes(ids: Iterable<string>): void {
    const gone = new Set(ids);
    if (gone.size === 0) return;
    this.shapes = this.shapes
      .filter((s) => !gone.has(s.id))
      .map((s) => (s.parentId && gone.has(s.parentId) ? { ...s, parentId: undefined } : s));
    const edgesBefore = this.edges.length;
    this.edges = this.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
    if (this.edges.length !== edgesBefore) {
      this.pruneAutoLinks();
      this.notify("edges");
    }
    const sel = [...this.selectedIds].filter((id) => !gone.has(id));
    if (sel.length !== this.selectedIds.size) this.setSelection(sel);
    for (const id of gone) { this.busyNodes.delete(id); }
    this.notify("shapes");
  }

  moveShapes(ids: Set<string>, dx: number, dy: number): void {
    if (!dx && !dy) return;
    this.patchShapes((s) => (ids.has(s.id) ? moveShape(s, dx, dy) : s));
  }

  /** Replace shapes from a snapshot moved by (dx, dy) — used by drags so
   *  float error never accumulates over a gesture. */
  moveFromSnapshot(snapshot: Map<string, Shape>, dx: number, dy: number): void {
    this.patchShapes((s) => {
      const orig = snapshot.get(s.id);
      return orig ? moveShape(orig, dx, dy) : s;
    });
  }

  // ---------- edges ----------

  /** Put the connections in a new order (the same set). Within a link
   *  row, children are laid out in this order. */
  setEdgeOrder(list: Edge[]): void {
    if (list.length !== this.edges.length || list.every((e, i) => e === this.edges[i])) return;
    this.edges = list.slice();
    this.notify("edges");
  }

  addEdges(list: Edge[]): void {
    if (list.length === 0) return;
    const ids = new Set(this.shapes.map((s) => s.id));
    const fresh = list.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to
      && !this.edges.some((x) => x.from === e.from && x.to === e.to && (x.fromLink ?? "") === (e.fromLink ?? "")));
    if (fresh.length === 0) return;
    this.edges = [...this.edges, ...this.linkEdges(fresh)];
    this.notify("edges");
  }

  patchEdge(id: string, patch: Partial<Edge>): void {
    this.edges = this.edges.map((e) => (e.id === id ? this.linkEdges([{ ...e, ...patch }])[0] : e));
    this.pruneAutoLinks();
    this.notify("edges");
  }

  /** Every connection leaves from a row in its node's link list. An edge
   *  without a link of its own node gets a fresh auto row; auto rows sit
   *  together above the node's other links. */
  private linkEdges(list: Edge[]): Edge[] {
    const ownLinks = new Map<string, Set<string>>();
    const linksOf = (nodeId: string): Set<string> => {
      let set = ownLinks.get(nodeId);
      if (!set) {
        const n = this.get(nodeId);
        set = new Set(n?.type === "node" ? n.links.map((l) => l.id) : []);
        ownLinks.set(nodeId, set);
      }
      return set;
    };
    const added = new Map<string, string[]>();
    const out = list.map((e) => {
      const from = this.get(e.from);
      if (from?.type !== "node") return e;
      if (e.fromLink && linksOf(e.from).has(e.fromLink)) return e;
      const linkId = generateId("l");
      linksOf(e.from).add(linkId);
      added.set(e.from, [...(added.get(e.from) ?? []), linkId]);
      return { ...e, fromLink: linkId };
    });
    if (added.size) {
      this.shapes = this.shapes.map((s) => {
        const ids = s.type === "node" ? added.get(s.id) : undefined;
        if (!ids || s.type !== "node") return s;
        let at = 0;
        while (at < s.links.length && s.links[at].auto) at++;
        const rows = ids.map((id) => ({ id, label: "", auto: true, expanded: true }));
        return { ...s, links: [...s.links.slice(0, at), ...rows, ...s.links.slice(at)] };
      });
      this.notify("shapes");
    }
    return out;
  }

  /** Drop auto link rows (still unlabelled) whose connections are gone. */
  private pruneAutoLinks(): void {
    const used = new Set<string>();
    for (const e of this.edges) if (e.fromLink) used.add(e.fromLink);
    let changed = false;
    this.shapes = this.shapes.map((s) => {
      if (s.type !== "node" || !s.links.some((l) => l.auto && !l.label && !used.has(l.id))) return s;
      changed = true;
      return { ...s, links: s.links.filter((l) => !(l.auto && !l.label && !used.has(l.id))) };
    });
    if (changed) this.notify("shapes");
  }

  removeEdges(ids: Iterable<string>): void {
    const gone = new Set(ids);
    const before = this.edges.length;
    this.edges = this.edges.filter((e) => !gone.has(e.id));
    if (this.edges.length !== before) this.pruneAutoLinks();
    if (this.selectedEdgeId && gone.has(this.selectedEdgeId)) {
      this.selectedEdgeId = null;
      this.notify("selectedIds");
    }
    if (this.edges.length !== before) this.notify("edges");
  }

  // ---------- selection ----------

  setSelection(ids: Iterable<string>): void {
    this.selectedIds = new Set(ids);
    if (this.selectedEdgeId) this.selectedEdgeId = null;
    this.notify("selectedIds");
  }

  toggleSelected(id: string): void {
    const next = new Set(this.selectedIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    this.setSelection(next);
  }

  clearSelection(): void {
    if (this.selectedIds.size === 0 && !this.selectedEdgeId) return;
    this.selectedIds = new Set();
    this.selectedEdgeId = null;
    this.notify("selectedIds");
  }

  selectEdge(id: string | null): void {
    this.selectedIds = new Set();
    this.selectedEdgeId = id;
    this.notify("selectedIds");
  }

  selectedShapes(): Shape[] {
    return this.shapes.filter((s) => this.selectedIds.has(s.id));
  }

  /** ShimState: hit-test a world polygon against every shape type. */
  selectShapesInRegion(poly: Point[], opts: { additive?: boolean } = {}): number {
    const hits = collectShapesInPolygon(this.visibleShapes(), poly);
    if (opts.additive) for (const id of this.selectedIds) hits.add(id);
    this.setSelection(hits);
    return hits.size;
  }

  visibleShapes(): Shape[] {
    const hidden = new Set(this.layers.filter((l) => l.hidden).map((l) => l.id));
    if (hidden.size === 0) return this.shapes;
    return this.shapes.filter((s) => !(s.type === "draw" && hidden.has(s.layerId)));
  }

  // ---------- tools ----------

  setTool(tool: Tool): void {
    if (this.tool === tool) return;
    this.tool = tool;
    this.notify("tool");
  }

  setDrawingSubTool(sub: DrawingSubTool): void {
    if (this.drawingSubTool === sub) return;
    this.drawingSubTool = sub;
    this.notify("drawingSubTool");
  }

  setCamera(cam: Camera): void {
    this.camera = cam;
    this.notify("camera");
  }

  touchPan(phase: "start" | "move" | "end", pointerId: number | null, clientX: number, clientY: number): void {
    this.touchPanHandler?.(phase, pointerId, clientX, clientY);
  }

  // ---------- busy markers ----------

  setNodeBusy(id: string, label: string | null): void {
    if (label) this.busyNodes.set(id, label); else this.busyNodes.delete(id);
    this.notify("busy");
  }

  setFadedKinds(kinds: Iterable<string>): void {
    const next = new Set(kinds);
    if (next.size === this.fadedKinds.size && [...next].every((k) => this.fadedKinds.has(k))) return;
    this.fadedKinds = next;
    this.notify("busy");
  }

  setSubgraphs(map: Map<string, SubgraphLink[]>): void {
    const key = (m: Map<string, SubgraphLink[]>) => JSON.stringify([...m].sort((a, b) => a[0].localeCompare(b[0])));
    if (key(map) === key(this.subgraphs)) return;
    this.subgraphs = map;
    this.notify("subgraphs");
  }

  isFaded(s: Shape | undefined): boolean {
    return !!s && s.type === "node" && this.fadedKinds.size > 0 && this.fadedKinds.has(s.kind || "other");
  }

  setChatStream(id: string, text: string | null): void {
    if (text == null) this.chatStreams.delete(id); else this.chatStreams.set(id, text);
    this.notify("busy");
  }

  setRefPending(id: string, on: boolean): void {
    if (on) this.refPending.add(id); else this.refPending.delete(id);
    this.notify("busy");
  }

  setLinkBusy(linkId: string, on: boolean): void {
    if (on) this.busyLinks.add(linkId); else this.busyLinks.delete(linkId);
    this.notify("busy");
  }

  // ---------- areas ----------

  /** After a move, adopt dropped shapes into the smallest area that wholly
   *  contains them and release those that left their area. */
  reparent(ids: Set<string>): void {
    const areas = this.shapes.filter((s): s is AreaShape => s.type === "area");
    this.patchShapes((s) => {
      if (!ids.has(s.id)) return s;
      const b = getShapeBounds(s);
      let best: AreaShape | null = null;
      for (const a of areas) {
        if (a.id === s.id || !boundsContain(getShapeBounds(a), b)) continue;
        if (!best || a.width * a.height < best.width * best.height) best = a;
      }
      const next = best ? best.id : undefined;
      return next === s.parentId ? s : { ...s, parentId: next };
    });
  }

  // ---------- engine-driven move of a mixed selection (ShimState) ----------

  private externalSnapshot: Map<string, Shape> | null = null;
  /** The ink engine is moving a mixed selection. */
  get externalMoving(): boolean { return this.externalSnapshot != null; }

  beginExternalMove(): void {
    const snap = new Map<string, Shape>();
    for (const s of this.shapes) {
      if (this.selectedIds.has(s.id) && s.type !== "draw") snap.set(s.id, s);
    }
    this.externalSnapshot = snap;
  }
  updateExternalMove(dx: number, dy: number): void {
    if (this.externalSnapshot) this.moveFromSnapshot(this.externalSnapshot, dx, dy);
  }
  endExternalMove(cancelled?: boolean): void {
    const snap = this.externalSnapshot;
    this.externalSnapshot = null;
    if (!snap) return;
    if (cancelled) this.moveFromSnapshot(snap, 0, 0);
    else this.recordHistory();
  }

  boxes(): BoxShape[] {
    return this.shapes.filter(isBox);
  }
}

/** The same shapes, but for where nodes are and which area holds them. */
function sameButPlaces(a: Shape[], b: Shape[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (x.id !== y.id || x.type !== "node" || y.type !== "node") return false;
    const rx = x as unknown as Record<string, unknown>, ry = y as unknown as Record<string, unknown>;
    const keys = new Set([...Object.keys(rx), ...Object.keys(ry)]);
    for (const k of keys) {
      if (k === "position" || k === "parentId") continue;
      if (rx[k] !== ry[k]) return false;
    }
  }
  return true;
}
