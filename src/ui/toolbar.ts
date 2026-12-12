// Bottom toolbar: tools, undo / redo, zoom. With the pen tool active a
// second row offers draw / erase / lasso, ink colours and sizes. In the
// timeline view the canvas tools step aside, and zoom and fit work on the
// timeline: the same controls in the same place for both views. "Auto"
// ink follows the theme's foreground, so it flips with light / dark (the
// Hush behaviour the ported ink engine implements).

import type { Board } from "../canvas/board";
import type { DrawingSlot, DrawingSubTool, Tool } from "../canvas/types";
import { h } from "./dom";
import { I } from "./icons";
import { IS_MAC } from "../platform/env";

const PEN_KEY = "conspiracy.pen";
const COLORS = ["auto", "#e5484d", "#f76b15", "#e2a336", "#30a46c", "#3e63dd", "#8e4ec6"];
const SIZES = [2, 4, 8];
const MOD = IS_MAC ? "⌘" : "Ctrl+";

export class Toolbar {
  readonly el: HTMLDivElement;
  private penRow: HTMLDivElement;
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private subButtons = new Map<DrawingSubTool, HTMLButtonElement>();
  private colorButtons = new Map<string, HTMLButtonElement>();
  private sizeButtons = new Map<number, HTMLButtonElement>();
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private zoomLabel: HTMLButtonElement;

  constructor(parent: HTMLElement, private board: Board) {
    const st = board.state;
    const btn = (svg: string, title: string, run: () => void, cls = "") => {
      const b = h("button", { class: `cn-icon-btn ${cls}`.trim(), type: "button", title, "aria-label": title });
      b.innerHTML = svg;
      b.addEventListener("click", run);
      return b;
    };
    const tools: [Tool, string, string][] = [
      ["select", I.select, "Select (V)"],
      ["node", I.node, "Node (N)"],
      ["note", I.note, "Note (T) — or double-click the canvas"],
      ["area", I.area, "Area (A)"],
      ["pen", I.pen, "Pen (P)"],
    ];
    const toolGroup = h("div", { class: "cn-tb-group cn-tb-tools" });
    for (const [tool, svg, title] of tools) {
      const b = btn(svg, title, () => {
        if (tool === "pen" && st.tool !== "pen") st.setDrawingSubTool("draw");
        st.setTool(tool);
      });
      this.toolButtons.set(tool, b);
      toolGroup.append(b);
    }
    this.undoBtn = btn(I.undo, `Undo (${MOD}Z)`, () => st.undo());
    this.redoBtn = btn(I.redo, `Redo (⇧${MOD}Z)`, () => st.redo());
    this.zoomLabel = h("button", { class: "cn-zoom-label", type: "button", title: "Reset zoom to 100%" }, "100%");
    this.zoomLabel.addEventListener("click", () => board.zoomBy(1 / st.camera.zoom));
    const tl = board.timeline;
    const bar = h("div", { class: "cn-tb-row" },
      toolGroup,
      h("span", { class: "cn-tb-sep cn-tb-tools-sep" }),
      h("div", { class: "cn-tb-group" }, this.undoBtn, this.redoBtn),
      h("span", { class: "cn-tb-sep" }),
      h("div", { class: "cn-tb-group" },
        btn(I.zoomOut, "Zoom out (−)", () => { if (tl.isOpen) tl.zoomBy(1 / 1.4); else board.zoomBy(0.8); }),
        this.zoomLabel,
        btn(I.zoomIn, "Zoom in (+)", () => { if (tl.isOpen) tl.zoomBy(1.4); else board.zoomBy(1.25); }),
        btn(I.fit, "Fit everything (1)", () => { if (tl.isOpen) tl.fit(); else board.fitAll(); }),
      ),
    );

    // Pen row.
    const slot = loadSlot(board.slot);
    board.applySlot(slot);
    const subs: [DrawingSubTool, string, string][] = [
      ["draw", I.pen, "Draw (P)"],
      ["erase", I.eraser, "Erase (E)"],
      ["select", I.lasso, "Lasso select (L)"],
    ];
    const subGroup = h("div", { class: "cn-tb-group" });
    for (const [sub, svg, title] of subs) {
      const b = btn(svg, title, () => st.setDrawingSubTool(sub));
      this.subButtons.set(sub, b);
      subGroup.append(b);
    }
    const colorGroup = h("div", { class: "cn-tb-group cn-swatches" });
    for (const c of COLORS) {
      const b = h("button", {
        class: `cn-swatch ${c === "auto" ? "is-auto" : ""}`.trim(), type: "button",
        title: c === "auto" ? "Auto — follows light / dark" : c,
        style: c === "auto" ? "" : `--swatch:${c}`,
      });
      b.addEventListener("click", () => {
        this.setSlot({ color: c });
        st.setDrawingSubTool("draw");
      });
      this.colorButtons.set(c, b);
      colorGroup.append(b);
    }
    const sizeGroup = h("div", { class: "cn-tb-group" });
    for (const s of SIZES) {
      const b = h("button", { class: "cn-size", type: "button", title: `Size ${s}` }, h("span", { style: `--dot:${Math.min(14, 3 + s)}px` }));
      b.addEventListener("click", () => {
        this.setSlot({ size: s });
        st.setDrawingSubTool("draw");
      });
      this.sizeButtons.set(s, b);
      sizeGroup.append(b);
    }
    this.penRow = h("div", { class: "cn-tb-row cn-tb-pen" }, subGroup, h("span", { class: "cn-tb-sep" }), colorGroup, h("span", { class: "cn-tb-sep" }), sizeGroup);

    this.el = h("div", { class: "cn-toolbar cn-ui" }, this.penRow, bar);
    this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
    parent.append(this.el);
    board.root.addEventListener("cn-timeline", () => this.el.classList.toggle("is-timeline", tl.isOpen));
    board.onRender((keys) => {
      if (["tool", "drawingSubTool", "history", "camera", "shapes"].some((k) => keys.has(k))) this.update();
    });
    this.update();
  }

  private setSlot(patch: Partial<DrawingSlot>): void {
    const slot = { ...this.board.slot, ...patch };
    this.board.applySlot(slot);
    try { localStorage.setItem(PEN_KEY, JSON.stringify({ color: slot.color, size: slot.size })); } catch { /* private mode */ }
    this.update();
  }

  update(): void {
    const st = this.board.state;
    for (const [t, b] of this.toolButtons) b.classList.toggle("is-active", st.tool === t);
    for (const [t, b] of this.subButtons) b.classList.toggle("is-active", st.drawingSubTool === t);
    for (const [c, b] of this.colorButtons) b.classList.toggle("is-active", this.board.slot.color === c);
    for (const [s, b] of this.sizeButtons) b.classList.toggle("is-active", this.board.slot.size === s);
    this.penRow.classList.toggle("is-open", st.tool === "pen");
    this.undoBtn.disabled = !st.canUndo;
    this.redoBtn.disabled = !st.canRedo;
    this.zoomLabel.textContent = `${Math.round(st.camera.zoom * 100)}%`;
  }
}

function loadSlot(base: DrawingSlot): DrawingSlot {
  try {
    const raw = JSON.parse(localStorage.getItem(PEN_KEY) || "null") as Partial<DrawingSlot> | null;
    if (raw) {
      return {
        ...base,
        color: typeof raw.color === "string" && COLORS.includes(raw.color) ? raw.color : base.color,
        size: typeof raw.size === "number" && SIZES.includes(raw.size) ? raw.size : base.size,
      };
    }
  } catch { /* ignore */ }
  return base;
}
