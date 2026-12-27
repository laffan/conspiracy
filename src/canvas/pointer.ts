// Pointer input for the board (everything outside the pen tool, which the
// ported ink layer owns). One gesture at a time per primary pointer:
//
//   press ──(moves past slop)──▶ drag | reorder | marquee | pan | connect | area
//     └──(released in place)──▶ tap  (two taps close together = double)
//
// The layout places every node that hangs from another (arranger.ts), so
// dragging one of those reorders it among its siblings: its branch follows
// the pointer, the siblings part where it would land, and a dashed outline
// shows its place; on release the layout puts it there. Anything else
// (a map by its root, notes, images, areas, ink) moves freely.
//
// Touch: one finger on the canvas pans, on a shape drags it; two fingers
// pan/pinch; a quick two-finger tap undoes, three-finger tap redoes.

import type { Board } from "./board";
import type { AreaShape, Edge, ImageShape, LineageNode, NoteShape, Point, Shape } from "./types";
import { DEFAULT_NODE_WIDTH } from "./types";
import { openLink } from "../ui/browser";
import { copyText } from "../platform/clipboard";
import { I } from "../ui/icons";
import { boxSize, generateId, getMeasuredSize, getShapeBounds, pointInBounds } from "./utils";
import { restingMetrics } from "./node-layer";
import { slotVariant, type Slots } from "./siblings";
import { collectShapesInPolygon, rectPolygon } from "./selection-region";
import { isPrimaryMod } from "../platform/env";
import { fitChatInput } from "./node-view";

const SLOP_MOUSE = 4;
const SLOP_TOUCH = 9;
const DOUBLE_MS = 330;
const DOUBLE_DIST = 20;
/** A click on a link label waits this long for a second click (edit)
 *  before it expands. */
const LINK_CLICK_DELAY = 280;

type Target =
  | { t: "empty" }
  | { t: "shape"; id: string; field?: string }
  | { t: "link"; id: string; linkId: string }
  | { t: "dot"; id: string; linkId: string }
  | { t: "node-dot"; id: string }
  | { t: "resize"; id: string; handle: string }
  | { t: "edge"; edgeId: string; label: boolean }
  | { t: "kind"; id: string }
  | { t: "ui" }
  | { t: "editing" }
  /** Text that can be selected in place (chat; a selected node's summary). */
  | { t: "text"; id: string; field?: string };

interface Mods { shift: boolean; alt: boolean; mod: boolean }

interface Press {
  kind: "press";
  pointerId: number;
  pointerType: string;
  target: Target;
  x0: number; y0: number;
  world0: Point;
  mods: Mods;
  wasSelected: boolean;
  /** The selection when the finger went down: a second finger arriving
   *  turns this into a pinch, and the pinch must not leave anything
   *  selected that the first finger's press or drag picked up. */
  sel0: Set<string>;
}

interface Reorder {
  kind: "reorder";
  pointerId: number;
  pointerType: string;
  sel0: Set<string>;
  world0: Point;
  /** The node being moved, and its branch (which moves with it). */
  id: string;
  ids: Set<string>;
  snapshot: Map<string, Shape>;
  slots: Slots;
  /** The whole layout with the node in each slot. */
  options: Map<string, Point>[];
  /** The slot it would land in now. */
  k: number;
  ghost: HTMLDivElement;
  parentEl: HTMLElement | undefined;
  release: () => void;
}

type Gesture =
  | Press
  | Reorder
  | { kind: "drag"; pointerId: number; pointerType: string; sel0: Set<string>; world0: Point; snapshot: Map<string, Shape>; ids: Set<string>; inkIds: Set<string> | null; dx: number; dy: number; release: () => void }
  | { kind: "marquee"; pointerId: number; pointerType: string; sel0: Set<string>; world0: Point; additive: boolean; base: Set<string>; el: HTMLDivElement; x0: number; y0: number }
  | { kind: "pan"; pointerId: number; x0: number; y0: number; cam: { x: number; y: number; zoom: number } }
  | { kind: "connect"; pointerId: number; from: string; fromLink?: string; hover: HTMLElement | null }
  | { kind: "resize"; pointerId: number; id: string; handle: string; world0: Point; start: Shape; release: () => void }
  | { kind: "area"; pointerId: number; world0: Point; el: HTMLDivElement; x0: number; y0: number };

export function installPointer(board: Board): () => void {
  const st = board.state;
  const root = board.root;
  let gesture: Gesture | null = null;
  let lastTap: { t: number; x: number; y: number; type: string; target: Target } | null = null;
  let linkTimer: number | null = null;

  // ---------- classification ----------

  function classify(raw: EventTarget | null): Target {
    const el = raw instanceof Element ? raw : null;
    if (!el) return { t: "empty" };
    if (el.closest("[contenteditable=true], [contenteditable=plaintext-only]")) return { t: "editing" };
    if (el.closest("button, input, select, textarea, .cn-popover, .cn-ui")) return { t: "ui" };
    // Chat text, and the summary of the only selected node, select like
    // text, so a phrase can be made into a link (selection-link.ts).
    const textHost = el.closest<HTMLElement>(".cn-chat-log, .cn-node.is-selected .cn-summary:not(.is-empty)");
    if (textHost && st.selectedIds.size === 1) {
      const id = textHost.closest<HTMLElement>(".cn-shape")?.dataset.id;
      if (id) return { t: "text", id, field: textHost.classList.contains("cn-summary") ? "summary" : undefined };
    }
    const edgeEl = el.closest<HTMLElement | SVGElement>("[data-edge]");
    if (edgeEl) return { t: "edge", edgeId: edgeEl.dataset.edge!, label: edgeEl.classList.contains("cn-edge-label") };
    const shapeEl = el.closest<HTMLElement>(".cn-shape");
    if (!shapeEl) return { t: "empty" };
    const id = shapeEl.dataset.id!;
    const resize = el.closest<HTMLElement>("[data-resize]");
    if (resize) return { t: "resize", id, handle: resize.dataset.resize! };
    const dot = el.closest<HTMLElement>(".cn-dot");
    if (dot) return { t: "dot", id, linkId: dot.dataset.link! };
    if (el.closest(".cn-node-dot")) return { t: "node-dot", id };
    if (el.closest("[data-meta-kind]")) return { t: "kind", id };
    const linkRow = el.closest<HTMLElement>(".cn-link");
    if (linkRow) return { t: "link", id, linkId: linkRow.dataset.link! };
    const field = el.closest<HTMLElement>("[data-field]");
    return { t: "shape", id, field: field?.dataset.field };
  }

  function strokeAt(p: Point): string | null {
    const shapes = st.visibleShapes();
    const tol = 6 / st.camera.zoom;
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      if (s.type !== "draw" || !pointInBounds(p, getShapeBounds(s), tol)) continue;
      const r = s.size / 2 + tol;
      const pts = s.points;
      if (pts.length === 1 && Math.hypot(p.x - pts[0].x, p.y - pts[0].y) <= r) return s.id;
      for (let j = 0; j + 1 < pts.length; j++) if (segDist(p, pts[j], pts[j + 1]) <= r) return s.id;
    }
    return null;
  }

  function areaAt(p: Point): AreaShape | null {
    let best: AreaShape | null = null;
    for (const s of st.shapes) {
      if (s.type !== "area" || !pointInBounds(p, getShapeBounds(s))) continue;
      if (!best || s.width * s.height < best.width * best.height) best = s;
    }
    return best;
  }

  function targetId(t: Target): string | null {
    return "id" in t ? t.id : null;
  }

  // ---------- pointer events ----------

  const touches = new Map<number, { x: number; y: number }>();
  let multi: { cam: { x: number; y: number; zoom: number }; mid: Point; dist: number; count: number; t0: number; moved: boolean } | null = null;

  function onDown(e: PointerEvent): void {
    if (e.button === 2) return;
    // The ink layer owns pen-mode input, finger pans and pinches included
    // (it moves the camera itself); its events bubble through here.
    if (st.tool === "pen" && !board.spaceHeld && e.target instanceof Node && board.inkHost.contains(e.target)) return;
    if (e.pointerType === "touch") {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size >= 2) {
        startMulti();
        return;
      }
    }
    let target = classify(e.target);
    // Going from one part of a card to another keeps the card, even while
    // it has nothing in it yet.
    const editing = board.editor.active;
    if (editing?.kind === "shape" && target.t !== "editing" && e.target instanceof Node && board.nodes.element(editing.id)?.contains(e.target)) {
      board.editor.commit({ keepEmpty: true });
    }
    // Fingers and the Pencil still drag a summary's node (on iPad, tap the
    // summary to edit it and select from there); the chat always selects.
    if (target.t === "text" && target.field && e.pointerType !== "mouse") {
      target = { t: "shape", id: target.id, field: target.field };
    }
    if (target.t === "text") {
      if (board.editor.active) board.editor.commit();
      // A press that selected nothing is a click: edit the summary there,
      // as a click on a selected node's field always has.
      if (target.field) {
        const { id, field } = target;
        const at = { x: e.clientX, y: e.clientY };
        window.addEventListener("pointerup", (u) => {
          if (Math.hypot(u.clientX - at.x, u.clientY - at.y) > 4) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim()) return;
          board.editor.start(id, field, { caret: at });
        }, { once: true });
      }
      return;
    }
    if (target.t === "ui" || target.t === "editing") return;
    if (gesture) return;
    if (board.editor.active) board.editor.commit();
    clearLinkTimer();
    e.preventDefault();
    root.focus({ preventScroll: true });
    root.setPointerCapture(e.pointerId);

    const world0 = board.toWorld(e.clientX, e.clientY);
    if (e.button === 1 || board.spaceHeld) {
      gesture = { kind: "pan", pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, cam: { ...st.camera } };
      return;
    }
    if (target.t === "empty" && st.tool === "select") {
      const stroke = strokeAt(world0);
      if (stroke) target = { t: "shape", id: stroke };
    }
    if (target.t === "resize") {
      const s = st.get(target.id);
      if (s) {
        if (!st.selectedIds.has(s.id)) st.setSelection([s.id]);
        gesture = { kind: "resize", pointerId: e.pointerId, id: s.id, handle: target.handle, world0, start: s, release: board.arranger.hold() };
        return;
      }
    }
    const id = targetId(target);
    gesture = {
      kind: "press", pointerId: e.pointerId, pointerType: e.pointerType, target,
      x0: e.clientX, y0: e.clientY, world0,
      mods: { shift: e.shiftKey, alt: e.altKey, mod: isPrimaryMod(e) },
      wasSelected: id != null && st.selectedIds.has(id),
      sel0: new Set(st.selectedIds),
    };
  }

  function onMove(e: PointerEvent): void {
    if (e.pointerType === "touch" && touches.has(e.pointerId)) {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (multi) {
        moveMulti();
        return;
      }
    }
    const g = gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    const world = board.toWorld(e.clientX, e.clientY);
    switch (g.kind) {
      case "press": {
        const slop = g.pointerType === "touch" ? SLOP_TOUCH : SLOP_MOUSE;
        if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < slop) return;
        promote(g, e);
        if (gesture && gesture !== g) onMove(e);
        return;
      }
      case "drag": {
        const dx = world.x - g.world0.x, dy = world.y - g.world0.y;
        g.dx = dx; g.dy = dy;
        st.moveFromSnapshot(g.snapshot, dx, dy);
        if (g.inkIds) board.ink?.updateSelectionDrag(dx, dy);
        return;
      }
      case "reorder": {
        const dx = world.x - g.world0.x, dy = world.y - g.world0.y;
        st.moveFromSnapshot(g.snapshot, dx, dy);
        pickSlot(g, dy);
        return;
      }
      case "marquee": {
        placeRect(g.el, g.x0, g.y0, e.clientX, e.clientY);
        const hits = collectShapesInPolygon(st.visibleShapes(), rectPolygon(g.world0, world));
        if (g.additive) for (const id of g.base) hits.add(id);
        if (!sameSet(hits, st.selectedIds)) st.setSelection(hits);
        return;
      }
      case "pan":
        board.setCamera({ ...g.cam, x: g.cam.x + e.clientX - g.x0, y: g.cam.y + e.clientY - g.y0 });
        return;
      case "connect": {
        const from = board.edges.sourcePoint(g.from, g.fromLink);
        if (from) board.edges.showPreview(from, world);
        const over = dropTarget(e.clientX, e.clientY, g.from);
        if (over !== g.hover) {
          g.hover?.classList.remove("is-connect-target");
          over?.classList.add("is-connect-target");
          g.hover = over;
        }
        return;
      }
      case "resize":
        resizeTo(g, world, e.shiftKey);
        return;
      case "area":
        placeRect(g.el, g.x0, g.y0, e.clientX, e.clientY);
        return;
    }
  }

  function promote(g: Press, e: PointerEvent): void {
    const t = g.target;
    switch (t.t) {
      case "empty":
        if (st.tool === "area") {
          gesture = { kind: "area", pointerId: g.pointerId, world0: g.world0, el: overlayRect("cn-area-draft"), x0: g.x0, y0: g.y0 };
        } else if (g.pointerType === "touch" || st.tool !== "select") {
          gesture = { kind: "pan", pointerId: g.pointerId, x0: g.x0, y0: g.y0, cam: { ...st.camera } };
        } else {
          const additive = g.mods.shift || g.mods.mod;
          if (!additive) st.clearSelection();
          gesture = {
            kind: "marquee", pointerId: g.pointerId, pointerType: g.pointerType, sel0: g.sel0, world0: g.world0, additive,
            base: new Set(st.selectedIds), el: overlayRect("cn-marquee"), x0: g.x0, y0: g.y0,
          };
        }
        return;
      case "dot":
        startConnect(g, t.id, t.linkId);
        return;
      case "node-dot":
        startConnect(g, t.id);
        return;
      case "shape": case "link": case "kind":
        startDrag(g, t.id);
        return;
      default:
        gesture = null;
    }
  }

  function startDrag(g: Press, id: string): void {
    const ar = board.arranger;
    ar.settle();
    if (st.get(id)?.type === "node" && ar.isPlaced(id)) {
      startReorder(g, id);
      return;
    }
    if (!st.selectedIds.has(id)) {
      if (g.mods.shift) st.setSelection([...st.selectedIds, id]);
      else st.setSelection([id]);
    }
    // Nodes the layout places stay; a root brings its whole map.
    const ids = ar.freeMoveSet(st.selectedIds);
    if (ids.size === 0) {
      gesture = null;
      return;
    }
    const drawIds = [...ids].filter((i) => st.get(i)?.type === "draw");
    const inkIds = drawIds.length && board.ink ? board.ink.beginSelectionDrag(drawIds) : null;
    const snapshot = new Map<string, Shape>();
    for (const s of st.shapes) if (ids.has(s.id) && !inkIds?.has(s.id)) snapshot.set(s.id, s);
    root.classList.add("is-dragging");
    gesture = {
      kind: "drag", pointerId: g.pointerId, pointerType: g.pointerType, sel0: g.sel0, world0: g.world0,
      snapshot, ids, inkIds, dx: 0, dy: 0, release: ar.hold(),
    };
  }

  /** Dragging a node that hangs from another: it moves among its
   *  siblings. Every place it could land is laid out up front, so the
   *  preview is exactly what release will give. */
  function startReorder(g: Press, id: string): void {
    const ar = board.arranger;
    const slots = board.siblingSlots(id);
    if (!slots) {
      gesture = null;
      return;
    }
    if (st.selectedIds.size !== 1 || !st.selectedIds.has(id)) st.setSelection([id]);
    // Selected, it shows its actions: measure it that way before planning.
    board.nodes.sync();
    board.nodes.measureNow([id]);
    const options = slots.units.map((_, k) => ar.compute(slotVariant(st, slots, k)).pos);
    const ids = ar.branch(id);
    const snapshot = new Map<string, Shape>();
    for (const s of st.shapes) if (ids.has(s.id)) snapshot.set(s.id, s);
    const ghost = document.createElement("div");
    ghost.className = "cn-drop-ghost";
    const node = st.getNode(id)!;
    const size = getMeasuredSize(id) ?? boxSize(node);
    ghost.style.width = `${size.w}px`;
    ghost.style.height = `${size.h}px`;
    board.world.insertBefore(ghost, board.nodes.root);
    const parentEl = board.nodes.element(slots.parent);
    parentEl?.classList.add("is-drop-parent");
    for (const x of ids) board.nodes.element(x)?.classList.add("is-lifted");
    root.classList.add("is-dragging", "is-reordering");
    const r: Reorder = {
      kind: "reorder", pointerId: g.pointerId, pointerType: g.pointerType, sel0: g.sel0, world0: g.world0,
      id, ids, snapshot, slots, options, k: slots.index, ghost, parentEl, release: ar.hold(),
    };
    gesture = r;
    placeGhost(r, true);
    // Siblings make room for it as it is now (selected).
    ar.preview(options[r.k], ids);
  }

  /** The slot whose place for the node is nearest where it is held. A
   *  new slot must be clearly nearer, so the preview doesn't flicker on
   *  a boundary. */
  function pickSlot(g: Reorder, dy: number): void {
    const h = restingMetrics(g.id)?.h ?? 0;
    const y0 = (g.snapshot.get(g.id) as LineageNode).position.y;
    const held = y0 + dy + h / 2;
    const dist = (k: number) => Math.abs(g.options[k].get(g.id)!.y + h / 2 - held);
    let best = g.k;
    for (let k = 0; k < g.options.length; k++) if (dist(k) < dist(best)) best = k;
    if (best === g.k || dist(best) > dist(g.k) - 8) return;
    g.k = best;
    board.arranger.preview(g.options[best], g.ids);
    placeGhost(g, false);
  }

  function placeGhost(g: Reorder, instant: boolean): void {
    const p = g.options[g.k].get(g.id);
    if (!p) return;
    if (instant) g.ghost.style.transition = "none";
    g.ghost.style.transform = `translate(${p.x}px, ${p.y}px)`;
    if (instant) {
      void g.ghost.offsetWidth;
      g.ghost.style.transition = "";
    }
  }

  function endReorder(g: Reorder, cancelled: boolean): void {
    g.ghost.remove();
    g.parentEl?.classList.remove("is-drop-parent");
    for (const x of g.ids) board.nodes.element(x)?.classList.remove("is-lifted");
    root.classList.remove("is-dragging", "is-reordering");
    g.release();
    if (!cancelled && board.reorder(g.slots, g.k)) return;
    // Back to where it was (or its place, if it was not moved).
    board.arranger.run();
  }

  function startConnect(g: Press, from: string, fromLink?: string): void {
    root.classList.add("is-connecting");
    gesture = { kind: "connect", pointerId: g.pointerId, from, fromLink, hover: null };
  }

  function dropTarget(x: number, y: number, from: string): HTMLElement | null {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>(".cn-shape");
    if (!el || el.dataset.id === from) return null;
    const s = st.get(el.dataset.id!);
    return s && (s.type === "node" || s.type === "note" || s.type === "image") ? el : null;
  }

  function onUp(e: PointerEvent, cancelled = false): void {
    if (e.pointerType === "touch") {
      touches.delete(e.pointerId);
      if (multi) {
        if (touches.size === 0) endMulti();
        return;
      }
    }
    const g = gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    gesture = null;
    if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId);
    const world = board.toWorld(e.clientX, e.clientY);
    switch (g.kind) {
      case "press":
        if (!cancelled) tap(g, e);
        return;
      case "drag":
        endDrag(g, cancelled);
        return;
      case "reorder":
        endReorder(g, cancelled);
        return;
      case "marquee":
        g.el.remove();
        return;
      case "pan":
        return;
      case "connect":
        board.edges.hidePreview();
        g.hover?.classList.remove("is-connect-target");
        root.classList.remove("is-connecting");
        if (!cancelled) finishConnect(g, e, world);
        return;
      case "resize":
        g.release();
        if (cancelled) st.patchShape(g.id, () => g.start);
        else {
          if (g.start.type === "area") st.reparent(new Set(st.shapes.map((s) => s.id)));
          board.arranger.run();
          st.recordHistory();
        }
        return;
      case "area": {
        g.el.remove();
        if (cancelled) return;
        const a = g.world0, b = world;
        const bounds = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
        if (bounds.maxX - bounds.minX < 40 || bounds.maxY - bounds.minY < 40) return;
        board.addArea(bounds);
        st.setTool("select");
        return;
      }
    }
  }

  function endDrag(g: Extract<Gesture, { kind: "drag" }>, cancelled: boolean): void {
    root.classList.remove("is-dragging");
    g.release();
    if (cancelled) {
      st.moveFromSnapshot(g.snapshot, 0, 0);
      if (g.inkIds) {
        board.ink?.updateSelectionDrag(0, 0);
        board.ink?.endSelectionDrag();
      }
      return;
    }
    if (g.inkIds) board.ink?.endSelectionDrag();
    if (g.dx || g.dy) {
      st.reparent(g.ids);
      // A map stays where it was dropped; maps it landed on make room.
      const roots = [...g.ids].filter((id) => st.get(id)?.type === "node" && !board.arranger.isPlaced(id));
      board.arranger.run({ pinned: roots });
      st.recordHistory();
    }
  }

  function finishConnect(g: Extract<Gesture, { kind: "connect" }>, e: PointerEvent, world: Point): void {
    const over = dropTarget(e.clientX, e.clientY, g.from);
    if (over) {
      const edge: Edge = { id: generateId("e"), from: g.from, to: over.dataset.id!, fromLink: g.fromLink, label: "" };
      const before = st.edges.length;
      st.addEdges([edge]);
      if (st.edges.length === before) return;
      st.recordHistory();
      board.hooks.connected(edge.id);
      return;
    }
    // Pointer capture makes e.target the board; look at what is under it.
    const under = classify(document.elementFromPoint(e.clientX, e.clientY));
    if (under.t !== "empty") return;
    // Dropped on empty canvas: a new node, connected and placed by the
    // layout, its title being edited.
    const node = board.addNode({ x: world.x + 8, y: world.y - 24 }, {}, false, false);
    st.addEdges([{ id: generateId("e"), from: g.from, to: node.id, fromLink: g.fromLink, label: "" }]);
    board.arranger.run();
    st.recordHistory();
    board.nodes.sync();
    board.editor.start(node.id, "title");
  }

  // ---------- taps ----------

  function tap(g: Press, e: PointerEvent): void {
    const now = performance.now();
    const isDouble = lastTap != null && now - lastTap.t < DOUBLE_MS && lastTap.type === g.pointerType
      && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_DIST
      && sameTarget(lastTap.target, g.target);
    lastTap = isDouble ? null : { t: now, x: e.clientX, y: e.clientY, type: g.pointerType, target: g.target };
    if (isDouble) {
      clearLinkTimer();
      doubleTap(g, e);
      return;
    }
    const t = g.target;
    const at = { x: e.clientX, y: e.clientY };
    switch (t.t) {
      case "empty": {
        if (st.tool === "note") { board.addNote(g.world0); st.setTool("select"); return; }
        if (st.tool === "node") { board.addNode({ x: g.world0.x - DEFAULT_NODE_WIDTH / 2, y: g.world0.y - 20 }); st.setTool("select"); return; }
        if (st.tool === "area") {
          board.addArea({ minX: g.world0.x - 200, minY: g.world0.y - 140, maxX: g.world0.x + 200, maxY: g.world0.y + 140 });
          st.setTool("select");
          return;
        }
        if (g.mods.shift || g.mods.mod) return;
        const area = areaAt(g.world0);
        if (area) st.setSelection([area.id]);
        else st.clearSelection();
        return;
      }
      case "shape": {
        if (g.mods.shift || g.mods.mod) { st.toggleSelected(t.id); return; }
        const s = st.get(t.id);
        if (g.wasSelected && st.selectedIds.size === 1 && t.field && s && s.type !== "draw") {
          board.editor.start(t.id, t.field, { caret: at });
          return;
        }
        st.setSelection([t.id]);
        return;
      }
      case "link": {
        if (g.mods.shift) { st.toggleSelected(t.id); return; }
        if (!st.selectedIds.has(t.id)) st.setSelection([t.id]);
        if (g.mods.mod) { board.hooks.expandLink(t.id, t.linkId, true, at); return; }
        linkTimer = window.setTimeout(() => {
          linkTimer = null;
          board.hooks.expandLink(t.id, t.linkId, false, at);
        }, LINK_CLICK_DELAY);
        return;
      }
      case "dot":
        if (!st.selectedIds.has(t.id)) st.setSelection([t.id]);
        board.hooks.expandLink(t.id, t.linkId, g.mods.mod, at);
        return;
      case "node-dot":
        st.setSelection([t.id]);
        board.hooks.expandNode(t.id, g.mods.mod, at);
        return;
      case "kind":
        if (!st.selectedIds.has(t.id)) st.setSelection([t.id]);
        board.hooks.chooseKind(t.id, at);
        return;
      case "edge":
        st.selectEdge(t.edgeId);
        return;
    }
  }

  function doubleTap(g: Press, e: PointerEvent): void {
    const t = g.target;
    const at = { x: e.clientX, y: e.clientY };
    switch (t.t) {
      case "empty":
        if (st.tool === "select") board.addNote({ x: g.world0.x - 8, y: g.world0.y - 12 });
        return;
      case "shape": {
        const s = st.get(t.id);
        if (!s || s.type === "draw" || s.type === "image") return;
        st.setSelection([t.id]);
        const field = t.field ?? (s.type === "note" ? "text" : "title");
        board.editor.start(t.id, field, { caret: t.field ? at : undefined });
        return;
      }
      case "link":
        st.setSelection([t.id]);
        board.editor.start(t.id, `link:${t.linkId}`, { caret: at });
        return;
      case "edge":
        st.selectEdge(t.edgeId);
        board.editor.startEdgeLabel(t.edgeId);
        return;
    }
  }

  function clearLinkTimer(): void {
    if (linkTimer != null) { clearTimeout(linkTimer); linkTimer = null; }
  }

  // ---------- resize ----------

  function resizeTo(g: Extract<Gesture, { kind: "resize" }>, world: Point, keepRatio: boolean): void {
    const dx = world.x - g.world0.x, dy = world.y - g.world0.y;
    const s = g.start;
    switch (s.type) {
      case "node":
        st.patchShape<LineageNode>(s.id, { width: Math.max(180, Math.round(s.width + dx)) });
        return;
      case "note": {
        const w0 = s.width ?? board.nodes.element(s.id)?.offsetWidth ?? 200;
        st.patchShape<NoteShape>(s.id, { width: Math.max(60, Math.round(w0 + dx)) });
        return;
      }
      case "area":
        st.patchShape<AreaShape>(s.id, { width: Math.max(120, s.width + dx), height: Math.max(80, s.height + dy) });
        return;
      case "image": {
        let w = Math.max(40, s.width + dx);
        let h = Math.max(40, s.height + dy);
        if (!keepRatio) {
          const r = s.width / s.height;
          if (Math.abs(dx) > Math.abs(dy)) h = w / r; else w = h * r;
        }
        st.patchShape<ImageShape>(s.id, { width: w, height: h });
        return;
      }
    }
  }

  // ---------- multi-touch ----------

  function twoTouches(): { mid: Point; dist: number } {
    const [a, b] = [...touches.values()];
    const r = root.getBoundingClientRect();
    return {
      mid: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top },
      dist: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  function startMulti(): void {
    clearLinkTimer();
    const g = gesture;
    gesture = null;
    if (g) {
      if (g.pointerId != null && root.hasPointerCapture(g.pointerId)) root.releasePointerCapture(g.pointerId);
      // Whatever the first finger selected on its way to becoming a pinch
      // is put back as it was.
      if ((g.kind === "press" || g.kind === "drag" || g.kind === "marquee") && g.pointerType === "touch" && !sameSet(g.sel0, st.selectedIds)) {
        st.setSelection(g.sel0);
      }
      if (g.kind === "drag") endDrag(g, true);
      else if (g.kind === "reorder") endReorder(g, true);
      else if (g.kind === "marquee" || g.kind === "area") g.el.remove();
      else if (g.kind === "connect") { board.edges.hidePreview(); g.hover?.classList.remove("is-connect-target"); root.classList.remove("is-connecting"); }
      else if (g.kind === "resize") { g.release(); st.patchShape(g.id, () => g.start); }
    }
    const { mid, dist } = twoTouches();
    if (multi) {
      // A third finger: restart the pinch from here, keep the tap count.
      multi = { ...multi, cam: { ...st.camera }, mid, dist, count: Math.max(multi.count, touches.size) };
      return;
    }
    multi = { cam: { ...st.camera }, mid, dist, count: touches.size, t0: performance.now(), moved: false };
  }

  // Each finger's moves arrive as separate events; evaluating on every one
  // pairs one finger's new position with the other's old one, so the
  // spread (and the zoom) wobbles. Once per frame both are current.
  let multiRaf = 0;
  function moveMulti(): void {
    if (multiRaf) return;
    multiRaf = requestAnimationFrame(() => {
      multiRaf = 0;
      applyMulti();
    });
  }

  function applyMulti(): void {
    if (!multi || touches.size < 2) return;
    const { mid, dist } = twoTouches();
    if (Math.hypot(mid.x - multi.mid.x, mid.y - multi.mid.y) > 10 || Math.abs(dist - multi.dist) > 12) multi.moved = true;
    board.applyPinch(multi.cam, multi.mid, multi.dist, mid, dist);
  }

  function endMulti(): void {
    if (multiRaf) { cancelAnimationFrame(multiRaf); multiRaf = 0; }
    const m = multi;
    multi = null;
    if (!m || m.moved || performance.now() - m.t0 > 350) return;
    if (m.count === 2) st.undo();
    else if (m.count >= 3) st.redo();
  }

  // ---------- wheel / trackpad ----------

  function onWheel(e: WheelEvent): void {
    if (classify(e.target).t === "editing") return;
    e.preventDefault();
    const r = root.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
    // A two-finger swipe or the wheel moves the canvas, up and down and
    // sideways (⇧ turns a wheel sideways). ⌘ + wheel zooms. A trackpad
    // pinch arrives as ctrl+wheel (WebKit and Chromium on macOS) and zooms
    // too, as does Ctrl + wheel on Windows and Linux.
    const pinch = e.ctrlKey;
    if ((pinch || e.metaKey) && !(e.shiftKey && !pinch)) {
      if (pinch) lastWheelPinch = performance.now();
      // A sideways swipe with ⌘ still moves sideways.
      if (!pinch && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const c = st.camera;
        board.setCamera({ ...c, x: c.x - e.deltaX * unit });
        return;
      }
      // Pinch deltas are small and fine-grained; wheel notches (Ctrl or ⌘ +
      // a mouse wheel) are ~100px.
      const dy = Math.max(-120, Math.min(120, e.deltaY * unit));
      const k = pinch && Math.abs(dy) < 50 ? 0.01 : 0.0022;
      board.zoomAt({ x: e.clientX - r.left, y: e.clientY - r.top }, Math.exp(-dy * k));
      return;
    }
    const c = st.camera;
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
    board.setCamera({ ...c, x: c.x - dx * unit, y: c.y - dy * unit });
  }

  // WebKit also reports pinches as gesture events: a trackpad pinch
  // arrives both as these and as ctrl+wheel (handled above), and on iOS a
  // two-finger touch pinch arrives both as these and as touch pointers
  // (handled by the multi-touch code, or by the ink layer in pen mode).
  // Applying more than one of them at once is what made pinching jump, so
  // gesture events only zoom when nothing else is: no fingers down and no
  // ctrl+wheel in the last moment. They are always default-prevented, so
  // the web view itself never zooms. Zoom is applied incrementally around
  // where the gesture is now, so a pan in between is kept.
  let lastWheelPinch = -Infinity;
  let gestureScale = 1;
  function onGestureStart(e: Event): void {
    e.preventDefault();
    gestureScale = 1;
  }
  function onGestureChange(e: Event): void {
    e.preventDefault();
    const ge = e as Event & { clientX: number; clientY: number; scale: number };
    const factor = ge.scale / (gestureScale || 1);
    gestureScale = ge.scale;
    if (touches.size > 0 || board.touchGestureActive() || performance.now() - lastWheelPinch < 250) return;
    if (!Number.isFinite(factor) || factor <= 0) return;
    const r = root.getBoundingClientRect();
    board.zoomAt({ x: ge.clientX - r.left, y: ge.clientY - r.top }, factor);
  }
  function onGestureEnd(e: Event): void {
    e.preventDefault();
    gestureScale = 1;
  }

  // ---------- buttons inside shapes ----------

  function onClick(e: MouseEvent): void {
    const btn = (e.target as Element | null)?.closest<HTMLElement>("button[data-action]");
    if (!btn || !root.contains(btn)) return;
    const shapeEl = btn.closest<HTMLElement>(".cn-shape");
    const id = shapeEl?.dataset.id;
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    const at = { x: e.clientX, y: e.clientY };
    switch (btn.dataset.action) {
      case "fill": board.hooks.fillNode(id); return;
      case "open-subgraph": if (btn.dataset.project) board.hooks.openProject(btn.dataset.project); return;
      case "set-ref": board.hooks.editRef(id, at); return;
      case "open-portrait": {
        const p = st.getNode(id)?.portrait;
        const href = (e.altKey && p?.credit) || p?.page;
        if (href) openLink(href, st.getNode(id)?.title);
        return;
      }
      case "remove-portrait": board.hooks.removePortrait(id); return;
      case "chat-send": {
        const input = shapeEl!.querySelector<HTMLTextAreaElement>(".cn-chat-input");
        if (input) sendChat(id, input);
        return;
      }
      case "chat-clear": board.hooks.clearChat(id); return;
      case "open-ref": {
        const s = st.get(id);
        if (btn.dataset.href) openLink(btn.dataset.href, s?.type === "node" ? s.title : undefined);
        return;
      }
      case "copy-ref": {
        const text = btn.dataset.copy;
        if (!text) return;
        void copyText(text).then((ok) => {
          board.hooks.toast(ok ? "DOI link copied" : "Could not copy");
          if (!ok) return;
          btn.classList.add("is-done");
          btn.innerHTML = I.check;
          window.setTimeout(() => { btn.classList.remove("is-done"); btn.innerHTML = I.copy; }, 1300);
        });
        return;
      }
      case "expand-node": board.hooks.expandNode(id, isPrimaryMod(e), at); return;
      case "add-link": {
        const linkId = generateId("l");
        st.patchShape<LineageNode>(id, (n) => ({ ...n, links: [...n.links, { id: linkId, label: "" }] }));
        board.nodes.sync();
        board.editor.start(id, `link:${linkId}`);
        return;
      }
      case "remove-link": {
        const linkId = btn.closest<HTMLElement>(".cn-link")?.dataset.link;
        if (!linkId) return;
        // The row is where its connections leave from: they go with it.
        st.removeEdges(st.edges.filter((ed) => ed.fromLink === linkId).map((ed) => ed.id));
        st.editNode(id, (n) => ({ ...n, links: n.links.filter((l) => l.id !== linkId) }));
        st.recordHistory();
        return;
      }
    }
  }

  // ---------- follow-up chat box ----------

  function sendChat(id: string, input: HTMLTextAreaElement): void {
    const q = input.value.trim();
    if (!q || input.disabled) return;
    input.value = "";
    fitChatInput(input);
    board.hooks.askNode(id, q);
  }

  function onChatKey(e: KeyboardEvent): void {
    const input = e.target instanceof HTMLTextAreaElement && e.target.classList.contains("cn-chat-input") ? e.target : null;
    if (!input) return;
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const id = input.closest<HTMLElement>(".cn-shape")?.dataset.id;
      if (id) sendChat(id, input);
    } else if (e.key === "Escape") {
      e.preventDefault();
      input.blur();
    }
  }

  function onChatInput(e: Event): void {
    if (e.target instanceof HTMLTextAreaElement && e.target.classList.contains("cn-chat-input")) fitChatInput(e.target);
  }

  // ---------- overlay helpers ----------

  function overlayRect(cls: string): HTMLDivElement {
    const el = document.createElement("div");
    el.className = cls;
    board.overlay.append(el);
    return el;
  }

  function placeRect(el: HTMLElement, x0: number, y0: number, x1: number, y1: number): void {
    const r = root.getBoundingClientRect();
    el.style.left = `${Math.min(x0, x1) - r.left}px`;
    el.style.top = `${Math.min(y0, y1) - r.top}px`;
    el.style.width = `${Math.abs(x1 - x0)}px`;
    el.style.height = `${Math.abs(y1 - y0)}px`;
  }

  // Esc during a drag puts everything back.
  const offCancel = board.onCancelGesture(() => {
    const g = gesture;
    if (!g || (g.kind !== "drag" && g.kind !== "reorder")) return false;
    gesture = null;
    if (root.hasPointerCapture(g.pointerId)) root.releasePointerCapture(g.pointerId);
    if (g.kind === "drag") endDrag(g, true);
    else endReorder(g, true);
    return true;
  });

  const up = (e: PointerEvent) => onUp(e);
  const cancel = (e: PointerEvent) => onUp(e, true);
  const noMenu = (e: Event) => { if (gesture || multi) e.preventDefault(); };
  root.addEventListener("pointerdown", onDown);
  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", cancel);
  root.addEventListener("wheel", onWheel, { passive: false });
  root.addEventListener("gesturestart", onGestureStart);
  root.addEventListener("gesturechange", onGestureChange);
  root.addEventListener("gestureend", onGestureEnd);
  root.addEventListener("click", onClick);
  root.addEventListener("contextmenu", noMenu);
  root.addEventListener("keydown", onChatKey);
  root.addEventListener("input", onChatInput);
  return () => {
    offCancel();
    root.removeEventListener("keydown", onChatKey);
    root.removeEventListener("input", onChatInput);
    clearLinkTimer();
    root.removeEventListener("pointerdown", onDown);
    root.removeEventListener("pointermove", onMove);
    root.removeEventListener("pointerup", up);
    root.removeEventListener("pointercancel", cancel);
    root.removeEventListener("wheel", onWheel);
    root.removeEventListener("gesturestart", onGestureStart);
    root.removeEventListener("gesturechange", onGestureChange);
    root.removeEventListener("gestureend", onGestureEnd);
    root.removeEventListener("click", onClick);
    root.removeEventListener("contextmenu", noMenu);
  };
}

function segDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function sameTarget(a: Target, b: Target): boolean {
  if (a.t !== b.t) {
    // A double-click that starts on a link and ends on its row's dot (or
    // the reverse) is still one double-click on that link.
    return false;
  }
  if (a.t === "empty") return true;
  if (a.t === "edge" && b.t === "edge") return a.edgeId === b.edgeId;
  return "id" in a && "id" in b && a.id === b.id;
}
