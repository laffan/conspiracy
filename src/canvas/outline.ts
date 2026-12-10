// Right-hand outline: the lineage as an indented list of node titles, each
// with a dot in its kind's colour.
//
// A lineage is a DAG, not a tree, so a node with several parents is
// listed under each of them (marked as a repeat) rather than breaking
// the outline's nesting; a connection back to an ancestor is listed once,
// marked as a loop, and not followed.
//
// The kind filter hides nodes of the kinds switched off; their children
// move up to the nearest shown ancestor, so the lineage still reads as
// one. The panel is resized by dragging its left edge.
//
// Keyboard (once the list has focus, e.g. after clicking a row): ↑/↓ move
// through the rows, selecting and revealing each node; → unfolds a row,
// or steps into its first child; ← folds it, or steps out to its parent;
// ⌥↑/⌥↓ move the node up or down among its siblings; Return edits the
// title; Esc hands the keys back to the canvas.
//
// Dragging a row (with a mouse, or after holding a finger on it) moves
// its node among its siblings, as on the canvas (siblings.ts): a line
// shows where it will go, and the canvas shows the result as it would be.

import type { Board } from "./board";
import type { Edge, LineageNode, NodeKind, Point } from "./types";
import { siblingSlots, slotVariant, type Slots } from "./siblings";
import { I } from "../ui/icons";
import { KIND_COLORS, KIND_LABELS, KIND_ORDER, KIND_PLURALS } from "./kinds";
import { settings } from "../settings/settings";

export const OUTLINE_MIN_WIDTH = 200;
const kindOf = (n: LineageNode): NodeKind => n.kind ?? "other";

interface Row {
  key: string;
  id: string;
  /** The connection from the row's parent (none for a top row). */
  edgeId?: string;
  depth: number;
  via: string;
  /** Some ancestors between this row and the one above it are filtered out. */
  skipped: boolean;
  repeat: boolean;
  loop: boolean;
  hasChildren: boolean;
}

const MAX_ROWS = 2000;

export function buildOutline(
  nodes: LineageNode[], edges: Edge[], collapsed: Set<string>,
  shownKind: (n: LineageNode) => boolean = () => true,
): Row[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Edge[]>();
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    hasParent.add(e.to);
  }
  // Children in the order of the parent's links, then of the connections
  // (the order the canvas lays them out in).
  const edgeIndex = new Map(edges.map((e, i) => [e.id, i]));
  for (const [from, list] of out) {
    const parent = byId.get(from)!;
    const linkIndex = new Map(parent.links.map((l, i) => [l.id, i]));
    list.sort((a, b) => {
      const la = a.fromLink != null ? linkIndex.get(a.fromLink) ?? 999 : 999;
      const lb = b.fromLink != null ? linkIndex.get(b.fromLink) ?? 999 : 999;
      return la - lb || edgeIndex.get(a.id)! - edgeIndex.get(b.id)!;
    });
  }
  const byPlace = (a: LineageNode, b: LineageNode) =>
    Number(!!b.root) - Number(!!a.root) || a.position.y - b.position.y || a.position.x - b.position.x;
  const roots = nodes.filter((n) => !hasParent.has(n.id)).sort(byPlace);

  const rows: Row[] = [];
  const shown = new Set<string>();
  const visited = new Set<string>();
  /** Does `id` (or anything below it) produce a visible row? */
  const visibleBelow = new Map<string, boolean>();
  const anyVisible = (id: string, path: Set<string>): boolean => {
    if (visibleBelow.has(id)) return visibleBelow.get(id)!;
    if (shownKind(byId.get(id)!)) { visibleBelow.set(id, true); return true; }
    if (path.has(id)) return false;
    path.add(id);
    const v = (out.get(id) ?? []).some((e) => anyVisible(e.to, path));
    path.delete(id);
    visibleBelow.set(id, v);
    return v;
  };
  const walk = (id: string, depth: number, via: string, skipped: boolean, path: string[], key: string, edgeId?: string) => {
    if (rows.length >= MAX_ROWS) return;
    const loop = path.includes(id);
    const kids = out.get(id) ?? [];
    visited.add(id);
    if (!shownKind(byId.get(id)!)) {
      // Filtered out: its children take its place.
      if (loop) return;
      for (const e of kids) walk(e.to, depth, "", true, [...path, id], `${key}/${e.id}`, e.id);
      return;
    }
    const repeat = !loop && shown.has(id);
    const hasChildren = !loop && kids.some((e) => anyVisible(e.to, new Set()));
    rows.push({ key, id, edgeId, depth, via, skipped, repeat, loop, hasChildren });
    shown.add(id);
    if (loop || collapsed.has(key)) return;
    for (const e of kids) walk(e.to, depth + 1, e.label, false, [...path, id], `${key}/${e.id}`, e.id);
  };
  for (const r of roots) walk(r.id, 0, "", false, [], r.id);
  // Whatever is only reachable through a cycle.
  for (const n of nodes.slice().sort(byPlace)) if (!visited.has(n.id)) walk(n.id, 0, "", false, [], n.id);
  return rows;
}

export class OutlinePanel {
  readonly el: HTMLElement;
  private list: HTMLDivElement;
  private count: HTMLSpanElement;
  private filter: HTMLDivElement;
  private filterKey = "";
  private collapsed = new Set<string>();
  /** The rows as last rendered, and the one the keyboard is on. */
  private rows: Row[] = [];
  private cursorKey: string | null = null;
  private queued = false;
  private visible = false;
  private off: () => void;
  private offCancel: () => void;
  /** A row being pressed or dragged. */
  private drag: RowDrag | null = null;
  /** The click that ends a drag is not a click on the row. */
  private swallowClick = false;

  constructor(parent: HTMLElement, private board: Board, onClose: () => void) {
    this.el = document.createElement("aside");
    this.el.className = "cn-outline cn-ui";
    const head = document.createElement("header");
    const title = document.createElement("span");
    title.className = "cn-outline-title";
    title.textContent = "Outline";
    this.count = document.createElement("span");
    this.count.className = "cn-outline-count";
    const close = document.createElement("button");
    close.className = "cn-icon-btn";
    close.title = "Hide outline";
    close.innerHTML = I.close;
    close.addEventListener("click", onClose);
    head.append(title, this.count, close);
    this.filter = document.createElement("div");
    this.filter.className = "cn-outline-filter";
    this.filter.addEventListener("click", (e) => this.onFilterClick(e));
    this.list = document.createElement("div");
    this.list.className = "cn-outline-list";
    this.list.tabIndex = 0;
    this.list.setAttribute("role", "tree");
    this.list.setAttribute("aria-label", "Outline");
    this.list.addEventListener("keydown", (e) => this.onKey(e));
    const grip = document.createElement("div");
    grip.className = "cn-outline-resize";
    grip.title = "Drag to resize · double-click to reset";
    this.installResize(grip);
    this.el.append(grip, head, this.filter, this.list);
    parent.append(this.el);
    this.applyWidth(settings.value.outlineWidth);

    this.off = board.onRender((keys) => {
      if (keys.has("shapes") || keys.has("edges") || keys.has("selectedIds")) this.schedule();
    });
    this.list.addEventListener("click", (e) => this.onClick(e));
    this.list.addEventListener("dblclick", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".cn-outline-row");
      if (!row) return;
      this.board.focusShape(row.dataset.id!);
      this.board.editor.start(row.dataset.id!, "title", { selectAll: true });
    });
    this.list.addEventListener("pointerover", (e) => this.hover((e.target as Element).closest<HTMLElement>(".cn-outline-row")?.dataset.id ?? null));
    this.list.addEventListener("pointerleave", () => this.hover(null));
    this.list.addEventListener("pointerdown", (e) => this.onRowDown(e));
    this.list.addEventListener("pointermove", (e) => this.onRowMove(e));
    this.list.addEventListener("pointerup", (e) => this.onRowUp(e, false));
    this.list.addEventListener("pointercancel", (e) => this.onRowUp(e, true));
    // A finger that has picked a row up drags it instead of scrolling.
    this.list.addEventListener("touchmove", (e) => { if (this.drag?.started) e.preventDefault(); }, { passive: false });
    this.offCancel = board.onCancelGesture(() => {
      if (!this.drag?.started) return false;
      this.endRowDrag(true);
      return true;
    });
  }

  // ---------- dragging rows ----------

  private onRowDown(e: PointerEvent): void {
    if (e.button !== 0 || this.drag) return;
    const target = e.target as Element;
    const el = target.closest<HTMLElement>(".cn-outline-row");
    if (!el || target.closest(".cn-outline-toggle")) return;
    const row = this.rows.find((r) => r.key === el.dataset.key);
    // Rows shown under a filtered-out parent stay where they are.
    if (!row?.edgeId || row.skipped) return;
    const touch = e.pointerType !== "mouse";
    this.drag = { pointerId: e.pointerId, row, x0: e.clientX, y0: e.clientY, touch, started: false, timer: 0 };
    // Fingers and the Pencil scroll the list: they pick a row up by
    // holding still on it.
    if (touch) this.drag.timer = window.setTimeout(() => this.beginRowDrag(), 320);
  }

  private onRowMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) {
      const moved = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
      if (d.touch) {
        if (moved > 8) this.endRowDrag(true);
        return;
      }
      if (moved < 4) return;
      this.beginRowDrag();
      if (!this.drag?.started) return;
    }
    e.preventDefault();
    this.moveRowDrag(e.clientY);
  }

  private onRowUp(e: PointerEvent, cancelled: boolean): void {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    this.endRowDrag(cancelled);
  }

  private beginRowDrag(): void {
    const d = this.drag;
    if (!d || d.started) return;
    const b = this.board;
    b.arranger.settle();
    const slots = siblingSlots(b.state, d.row.edgeId!);
    const lines = slots ? this.slotLines(d.row, slots) : [];
    if (!slots || lines.filter(Number.isFinite).length < 2) {
      this.drag = null;
      return;
    }
    d.started = true;
    d.slots = slots;
    d.lines = lines;
    d.k = slots.index;
    d.options = slots.units.map((_, k) => b.arranger.compute(slotVariant(b.state, slots, k)).pos);
    d.release = b.arranger.hold();
    try { this.list.setPointerCapture(d.pointerId); } catch { /* already released */ }
    this.list.classList.add("is-dragging");
    this.list.querySelector(`.cn-outline-row[data-key="${CSS.escape(d.row.key)}"]`)?.classList.add("is-dragged");
    d.line = document.createElement("div");
    d.line.className = "cn-outline-drop";
    d.line.style.left = `${8 + d.row.depth * 14 + 18}px`;
    this.list.append(d.line);
    this.placeRowLine(d);
    if (d.touch) navigator.vibrate?.(10);
  }

  /** Where the line goes for each slot, in the list's scrolled content
   *  (NaN where a slot's neighbours are not shown). */
  private slotLines(row: Row, slots: Slots): number[] {
    const st = this.board.state;
    const parentKey = row.key.slice(0, row.key.lastIndexOf("/"));
    const edges = new Map(st.edges.map((e) => [e.id, e]));
    const unitOf = (r: Row) => (!r.edgeId ? null : slots.mode === "edge" ? r.edgeId : edges.get(r.edgeId)?.fromLink ?? null);
    const els = Array.from(this.list.querySelectorAll<HTMLElement>(".cn-outline-row"));
    const spans = new Map<string, { top: number; bottom: number }>();
    for (let i = 0; i < this.rows.length && i < els.length; i++) {
      const r = this.rows[i];
      if (r.depth !== row.depth || r.skipped || r.key.slice(0, r.key.lastIndexOf("/")) !== parentKey) continue;
      const u = unitOf(r);
      if (u == null || !slots.units.includes(u)) continue;
      // A row's span runs to the next row no deeper than it.
      let j = i + 1;
      while (j < this.rows.length && this.rows[j].depth > r.depth) j++;
      const last = els[els.length - 1];
      const top = els[i].offsetTop;
      const bottom = j < els.length ? els[j].offsetTop : last.offsetTop + last.offsetHeight;
      const span = spans.get(u);
      spans.set(u, span ? { top: Math.min(span.top, top), bottom: Math.max(span.bottom, bottom) } : { top, bottom });
    }
    const moving = slots.units[slots.index];
    const rest = slots.units.filter((u) => u !== moving);
    return slots.units.map((_, k) => {
      if (k === slots.index) return spans.get(moving)?.top ?? NaN;
      if (k < rest.length) return spans.get(rest[k])?.top ?? NaN;
      return spans.get(rest[rest.length - 1])?.bottom ?? NaN;
    });
  }

  private moveRowDrag(clientY: number): void {
    const d = this.drag;
    if (!d?.started || !d.lines || d.k == null) return;
    const r = this.list.getBoundingClientRect();
    // Near the top or bottom edge, the list scrolls.
    if (clientY < r.top + 28) this.list.scrollTop -= 10;
    else if (clientY > r.bottom - 28) this.list.scrollTop += 10;
    const y = clientY - r.top + this.list.scrollTop;
    const dist = (k: number) => (Number.isFinite(d.lines![k]) ? Math.abs(d.lines![k] - y) : Infinity);
    let best = d.k;
    for (let k = 0; k < d.lines.length; k++) if (dist(k) < dist(best)) best = k;
    if (best === d.k || dist(best) > dist(d.k) - 4) return;
    d.k = best;
    this.placeRowLine(d);
    const pos = d.options?.[best];
    if (pos) this.board.arranger.preview(pos, new Set());
  }

  private placeRowLine(d: RowDrag): void {
    if (!d.line || !d.lines || d.k == null) return;
    d.line.style.top = `${d.lines[d.k]}px`;
  }

  private endRowDrag(cancelled: boolean): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    clearTimeout(d.timer);
    if (!d.started) return;
    this.swallowClick = true;
    window.setTimeout(() => { this.swallowClick = false; }, 0);
    try { if (this.list.hasPointerCapture(d.pointerId)) this.list.releasePointerCapture(d.pointerId); } catch { /* gone */ }
    d.line?.remove();
    this.list.classList.remove("is-dragging");
    d.release?.();
    const b = this.board;
    if (cancelled || !d.slots || d.k == null || !b.reorder(d.slots, d.k)) b.arranger.run();
    this.render();
  }

  // ---------- width ----------

  private applyWidth(w: number): void {
    document.documentElement.style.setProperty("--outline-w", `${this.clampWidth(w)}px`);
  }

  private clampWidth(w: number): number {
    return Math.round(Math.max(OUTLINE_MIN_WIDTH, Math.min(w, window.innerWidth * 0.6)));
  }

  private installResize(grip: HTMLElement): void {
    let start: { x: number; w: number; id: number } | null = null;
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      start = { x: e.clientX, w: this.el.getBoundingClientRect().width, id: e.pointerId };
      document.documentElement.classList.add("is-resizing-outline");
    });
    grip.addEventListener("pointermove", (e) => {
      if (!start || e.pointerId !== start.id) return;
      this.applyWidth(start.w + (start.x - e.clientX));
    });
    const end = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const w = this.clampWidth(start.w + (start.x - e.clientX));
      start = null;
      document.documentElement.classList.remove("is-resizing-outline");
      settings.update({ outlineWidth: w });
    };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", () => {
      settings.update({ outlineWidth: 280 });
      this.applyWidth(280);
    });
    window.addEventListener("resize", () => this.applyWidth(settings.value.outlineWidth));
  }

  // ---------- kind filter ----------

  private hiddenKinds(): Set<string> {
    return new Set(settings.value.outlineHiddenKinds);
  }

  private onFilterClick(e: MouseEvent): void {
    const chip = (e.target as Element).closest<HTMLElement>("[data-kind]");
    if (!chip) return;
    const kind = chip.dataset.kind!;
    const present = this.presentKinds();
    let hidden = this.hiddenKinds();
    if (kind === "*") {
      hidden = new Set();
    } else if (e.altKey || e.metaKey) {
      // ⌥/⌘-click: only this kind.
      hidden = new Set(present.filter((k) => k !== kind));
    } else if (hidden.has(kind)) {
      hidden.delete(kind);
    } else {
      hidden.add(kind);
    }
    settings.update({ outlineHiddenKinds: [...hidden] });
    this.applyFade();
    this.render();
  }

  /** While the outline is open, kinds it hides fade on the canvas. */
  private applyFade(): void {
    this.board.state.setFadedKinds(this.visible ? this.hiddenKinds() : []);
  }

  private presentKinds(): NodeKind[] {
    const have = new Set(this.board.state.nodes().map(kindOf));
    return KIND_ORDER.filter((k) => have.has(k));
  }

  private renderFilter(nodes: LineageNode[]): void {
    const counts = new Map<NodeKind, number>();
    for (const n of nodes) counts.set(kindOf(n), (counts.get(kindOf(n)) ?? 0) + 1);
    const kinds = KIND_ORDER.filter((k) => counts.has(k));
    const hidden = this.hiddenKinds();
    const key = JSON.stringify([kinds.map((k) => [k, counts.get(k)]), [...hidden].sort()]);
    if (key === this.filterKey) return;
    this.filterKey = key;
    this.filter.replaceChildren();
    this.filter.classList.toggle("is-empty", kinds.length < 2);
    for (const k of kinds) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cn-outline-chip";
      b.dataset.kind = k;
      b.classList.toggle("is-off", hidden.has(k));
      b.setAttribute("aria-pressed", String(!hidden.has(k)));
      b.title = `${hidden.has(k) ? "Show" : "Hide"} ${KIND_PLURALS[k].toLowerCase()} · ⌥-click to show only these`;
      const dot = document.createElement("span");
      dot.className = "cn-kind-dot";
      dot.style.background = KIND_COLORS[k];
      const label = document.createElement("span");
      label.textContent = KIND_PLURALS[k];
      const n = document.createElement("span");
      n.className = "cn-outline-chip-count";
      n.textContent = String(counts.get(k));
      b.append(dot, label, n);
      this.filter.append(b);
    }
    if (kinds.some((k) => hidden.has(k))) {
      const all = document.createElement("button");
      all.type = "button";
      all.className = "cn-outline-chip cn-outline-chip-all";
      all.dataset.kind = "*";
      all.textContent = "Show all";
      this.filter.append(all);
    }
  }

  setVisible(on: boolean): void {
    this.visible = on;
    this.applyFade();
    this.el.classList.toggle("is-open", on);
    if (on) this.schedule();
  }

  private hovered: string | null = null;
  private hover(id: string | null): void {
    if (id === this.hovered) return;
    if (this.hovered) this.board.nodes.element(this.hovered)?.classList.remove("is-outline-hover");
    this.hovered = id;
    if (id) this.board.nodes.element(id)?.classList.add("is-outline-hover");
  }

  private onClick(e: MouseEvent): void {
    if (this.swallowClick) return;
    const row = (e.target as Element).closest<HTMLElement>(".cn-outline-row");
    if (!row) return;
    if ((e.target as Element).closest(".cn-outline-toggle")) {
      const key = row.dataset.key!;
      if (this.collapsed.has(key)) this.collapsed.delete(key); else this.collapsed.add(key);
      this.render();
      return;
    }
    const id = row.dataset.id!;
    this.cursorKey = row.dataset.key!;
    this.list.focus({ preventScroll: true });
    if (e.shiftKey) this.board.state.toggleSelected(id);
    else this.board.focusShape(id);
    this.markCursor();
  }

  // ---------- keyboard ----------

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape" && this.drag?.started) {
      e.preventDefault();
      e.stopPropagation();
      this.endRowDrag(true);
      return;
    }
    // ⌥↑ / ⌥↓: move the node among its siblings.
    if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      const cur = this.rows.find((r) => r.key === this.cursorKey);
      if (!cur?.edgeId || cur.skipped) return;
      this.board.arranger.settle();
      const slots = siblingSlots(this.board.state, cur.edgeId);
      const k = slots ? slots.index + (e.key === "ArrowUp" ? -1 : 1) : -1;
      if (slots && k >= 0 && k < slots.units.length) this.board.reorder(slots, k);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = this.rows;
    if (!rows.length) return;
    let i = rows.findIndex((r) => r.key === this.cursorKey);
    const cur = i >= 0 ? rows[i] : null;
    const go = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      this.cursorKey = r.key;
      this.reveal(r.id);
      this.markCursor();
    };
    switch (e.key) {
      case "ArrowDown":
        go(cur ? i + 1 : 0);
        break;
      case "ArrowUp":
        go(cur ? i - 1 : rows.length - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "ArrowRight":
        if (!cur) { go(0); break; }
        if (cur.hasChildren && this.collapsed.has(cur.key)) {
          this.collapsed.delete(cur.key);
          this.render();
        } else if (cur.hasChildren && rows[i + 1]?.depth > cur.depth) {
          go(i + 1);
        }
        break;
      case "ArrowLeft":
        if (!cur) { go(0); break; }
        if (cur.hasChildren && !this.collapsed.has(cur.key)) {
          this.collapsed.add(cur.key);
          this.render();
        } else {
          while (--i >= 0 && rows[i].depth >= cur.depth);
          if (i >= 0) go(i);
        }
        break;
      case "Enter":
        if (!cur) return;
        this.board.focusShape(cur.id);
        this.board.editor.start(cur.id, "title", { selectAll: true });
        break;
      case "Escape":
        this.list.blur();
        this.board.root.focus({ preventScroll: true });
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /** Select a node and bring it into view only if it is not already. */
  private reveal(id: string): void {
    const s = this.board.state.get(id);
    if (!s) return;
    const v = this.board.viewportWorld();
    const el = this.board.nodes.element(id);
    const w = el?.offsetWidth ?? 0, h = el?.offsetHeight ?? 0;
    const { x, y } = s.type === "node" ? s.position : { x: v.minX, y: v.minY };
    // The outline covers the right of the canvas; count only what is left.
    const covered = this.el.getBoundingClientRect().width / this.board.state.camera.zoom;
    const inView = x >= v.minX && y >= v.minY && x + w <= v.maxX - covered && y + h <= v.maxY;
    if (inView) this.board.state.setSelection([id]);
    else this.board.focusShape(id);
  }

  private markCursor(): void {
    for (const el of this.list.querySelectorAll<HTMLElement>(".cn-outline-row.is-cursor")) el.classList.remove("is-cursor");
    if (!this.cursorKey) return;
    const el = this.list.querySelector<HTMLElement>(`.cn-outline-row[data-key="${CSS.escape(this.cursorKey)}"]`);
    if (!el) return;
    el.classList.add("is-cursor");
    el.scrollIntoView({ block: "nearest" });
  }

  private schedule(): void {
    if (!this.visible || this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.render();
    });
  }

  render(): void {
    // The rows stay as they are while one is being dragged.
    if (this.drag?.started) return;
    const st = this.board.state;
    const nodes = st.nodes();
    const hidden = this.hiddenKinds();
    this.renderFilter(nodes);
    const rows = buildOutline(nodes, st.edges, this.collapsed, (n) => !hidden.has(kindOf(n)));
    this.rows = rows;
    // Keep the keyboard cursor on the node selected on the canvas.
    const cursorRow = rows.find((r) => r.key === this.cursorKey);
    if (st.selectedIds.size === 1) {
      const [sel] = st.selectedIds;
      if (cursorRow?.id !== sel) this.cursorKey = rows.find((r) => r.id === sel)?.key ?? this.cursorKey;
    }
    if (!rows.some((r) => r.key === this.cursorKey)) this.cursorKey = null;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const shownCount = hidden.size ? nodes.filter((n) => !hidden.has(kindOf(n))).length : nodes.length;
    this.count.textContent = !nodes.length ? "" : shownCount === nodes.length ? String(nodes.length) : `${shownCount} of ${nodes.length}`;
    const frag = document.createDocumentFragment();
    for (const r of rows) {
      const n = byId.get(r.id)!;
      const row = document.createElement("div");
      row.className = "cn-outline-row";
      row.dataset.id = r.id;
      row.dataset.key = r.key;
      row.style.paddingLeft = `${8 + r.depth * 14}px`;
      row.setAttribute("role", "treeitem");
      if (r.hasChildren) row.setAttribute("aria-expanded", String(!this.collapsed.has(r.key)));
      row.classList.toggle("is-cursor", r.key === this.cursorKey);
      row.classList.toggle("is-selected", st.selectedIds.has(r.id));
      row.classList.toggle("is-repeat", r.repeat);
      row.classList.toggle("is-loop", r.loop);
      row.classList.toggle("is-root", !!n.root);
      const toggle = document.createElement("span");
      toggle.className = "cn-outline-toggle";
      if (r.hasChildren) {
        toggle.innerHTML = I.chevronDown;
        toggle.classList.toggle("is-collapsed", this.collapsed.has(r.key));
      }
      row.append(toggle);
      if (r.via || r.skipped) {
        const via = document.createElement("span");
        via.className = "cn-outline-via";
        via.textContent = r.via || "…";
        if (r.skipped) via.title = "Through nodes hidden by the filter";
        row.append(via);
      }
      const dot = document.createElement("span");
      dot.className = "cn-kind-dot";
      dot.style.background = KIND_COLORS[kindOf(n)];
      dot.title = KIND_LABELS[kindOf(n)];
      row.append(dot);
      const label = document.createElement("span");
      label.className = "cn-outline-label";
      label.textContent = n.title || "Untitled";
      if (!n.title) label.classList.add("is-empty");
      row.append(label);
      if (r.repeat || r.loop) {
        const mark = document.createElement("span");
        mark.className = "cn-outline-mark";
        mark.textContent = r.loop ? "↺" : "↗";
        mark.title = r.loop ? "Leads back to an earlier node" : "Also listed under another parent";
        row.append(mark);
      }
      frag.append(row);
    }
    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cn-outline-empty";
      empty.textContent = nodes.length ? "Nothing of the kinds shown." : "No nodes yet.";
      frag.append(empty);
    }
    this.list.replaceChildren(frag);
  }

  destroy(): void {
    this.off();
    this.offCancel();
    this.el.remove();
  }
}

interface RowDrag {
  pointerId: number;
  row: Row;
  x0: number;
  y0: number;
  /** Not a mouse: picked up by holding still. */
  touch: boolean;
  timer: number;
  started: boolean;
  slots?: Slots;
  /** The line's place for each slot. */
  lines?: number[];
  k?: number;
  /** The canvas laid out with the node in each slot. */
  options?: Map<string, Point>[];
  line?: HTMLDivElement;
  release?: () => void;
}
