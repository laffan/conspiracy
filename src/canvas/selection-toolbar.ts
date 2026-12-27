// A small floating toolbar above the current selection: align and
// distribute (as in Hush's selection toolbar; for what can be put
// anywhere — notes, images, areas, and maps by their roots), wrap in an
// area, turn a note into a card, the AI actions for a single node, and delete. For a selected
// edge: edit or suggest its label, reverse it, delete it.

import type { Board } from "./board";
import type { Bounds } from "./types";
import { getShapeBounds, unionBounds } from "./utils";
import { I } from "../ui/icons";
import { isPrimaryMod } from "../platform/env";
import { bezier } from "./edge-geometry";
import { needsFill } from "./node-view";

interface Btn {
  icon: string;
  title: string;
  run: (e: MouseEvent) => void;
  cls?: string;
  /** Pressing it leaves a field being edited as it is; `run` sees to it. */
  keepsEdit?: boolean;
}

export class SelectionToolbar {
  readonly el: HTMLDivElement;
  private queued = false;
  private signature = "";
  private off: () => void;

  constructor(parent: HTMLElement, private board: Board) {
    this.el = document.createElement("div");
    this.el.className = "cn-seltool cn-ui is-hidden";
    parent.append(this.el);
    this.off = board.onRender((keys) => {
      if (["selectedIds", "shapes", "edges", "camera", "viewport", "sizes", "tool", "busy"].some((k) => keys.has(k))) this.schedule();
    });
    this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
  }

  private schedule(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.update();
    });
  }

  private buttons(): Btn[] {
    const b = this.board;
    const st = b.state;
    if (st.selectedEdgeId) {
      const id = st.selectedEdgeId;
      return [
        { icon: I.edit, title: "Edit label (↩)", run: () => b.editor.startEdgeLabel(id) },
        { icon: I.sparkle, title: "Suggest a label", run: () => b.hooks.suggestLabel(id) },
        { icon: I.swap, title: "Reverse direction", run: () => {
          const e = st.edges.find((x) => x.id === id);
          if (!e) return;
          st.patchEdge(id, { from: e.to, to: e.from, fromLink: undefined });
          st.recordHistory();
        } },
        { icon: I.trash, title: "Delete connection (⌫)", run: () => b.deleteSelection(), cls: "is-danger" },
      ];
    }
    const sel = st.selectedShapes();
    if (sel.length === 0) return [];
    const out: Btn[] = [];
    const nodes = sel.filter((s) => s.type === "node");
    if (sel.length === 1 && nodes.length === 1) {
      const id = nodes[0].id;
      if (needsFill(nodes[0])) {
        out.push({ icon: I.sparkle, title: "Fill in with AI (⌘↩ in the title)", run: () => b.hooks.fillNode(id) });
      }
      out.push(
        { icon: I.branch, title: "Generate connections (⌘-click to give instructions)", run: (e) => b.hooks.expandNode(id, isPrimaryMod(e), { x: e.clientX, y: e.clientY }) },
        { icon: I.lineage, title: "Lineage view: its ancestors and descendants in a line (⇧L)", run: () => b.lineage.open(id) },
        { icon: I.subgraph, title: "Create subgraph: a new graph built from this node, linked to this one", run: () => b.hooks.createSubgraph(id) },
      );
    }
    if (sel.length === 1 && sel[0].type === "note") {
      const id = sel[0].id;
      out.push({ icon: I.node, title: "Convert to card: this text becomes its summary", run: () => b.noteToCard(id), keepsEdit: true });
    }
    const free = b.freeSelection().length;
    if (free >= 2) {
      out.push(
        { icon: I.alignLeft, title: "Align left", run: () => b.align("left") },
        { icon: I.alignCenter, title: "Align centres", run: () => b.align("center") },
        { icon: I.alignRight, title: "Align right", run: () => b.align("right") },
        { icon: I.alignTop, title: "Align top", run: () => b.align("top") },
        { icon: I.alignMiddle, title: "Align middles", run: () => b.align("middle") },
        { icon: I.alignBottom, title: "Align bottom", run: () => b.align("bottom") },
      );
    }
    if (free >= 3) {
      out.push(
        { icon: I.distH, title: "Distribute horizontally", run: () => b.distribute("horizontal") },
        { icon: I.distV, title: "Distribute vertically", run: () => b.distribute("vertical") },
      );
    }
    if (sel.length >= 1 && !(sel.length === 1 && sel[0].type === "area")) {
      out.push({ icon: I.area, title: "Wrap in an area (⌘G)", run: () => b.wrapSelectionInArea() });
    }
    out.push({ icon: I.trash, title: "Delete (⌫)", run: () => b.deleteSelection(), cls: "is-danger" });
    return out;
  }

  private anchor(): Bounds | null {
    const st = this.board.state;
    if (st.selectedEdgeId) {
      const g = this.board.edges.geometryOf(st.selectedEdgeId);
      if (!g) return null;
      const m = bezier(g, 0.5);
      return { minX: m.x, minY: m.y - 14, maxX: m.x, maxY: m.y + 14 };
    }
    return unionBounds(st.selectedShapes().map(getShapeBounds));
  }

  update(): void {
    const st = this.board.state;
    const b = this.anchor();
    const hidden = !b || st.tool === "pen" || this.board.editor.active?.kind === "edge";
    this.el.classList.toggle("is-hidden", hidden);
    if (hidden || !b) return;
    const one = st.selectedIds.size === 1 ? st.getNode([...st.selectedIds][0]) : undefined;
    const sig = `${st.selectedEdgeId}|${st.selectedShapes().map((s) => `${s.id}:${s.type}`).join(",")}|${st.edges.length}|${one ? needsFill(one) : ""}`;
    if (sig !== this.signature) {
      this.signature = sig;
      this.el.replaceChildren(...this.buttons().map((btn) => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = `cn-icon-btn ${btn.cls ?? ""}`;
        el.title = btn.title;
        el.innerHTML = btn.icon;
        if (btn.keepsEdit) el.addEventListener("mousedown", (e) => e.preventDefault());
        el.addEventListener("click", (e) => { e.stopPropagation(); btn.run(e); });
        return el;
      }));
    }
    const r = this.board.root.getBoundingClientRect();
    const top = this.board.toClient({ x: b.minX, y: b.minY });
    const bottom = this.board.toClient({ x: b.maxX, y: b.maxY });
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    let x = (top.x + bottom.x) / 2 - w / 2 - r.left;
    let y = top.y - h - 12 - r.top;
    if (y < 56) y = bottom.y + 12 - r.top;
    x = Math.max(8, Math.min(r.width - w - 8, x));
    y = Math.max(8, Math.min(r.height - h - 8, y));
    this.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  destroy(): void {
    this.off();
    this.el.remove();
  }
}
