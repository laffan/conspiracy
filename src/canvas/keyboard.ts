// Board keyboard shortcuts. Keys typed into a field being edited never get
// here (the editor stops them); neither do keys aimed at form controls.

import type { Board } from "./board";
import type { Shape } from "./types";
import { getShapeBounds, moveShape, unionBounds } from "./utils";
import { isPrimaryMod } from "../platform/env";

export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t instanceof HTMLElement ? t : null;
  if (!el) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

/** `app` runs first and returns true when it consumed the key. */
export function installKeyboard(board: Board, app: (e: KeyboardEvent) => boolean = () => false): () => void {
  const st = board.state;
  let nudged = false;

  function down(e: KeyboardEvent): void {
    if (e.defaultPrevented || isTypingTarget(e.target) || board.editor.active) return;
    if (document.querySelector(".cn-modal-backdrop")) return;
    if (app(e)) { e.preventDefault(); return; }
    const mod = isPrimaryMod(e);
    const k = e.key;
    // The timeline has the keys it uses (timeline.ts); the canvas waits,
    // except for undo and redo.
    // So does the lineage view, whose selected card is the canvas's selection.
    if ((board.timeline.isOpen || board.lineage.isOpen) && !(mod && /^[zZyY]$/.test(k))) return;

    if (k === " " && !mod) {
      e.preventDefault();
      if (!e.repeat && !board.spaceHeld) {
        board.spaceHeld = true;
        board.root.classList.add("is-space-pan");
        board.ink?.setInputEnabled(false);
      }
      return;
    }
    if (mod && (k === "z" || k === "Z")) {
      e.preventDefault();
      if (board.ink?.hasActiveStroke()) return;
      if (e.shiftKey) st.redo(); else st.undo();
      return;
    }
    if (mod && (k === "y" || k === "Y")) { e.preventDefault(); st.redo(); return; }
    if (mod && (k === "a" || k === "A")) {
      e.preventDefault();
      st.setSelection(st.visibleShapes().map((s) => s.id));
      return;
    }
    if (mod && (k === "d" || k === "D")) { e.preventDefault(); board.duplicateSelection(); return; }
    if (mod && (k === "g" || k === "G")) { e.preventDefault(); board.wrapSelectionInArea(); return; }
    if (mod && !e.shiftKey && (k === "ArrowRight" || k === "ArrowDown" || k === "ArrowLeft")) {
      const sel = st.selectedShapes();
      if (sel.length === 1 && (sel[0].type === "node" || sel[0].type === "note")) {
        e.preventDefault();
        if (k === "ArrowRight") board.flowChild(sel[0].id);
        else if (k === "ArrowDown") board.flowSibling(sel[0].id);
        else board.flowParent(sel[0].id);
      }
      return;
    }
    // ⌥↑ / ⌥↓: move the selected node up or down among its siblings.
    if (e.altKey && !mod && (k === "ArrowUp" || k === "ArrowDown")) {
      const sel = st.selectedShapes();
      if (sel.length === 1 && sel[0].type === "node") {
        e.preventDefault();
        board.moveAmongSiblings(sel[0].id, k === "ArrowUp" ? -1 : 1);
      }
      return;
    }
    if (mod && (k === "=" || k === "+")) { e.preventDefault(); board.zoomBy(1.25); return; }
    if (mod && k === "-") { e.preventDefault(); board.zoomBy(0.8); return; }
    if (mod && k === "0") { e.preventDefault(); board.zoomBy(1 / st.camera.zoom); return; }
    if (mod || e.altKey) return;

    switch (k) {
      case "Backspace": case "Delete":
        e.preventDefault();
        board.deleteSelection();
        return;
      case "Escape":
        if (board.cancelGesture()) return;
        if (st.tool !== "select") st.setTool("select");
        else st.clearSelection();
        return;
      case "Enter": {
        e.preventDefault();
        if (st.selectedEdgeId) { board.editor.startEdgeLabel(st.selectedEdgeId); return; }
        const sel = st.selectedShapes();
        if (sel.length !== 1) return;
        const s = sel[0];
        if (s.type === "node" || s.type === "area") board.editor.start(s.id, "title", { selectAll: true });
        else if (s.type === "note") board.editor.start(s.id, "text");
        return;
      }
      case "ArrowLeft": case "ArrowRight": case "ArrowUp": case "ArrowDown": {
        if (st.selectedIds.size === 0) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = k === "ArrowLeft" ? -step : k === "ArrowRight" ? step : 0;
        const dy = k === "ArrowUp" ? -step : k === "ArrowDown" ? step : 0;
        // Nodes the layout places stay put; a root nudges its whole map.
        const ids = board.arranger.freeMoveSet(st.selectedIds);
        if (ids.size === 0) return;
        st.patchShapes((s: Shape) => (ids.has(s.id) ? moveShape(s, dx, dy) : s));
        nudged = true;
        return;
      }
      case "=": case "+": board.zoomBy(1.25); return;
      case "-": board.zoomBy(0.8); return;
      case "!": case "1":
        if (e.shiftKey || k === "1") { board.fitAll(); return; }
        return;
      case "@": case "2": {
        const b = unionBounds(st.selectedShapes().map(getShapeBounds));
        if (b) board.fitBounds(b, { maxZoom: 1 });
        return;
      }
      case "T":
        board.tidy();
        return;
      case "Y":
        board.timeline.toggle();
        return;
      case "L": {
        const sel = st.selectedShapes();
        if (sel.length === 1 && sel[0].type === "node") board.lineage.open(sel[0].id);
        return;
      }
    }
    switch (k.toLowerCase()) {
      case "v": st.setTool("select"); return;
      case "n": st.setTool("node"); return;
      case "t": st.setTool("note"); return;
      case "a": st.setTool("area"); return;
      case "p": st.setDrawingSubTool("draw"); st.setTool("pen"); return;
      case "e": st.setDrawingSubTool("erase"); st.setTool("pen"); return;
      case "l": st.setDrawingSubTool("select"); st.setTool("pen"); return;
    }
  }

  function up(e: KeyboardEvent): void {
    if (e.key === " " && board.spaceHeld) {
      board.spaceHeld = false;
      board.root.classList.remove("is-space-pan");
      board.applyTool();
    }
    if (nudged && e.key.startsWith("Arrow")) {
      nudged = false;
      st.reparent(new Set(st.selectedIds));
      board.arranger.run({ pinned: [...st.selectedIds] });
      st.recordHistory();
    }
  }

  function blur(): void {
    if (board.spaceHeld) {
      board.spaceHeld = false;
      board.root.classList.remove("is-space-pan");
      board.applyTool();
    }
  }

  document.addEventListener("keydown", down);
  document.addEventListener("keyup", up);
  window.addEventListener("blur", blur);
  return () => {
    document.removeEventListener("keydown", down);
    document.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
  };
}
