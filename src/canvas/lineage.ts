// Lineage view: one node's ancestors and descendants laid out in a line.
//
// A temporary view over the canvas, which is faded behind it. Generations
// are columns: every ancestor (following connections backwards) to the
// left, the node in the middle, every descendant to the right, each node
// in the column of its shortest distance. The track scrolls sideways by
// dragging, the wheel or a trackpad swipe. Nothing on the canvas moves.
//
//   click a card          follow that node's lineage instead
//   double-click a card   close the view and go to the node on the canvas
//   esc / ×               close

import type { Board } from "./board";
import type { LineageNode } from "./types";
import { createShapeElement, updateShapeElement } from "./node-view";
import { I } from "../ui/icons";

const MAX_DEPTH = 40;
const SVG_NS = "http://www.w3.org/2000/svg";

/** Generation of each node reachable from `id`: negative for ancestors,
 *  positive for descendants. A node reachable both ways keeps the side it
 *  is closer on (ancestors first on a tie). */
export function generations(board: Board, id: string): Map<string, number> {
  const st = board.state;
  const level = new Map<string, number>([[id, 0]]);
  const walk = (dir: -1 | 1) => {
    let frontier = [id];
    for (let d = 1; d <= MAX_DEPTH && frontier.length; d++) {
      const next: string[] = [];
      for (const cur of frontier) {
        const edges = dir < 0 ? st.incoming(cur) : st.outgoing(cur);
        for (const e of edges) {
          const other = dir < 0 ? e.from : e.to;
          if (level.has(other) || !st.getNode(other)) continue;
          level.set(other, dir * d);
          next.push(other);
        }
      }
      frontier = next;
    }
  };
  walk(-1);
  walk(1);
  return level;
}

export class LineageView {
  private el: HTMLDivElement | null = null;
  private track!: HTMLDivElement;
  private row!: HTMLDivElement;
  private svg!: SVGSVGElement;
  private title!: HTMLSpanElement;
  private focusId: string | null = null;
  private drag: { id: number; x: number; left: number; moved: boolean } | null = null;
  private clickTimer = 0;
  private offState: (() => void) | null = null;
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.el) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  constructor(private board: Board) {}

  get isOpen(): boolean {
    return !!this.el;
  }

  open(id: string): void {
    if (!this.board.state.getNode(id)) return;
    if (!this.el) this.build();
    this.focusId = id;
    this.render(true);
  }

  close(): void {
    if (!this.el) return;
    this.el.remove();
    this.el = null;
    this.focusId = null;
    this.offState?.();
    this.offState = null;
    window.removeEventListener("keydown", this.onKey, true);
    this.board.root.classList.remove("is-lineage");
  }

  private build(): void {
    const el = document.createElement("div");
    el.className = "cn-lineage cn-ui";
    const head = document.createElement("div");
    head.className = "cn-lineage-head";
    const icon = document.createElement("span");
    icon.className = "cn-lineage-icon";
    icon.innerHTML = I.lineage;
    this.title = document.createElement("span");
    this.title.className = "cn-lineage-title";
    const hint = document.createElement("span");
    hint.className = "cn-lineage-hint";
    hint.textContent = "click a node to follow its line · double-click to go to it";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "cn-icon-btn";
    close.title = "Close lineage view (esc)";
    close.setAttribute("aria-label", "Close lineage view");
    close.innerHTML = I.close;
    close.addEventListener("click", () => this.close());
    head.append(icon, this.title, hint, close);

    this.track = document.createElement("div");
    this.track.className = "cn-lineage-track";
    this.row = document.createElement("div");
    this.row.className = "cn-lineage-row";
    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.classList.add("cn-lineage-edges");
    this.row.append(this.svg);
    this.track.append(this.row);
    el.append(head, this.track);

    this.track.addEventListener("pointerdown", (e) => this.onDown(e));
    this.track.addEventListener("pointermove", (e) => this.onMove(e));
    this.track.addEventListener("pointerup", (e) => this.onUp(e));
    this.track.addEventListener("pointercancel", () => { this.drag = null; });
    this.track.addEventListener("wheel", (e) => {
      // A mouse wheel scrolls the line sideways; trackpads already do.
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.ctrlKey) {
        this.track.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    this.track.addEventListener("dblclick", (e) => {
      if (this.clickTimer) { clearTimeout(this.clickTimer); this.clickTimer = 0; }
      const id = this.cardAt(e.target);
      if (!id) return;
      this.close();
      this.board.focusShape(id);
    });

    // The window, not the board: the board's root would take these.
    (this.board.root.parentElement ?? document.body).append(el);
    this.el = el;
    this.board.root.classList.add("is-lineage");
    window.addEventListener("keydown", this.onKey, true);
    this.offState = this.board.state.onChange((keys) => {
      if (!keys.some((k) => k === "shapes" || k === "edges")) return;
      if (this.focusId && !this.board.state.getNode(this.focusId)) this.close();
      else this.render(false);
    });
  }

  private cardAt(t: EventTarget | null): string | null {
    return t instanceof Element ? t.closest<HTMLElement>(".cn-lineage-card")?.dataset.id ?? null : null;
  }

  // ---------- drag to scroll (touch scrolls natively) ----------

  private onDown(e: PointerEvent): void {
    if (e.pointerType === "touch" || e.button !== 0) return;
    this.drag = { id: e.pointerId, x: e.clientX, left: this.track.scrollLeft, moved: false };
  }

  private onMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 4) return;
    if (!d.moved) {
      d.moved = true;
      this.track.setPointerCapture(e.pointerId);
      this.track.classList.add("is-dragging");
    }
    this.track.scrollLeft = d.left - dx;
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    this.track.classList.remove("is-dragging");
    // A drag is not a click. Touch scrolling ends in pointercancel, so a
    // touch pointerup is a tap.
    if (d?.moved || (!d && e.pointerType !== "touch")) return;
    const id = this.cardAt(e.target);
    if (!id || id === this.focusId) return;
    // Wait for a possible double-click before rebuilding under it.
    if (this.clickTimer) clearTimeout(this.clickTimer);
    this.clickTimer = window.setTimeout(() => {
      this.clickTimer = 0;
      if (!this.el) return;
      this.focusId = id;
      this.render(true);
    }, 260);
  }

  // ---------- layout ----------

  private render(scrollToFocus: boolean): void {
    const st = this.board.state;
    const id = this.focusId;
    const focus = id ? st.getNode(id) : undefined;
    if (!id || !focus) return;
    this.title.textContent = `Lineage of ${focus.title || "untitled"}`;
    const level = generations(this.board, id);
    const columns = new Map<number, LineageNode[]>();
    for (const n of st.nodes()) {
      const l = level.get(n.id);
      if (l === undefined) continue;
      (columns.get(l) ?? columns.set(l, []).get(l)!).push(n);
    }
    // Within a column keep the canvas's top-to-bottom order.
    for (const list of columns.values()) list.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);

    const linked = new Set<string>();
    const targets = new Map<string, string>();
    for (const e of st.edges) {
      if (!e.fromLink) continue;
      linked.add(e.fromLink);
      const t = st.getNode(e.to)?.title || "Untitled";
      const prev = targets.get(e.fromLink);
      targets.set(e.fromLink, prev ? `${prev}, ${t}` : t);
    }
    const keep = this.svg;
    this.row.replaceChildren(keep);
    const order = [...columns.keys()].sort((a, b) => a - b);
    for (const l of order) {
      const col = document.createElement("div");
      col.className = "cn-lineage-col";
      col.dataset.level = String(l);
      for (const n of columns.get(l)!) {
        const card = createShapeElement(n);
        updateShapeElement(card, n, {
          selected: false, busy: null, busyLinks: new Set(), editing: null,
          linkedLinks: linked, linkTargets: targets, refPending: false, faded: false,
          chatOpen: false, chatStream: undefined,
        });
        card.style.transform = "";
        card.classList.add("cn-lineage-card");
        card.classList.toggle("is-focus", n.id === id);
        col.append(card);
      }
      this.row.append(col);
    }
    requestAnimationFrame(() => {
      this.drawEdges(level);
      if (!scrollToFocus) return;
      const card = this.row.querySelector<HTMLElement>(".cn-lineage-card.is-focus");
      if (!card) return;
      const t = this.track.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      this.track.scrollLeft += c.left + c.width / 2 - (t.left + t.width / 2);
    });
  }

  private drawEdges(level: Map<string, number>): void {
    const row = this.row.getBoundingClientRect();
    this.svg.setAttribute("width", String(this.row.scrollWidth));
    this.svg.setAttribute("height", String(this.row.scrollHeight));
    this.svg.replaceChildren();
    const rect = new Map<string, DOMRect>();
    for (const c of this.row.querySelectorAll<HTMLElement>(".cn-lineage-card")) rect.set(c.dataset.id!, c.getBoundingClientRect());
    for (const e of this.board.state.edges) {
      const lf = level.get(e.from), lt = level.get(e.to);
      if (lf === undefined || lt === undefined || lt <= lf) continue;
      const a = rect.get(e.from), b = rect.get(e.to);
      if (!a || !b) continue;
      // From the link row the connection leaves from, as on the canvas.
      const linkRow = e.fromLink
        ? this.row.querySelector<HTMLElement>(`.cn-lineage-card[data-id="${CSS.escape(e.from)}"] .cn-link[data-link="${CSS.escape(e.fromLink)}"]`)
        : null;
      const lr = linkRow?.getBoundingClientRect();
      const x1 = a.right - row.left;
      const y1 = (lr && lr.height ? lr.top + lr.height / 2 : a.top + Math.min(a.height / 2, 40)) - row.top;
      const x2 = b.left - row.left, y2 = b.top + Math.min(b.height / 2, 40) - row.top;
      const mx = (x1 + x2) / 2;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`);
      path.classList.add("cn-lineage-edge");
      this.svg.append(path);
      if (e.label && lt - lf === 1) {
        const text = document.createElementNS(SVG_NS, "text");
        text.setAttribute("x", String(mx));
        text.setAttribute("y", String((y1 + y2) / 2 - 5));
        text.setAttribute("text-anchor", "middle");
        text.classList.add("cn-lineage-label");
        text.textContent = e.label;
        this.svg.append(text);
      }
    }
  }
}
