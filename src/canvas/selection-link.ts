// Selected text → a potential link.
//
// Selecting words in a node's summary (while reading or editing it) or in
// its chat shows a small "Link" button over the selection. Pressing it adds
// the words as a new row at the bottom of that node's link list, ready to
// be followed like any other link. The button keeps the selection (it never
// takes focus), so an edit in progress carries on.

import type { Board } from "./board";
import type { LineageNode } from "./types";
import { generateId } from "./utils";
import { I } from "../ui/icons";

const MAX_LABEL = 90;

/** The words as a link label: one line, no wrapping quotes or trailing
 *  punctuation, cut at a word boundary when long. */
export function linkLabelFrom(text: string): string {
  let t = text.replace(/\s+/g, " ").trim();
  t = t.replace(/^["'“‘«(\[]+/, "").replace(/["'”’»)\]]+$/, "").replace(/[.,;:!?…]+$/, "").trim();
  if (t.length > MAX_LABEL) {
    const cut = t.slice(0, MAX_LABEL);
    const sp = cut.lastIndexOf(" ");
    t = `${(sp > 40 ? cut.slice(0, sp) : cut).replace(/[.,;:]+$/, "")}…`;
  }
  return t;
}

interface Picked { nodeId: string; text: string; rect: DOMRect }

export function installSelectionLink(board: Board): () => void {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cn-sel-link cn-ui";
  btn.title = "Add the selected words as a link on this node";
  btn.innerHTML = `${I.plus}<span>Link</span>`;
  btn.hidden = true;
  document.body.append(btn);
  let picked: Picked | null = null;

  /** The selection, when it lies inside one node's summary or chat. */
  const read = (): Picked | null => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const host = (n: Node | null) =>
      (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>(".cn-summary, .cn-chat-msg") ?? null;
    const a = host(range.startContainer), b = host(range.endContainer);
    if (!a || !b) return null;
    const shape = a.closest<HTMLElement>(".cn-shape");
    if (!shape || shape !== b.closest(".cn-shape") || !board.root.contains(shape)) return null;
    const nodeId = shape.dataset.id;
    if (!nodeId || !board.state.getNode(nodeId)) return null;
    const text = sel.toString();
    if (!linkLabelFrom(text)) return null;
    const rects = range.getClientRects();
    const rect = rects.length ? rects[0] : range.getBoundingClientRect();
    return { nodeId, text, rect };
  };

  const place = () => {
    picked = read();
    if (!picked || board.lineage.isOpen) { btn.hidden = true; return; }
    btn.hidden = false;
    const r = picked.rect;
    const w = btn.offsetWidth, h = btn.offsetHeight;
    let top = r.top - h - 8;
    if (top < 8) top = r.bottom + 8;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    btn.style.left = `${Math.round(left)}px`;
    btn.style.top = `${Math.round(top)}px`;
  };

  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; place(); });
  };

  // Keep the selection (and any edit) alive through the press.
  btn.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const p = picked ?? read();
    if (!p) return;
    const st = board.state;
    const label = linkLabelFrom(p.text);
    const node = st.getNode(p.nodeId);
    if (!node) return;
    const dup = node.links.find((l) => l.label.toLowerCase() === label.toLowerCase());
    if (dup) {
      board.hooks.toast(`“${label}” is already a link on this node.`);
    } else {
      const id = generateId("l");
      st.patchShape<LineageNode>(p.nodeId, (n) => ({ ...n, links: [...n.links, { id, label }] }));
      st.recordHistory();
      // Show where it went, once the board has drawn the new row.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const row = board.nodes.element(p.nodeId)?.querySelector<HTMLElement>(`.cn-link[data-link="${CSS.escape(id)}"]`);
        row?.classList.add("is-new");
        window.setTimeout(() => row?.classList.remove("is-new"), 1400);
      }));
    }
    window.getSelection()?.removeAllRanges();
    btn.hidden = true;
    picked = null;
  });

  document.addEventListener("selectionchange", schedule);
  window.addEventListener("resize", schedule);
  const off = board.onRender((keys) => {
    if (!btn.hidden && (keys.has("camera") || keys.has("shapes") || keys.has("sizes") || keys.has("selectedIds"))) schedule();
  });
  return () => {
    document.removeEventListener("selectionchange", schedule);
    window.removeEventListener("resize", schedule);
    off();
    if (frame) cancelAnimationFrame(frame);
    btn.remove();
  };
}
