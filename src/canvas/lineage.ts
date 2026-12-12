// Lineage view: one node's ancestors and descendants laid out in a line.
//
// A temporary view over the canvas, which is faded behind it. Generations
// are columns: every ancestor (following connections backwards) to the
// left, the node in the middle, every descendant to the right, each node
// in the column of its shortest distance. The track scrolls sideways by
// dragging, the wheel or a trackpad swipe. Nothing on the canvas moves.
//
//   click a card          select it: its follow-up chat opens, as on the canvas
//   double-click a card   follow that node's lineage instead
//   Show on canvas        close the view and go to the selected node
//   esc / ×               close

import type { Board } from "./board";
import type { LineageNode } from "./types";
import { createShapeElement, fitChatInput, updateShapeElement } from "./node-view";
import { linkInfo } from "./node-layer";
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
  /** The selected card, also the canvas's selection: its chat is open. */
  private selectedId: string | null = null;
  /** Cards kept between renders, so a chat being typed in survives. */
  private cards = new Map<string, HTMLElement>();
  private level = new Map<string, number>();
  private edgeFrame = 0;
  private drag: { id: number; x: number; left: number; moved: boolean } | null = null;
  private offState: (() => void) | null = null;
  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.el) return;
    e.preventDefault();
    e.stopPropagation();
    // Esc in a chat box leaves the box; otherwise it closes the view.
    if (isChatInput(e.target)) e.target.blur();
    else this.close();
  };

  constructor(private board: Board) {}

  get isOpen(): boolean {
    return !!this.el;
  }

  open(id: string): void {
    if (!this.board.state.getNode(id)) return;
    this.board.timeline.close();
    if (!this.el) this.build();
    this.focusId = id;
    // The node selected on the canvas stays selected here.
    const sel = [...this.board.state.selectedIds];
    this.selectedId = sel.length === 1 ? sel[0] : null;
    this.render(true);
  }

  close(): void {
    if (!this.el) return;
    this.el.remove();
    this.el = null;
    this.focusId = null;
    this.selectedId = null;
    this.cards.clear();
    cancelAnimationFrame(this.edgeFrame);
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
    hint.textContent = "click a node to chat with it · double-click to follow its line";
    const go = document.createElement("button");
    go.type = "button";
    go.className = "cn-btn cn-btn-ghost cn-btn-small cn-lineage-go";
    go.title = "Close the lineage view and go to the selected node on the canvas";
    go.textContent = "Show on canvas";
    go.addEventListener("click", () => {
      const id = this.selectedId ?? this.focusId;
      this.close();
      if (id) this.board.focusShape(id);
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "cn-icon-btn";
    close.title = "Close lineage view (esc)";
    close.setAttribute("aria-label", "Close lineage view");
    close.innerHTML = I.close;
    close.addEventListener("click", () => this.close());
    head.append(icon, this.title, hint, go, close);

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
      // A swipe scrolls both ways, as on the canvas. Up-and-down scrolling
      // with nothing to scroll up or down moves along the line instead, so
      // a mouse wheel reaches it.
      const t = this.track;
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (t.scrollHeight > t.clientHeight + 1 && !e.shiftKey) return;
      t.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      e.preventDefault();
    }, { passive: false });
    this.track.addEventListener("dblclick", (e) => {
      if (inChat(e.target)) return;
      const id = this.cardAt(e.target);
      if (!id || id === this.focusId) return;
      this.focusId = id;
      this.render(true);
    });
    // The chat in the selected card (the canvas's own handlers are on the
    // board, which this view sits outside of).
    this.track.addEventListener("click", (e) => {
      const btn = e.target instanceof Element ? e.target.closest<HTMLElement>("button[data-action]") : null;
      const id = btn ? this.cardAt(btn) : null;
      if (!btn || !id) return;
      e.preventDefault();
      if (btn.dataset.action === "chat-send") {
        const input = btn.closest(".cn-chat")?.querySelector<HTMLTextAreaElement>(".cn-chat-input");
        if (input) this.send(id, input);
      } else if (btn.dataset.action === "chat-clear") {
        this.board.hooks.clearChat(id);
      }
    });
    this.track.addEventListener("keydown", (e) => {
      if (!isChatInput(e.target) || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      const id = this.cardAt(e.target);
      if (id) this.send(id, e.target);
    });
    this.track.addEventListener("input", (e) => {
      if (isChatInput(e.target)) fitChatInput(e.target);
    });

    // The window, not the board: the board's root would take these.
    (this.board.root.parentElement ?? document.body).append(el);
    this.el = el;
    this.board.root.classList.add("is-lineage");
    window.addEventListener("keydown", this.onKey, true);
    this.offState = this.board.state.onChange((keys) => {
      if (keys.some((k) => k === "shapes" || k === "edges")) {
        if (this.focusId && !this.board.state.getNode(this.focusId)) this.close();
        else this.render(false);
      } else if (keys.includes("busy")) {
        // An answer streaming in.
        this.refresh();
      }
    });
  }

  private send(id: string, input: HTMLTextAreaElement): void {
    const q = input.value.trim();
    if (!q || input.disabled) return;
    input.value = "";
    fitChatInput(input);
    this.board.hooks.askNode(id, q);
  }

  private select(id: string | null): void {
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.board.state.setSelection(id ? [id] : []);
    this.refresh();
  }

  private cardAt(t: EventTarget | null): string | null {
    return t instanceof Element ? t.closest<HTMLElement>(".cn-lineage-card")?.dataset.id ?? null : null;
  }

  // ---------- drag to scroll (touch scrolls natively) ----------

  private onDown(e: PointerEvent): void {
    if (e.pointerType === "touch" || e.button !== 0 || inChat(e.target)) return;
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
    if (d?.moved || (!d && e.pointerType !== "touch") || inChat(e.target)) return;
    // A card selects it; the space between cards clears the selection.
    this.select(this.cardAt(e.target));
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

    if (this.selectedId && !level.has(this.selectedId)) this.selectedId = null;
    this.level = level;

    // Moving the chat box being typed in takes the focus from it: give it back.
    const active = document.activeElement;
    const typing = isChatInput(active) && this.row.contains(active)
      ? { id: this.cardAt(active), start: active.selectionStart, end: active.selectionEnd }
      : null;

    const keep = this.svg;
    this.row.replaceChildren(keep);
    const cards = new Map<string, HTMLElement>();
    const order = [...columns.keys()].sort((a, b) => a - b);
    for (const l of order) {
      const col = document.createElement("div");
      col.className = "cn-lineage-col";
      col.dataset.level = String(l);
      for (const n of columns.get(l)!) {
        const card = this.cards.get(n.id) ?? createShapeElement(n);
        card.classList.add("cn-lineage-card");
        cards.set(n.id, card);
        col.append(card);
      }
      this.row.append(col);
    }
    this.cards = cards;
    this.refresh(false);
    if (typing?.id) {
      const input = cards.get(typing.id)?.querySelector<HTMLTextAreaElement>(".cn-chat-input");
      if (input && !input.disabled) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(typing.start, typing.end);
      }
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

  /** Brings every card up to date in place: selection, chat, content. */
  private refresh(redraw = true): void {
    const st = this.board.state;
    const { linked, targets, relations } = linkInfo(st);
    for (const [nid, card] of this.cards) {
      const n = st.getNode(nid);
      if (!n) continue;
      const selected = nid === this.selectedId;
      updateShapeElement(card, n, {
        selected, busy: null, busyLinks: new Set(), editing: null,
        linkedLinks: linked, linkTargets: targets, linkRelations: relations, subgraphs: [], refPending: false, faded: false,
        chatOpen: selected, chatStream: st.chatStreams.get(nid),
      });
      card.style.transform = "";
      card.classList.toggle("is-focus", nid === this.focusId);
    }
    if (!redraw) return;
    // A card that grew (its chat opened, an answer came in) moves the lines.
    cancelAnimationFrame(this.edgeFrame);
    this.edgeFrame = requestAnimationFrame(() => this.drawEdges(this.level));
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

function isChatInput(t: EventTarget | null): t is HTMLTextAreaElement {
  return t instanceof HTMLTextAreaElement && t.classList.contains("cn-chat-input");
}

function inChat(t: EventTarget | null): boolean {
  return t instanceof Element && !!t.closest(".cn-chat");
}
