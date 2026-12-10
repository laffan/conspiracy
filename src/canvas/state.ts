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
import { UndoManager, type Checkpoint } from "./undo";
import { boundsContain, generateId, getShapeBounds, moveShape } from "./utils";
import { collectShapesInPolygon } from "./selection-region";
import { makeRoom } from "./make-room";

/** Keys whose change means the saved document changed. */
export const CONTENT_KEYS = new Set(["shapes", "edges", "layers"]);

export interface ChangeDetail { keys: string[] }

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
    for (const k of ["layers", "activeLayerId", "shapes", "edges", "selectedIds", "camera", "busy", "history"]) this.notify(k);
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
    for (const k of ["layers", "shapes", "edges", "selectedIds", "history"]) this.notify(k);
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
        const at = s.links.filter((l) => l.auto).length;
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

  // ---------- drag sets ----------

  /** What a drag of `ids` carries: the shapes themselves, the contents of
   *  any area among them, and — unless `alone` — their lineage. Hush's
   *  flowchart drags pull every transitive descendant; a lineage is a DAG,
   *  so a node comes along only when every edge into it starts at
   *  something already moving. A node with a parent left behind stays. */
  dragSet(ids: Iterable<string>, alone = false): Set<string> {
    const moving = new Set(ids);
    const byId = new Map(this.shapes.map((s) => [s.id, s]));
    let grew = true;
    while (grew) {
      grew = false;
      for (const s of this.shapes) {
        if (moving.has(s.id)) continue;
        if (s.parentId && moving.has(s.parentId) && byId.get(s.parentId)?.type === "area") {
          moving.add(s.id);
          grew = true;
          continue;
        }
        if (alone || s.type !== "node") continue;
        const inc = this.edges.filter((e) => e.to === s.id);
        if (inc.length > 0 && inc.every((e) => moving.has(e.from) && byId.get(e.from)?.type === "node")) {
          moving.add(s.id);
          grew = true;
        }
      }
    }
    return moving;
  }

  /** After `ids` were dropped, push the nodes they landed on out of the
   *  way (make-room.ts). Returns the ids that moved. */
  makeRoomFor(ids: Set<string>): Set<string> {
    const nodes = this.shapes.filter((s): s is LineageNode => s.type === "node");
    const moved = nodes.filter((n) => ids.has(n.id)).map(getShapeBounds);
    if (!moved.length) return new Set();
    const others = nodes.filter((n) => !ids.has(n.id)).map((n) => ({ id: n.id, b: getShapeBounds(n) }));
    const shifts = makeRoom(moved, others);
    if (!shifts.size) return new Set();
    this.patchShapes((s) => {
      const d = shifts.get(s.id);
      return d ? moveShape(s, d.dx, d.dy) : s;
    });
    const pushed = new Set(shifts.keys());
    this.reparent(pushed);
    return pushed;
  }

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
