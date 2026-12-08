// Copy / cut / paste and drag-and-drop.
//
//   - Copying a selection puts a JSON payload (marked with a prefix) on
//     the clipboard as plain text; pasting it back recreates the shapes and
//     the edges among them with fresh ids.
//   - Pasting or dropping an image onto a node (selected, being edited, or
//     under the drop) sets its thumbnail; elsewhere it becomes an image.
//   - Text pasted while a field is being edited goes into that field (the
//     editor handles it). A web address or DOI pasted while one node is
//     selected becomes its source; other text becomes a note.

import type { Board } from "./board";
import type { Edge, ImageShape, LineageNode, Point, Shape } from "./types";
import { generateId, getShapeBounds, moveShape, unionBounds } from "./utils";
import { isTypingTarget } from "./keyboard";

const MARKER = "conspiracy-shapes:";
const THUMB_MAX = 480;
const IMAGE_MAX = 1600;

interface Payload { shapes: Shape[]; edges: Edge[] }

export function installClipboard(board: Board): () => void {
  const st = board.state;
  let lastPointer: Point | null = null;

  const track = (e: PointerEvent) => { lastPointer = { x: e.clientX, y: e.clientY }; };
  const leave = () => { lastPointer = null; };

  /** Where pasted things go: under the pointer if it is over the board,
   *  else the middle of the view. */
  function pastePoint(): Point {
    return lastPointer ? board.toWorld(lastPointer.x, lastPointer.y) : board.viewCenter();
  }

  function payload(): Payload | null {
    const shapes = st.selectedShapes();
    if (shapes.length === 0) return null;
    const ids = new Set(shapes.map((s) => s.id));
    return { shapes, edges: st.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
  }

  function onCopy(e: ClipboardEvent, cut: boolean): void {
    if (isTypingTarget(e.target) || board.editor.active || !e.clipboardData) return;
    const p = payload();
    if (!p) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", MARKER + JSON.stringify(p));
    if (cut) board.deleteSelection();
  }

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const dt = e.clipboardData;
    if (!dt) return;
    const inForm = isTypingTarget(e.target) && !board.editor.active;
    if (inForm) return;
    const image = Array.from(dt.items).find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile();
    if (image) {
      e.preventDefault();
      const editing = board.editor.active;
      const sel = st.selectedShapes();
      const nodeId = editing?.kind === "shape" && st.getNode(editing.id) ? editing.id
        : sel.length === 1 && sel[0].type === "node" ? sel[0].id : null;
      await placeImage(image, nodeId, pastePoint());
      return;
    }
    if (board.editor.active) return; // text into the field: the editor's job
    const text = dt.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    if (text.startsWith(MARKER)) {
      try {
        pasteShapes(JSON.parse(text.slice(MARKER.length)) as Payload, pastePoint());
      } catch {
        board.hooks.toast("Couldn't read the copied shapes.");
      }
      return;
    }
    // A web address or DOI pasted onto a selected node is its source.
    const sel = st.selectedShapes();
    if (sel.length === 1 && sel[0].type === "node" && board.hooks.pasteRef(sel[0].id, text)) return;
    const at = pastePoint();
    board.addNote(at, text.trim(), false);
  }

  function pasteShapes(p: Payload, at: Point): void {
    if (!Array.isArray(p.shapes) || p.shapes.length === 0) return;
    const b = unionBounds(p.shapes.map(getShapeBounds));
    if (!b) return;
    const dx = at.x - (b.minX + b.maxX) / 2, dy = at.y - (b.minY + b.maxY) / 2;
    const idMap = new Map<string, string>();
    for (const s of p.shapes) idMap.set(s.id, generateId(s.type === "draw" ? "d" : s.type[0]));
    const shapes = p.shapes.map((s) => {
      const c = moveShape({ ...s, id: idMap.get(s.id)! } as Shape, dx, dy);
      c.parentId = c.parentId && idMap.has(c.parentId) ? idMap.get(c.parentId) : undefined;
      if (c.type === "draw") c.layerId = st.activeLayerId;
      if (c.type === "node") c.root = undefined;
      return c;
    });
    // Links get new ids too; edges that left from them follow.
    const linkMap = new Map<string, string>();
    for (const s of shapes) {
      if (s.type !== "node") continue;
      s.links = s.links.map((l) => {
        const id = generateId("l");
        linkMap.set(l.id, id);
        return { ...l, id };
      });
    }
    const areas = shapes.filter((s) => s.type === "area");
    for (const a of areas) st.addArea(a as never);
    st.addShapes(shapes.filter((s) => s.type !== "area"));
    st.addEdges((p.edges ?? []).filter((e) => idMap.has(e.from) && idMap.has(e.to)).map((e) => ({
      ...e, id: generateId("e"), from: idMap.get(e.from)!, to: idMap.get(e.to)!,
      fromLink: e.fromLink ? linkMap.get(e.fromLink) : undefined,
    })));
    st.setSelection(shapes.map((s) => s.id));
    st.recordHistory();
  }

  async function placeImage(file: Blob, nodeId: string | null, at: Point): Promise<void> {
    try {
      if (nodeId) {
        const { url } = await downscale(file, THUMB_MAX);
        st.patchShape<LineageNode>(nodeId, { image: url });
        st.recordHistory();
        return;
      }
      const { url, w, h } = await downscale(file, IMAGE_MAX);
      const scale = Math.min(1, 420 / Math.max(w, h));
      const img: ImageShape = {
        id: generateId("i"), type: "image",
        position: { x: at.x - (w * scale) / 2, y: at.y - (h * scale) / 2 },
        width: w * scale, height: h * scale, src: url,
      };
      st.addShapes([img], { select: true });
      st.recordHistory();
    } catch (err) {
      console.error(err);
      board.hooks.toast("That image couldn't be read.");
    }
  }

  function onDragOver(e: DragEvent): void {
    if (!e.dataTransfer) return;
    if (Array.from(e.dataTransfer.types).some((t) => t === "Files" || t === "text/plain")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  }

  async function onDrop(e: DragEvent): Promise<void> {
    const dt = e.dataTransfer;
    if (!dt) return;
    e.preventDefault();
    const at = board.toWorld(e.clientX, e.clientY);
    const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".cn-node");
    const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
    if (files.length) {
      let i = 0;
      for (const f of files) {
        await placeImage(f, i === 0 && under ? under.dataset.id! : null, { x: at.x + i * 24, y: at.y + i * 24 });
        i++;
      }
      return;
    }
    const text = dt.getData("text/plain");
    if (text && !text.startsWith(MARKER)) board.addNote(at, text.trim(), false);
  }

  const copy = (e: ClipboardEvent) => onCopy(e, false);
  const cut = (e: ClipboardEvent) => onCopy(e, true);
  const paste = (e: ClipboardEvent) => { void onPaste(e); };
  const drop = (e: DragEvent) => { void onDrop(e); };
  document.addEventListener("copy", copy);
  document.addEventListener("cut", cut);
  document.addEventListener("paste", paste);
  board.root.addEventListener("pointermove", track);
  board.root.addEventListener("pointerleave", leave);
  board.root.addEventListener("dragover", onDragOver);
  board.root.addEventListener("drop", drop);
  return () => {
    document.removeEventListener("copy", copy);
    document.removeEventListener("cut", cut);
    document.removeEventListener("paste", paste);
    board.root.removeEventListener("pointermove", track);
    board.root.removeEventListener("pointerleave", leave);
    board.root.removeEventListener("dragover", onDragOver);
    board.root.removeEventListener("drop", drop);
  };
}

/** Decode an image and re-encode it no larger than `max` on its long side. */
export async function downscale(file: Blob, max: number): Promise<{ url: string; w: number; h: number }> {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    await img.decode();
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    const k = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    const keepAlpha = /png|gif|webp|svg/.test(file.type);
    const url = keepAlpha ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.86);
    return { url, w, h };
  } finally {
    URL.revokeObjectURL(src);
  }
}
