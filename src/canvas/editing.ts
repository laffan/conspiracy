// In-place editing of a single text field: a node's title / year /
// summary / link label, a note's text, an area's title, or an edge label.
// The field element itself becomes contenteditable (plain text), and its
// text is written back to the shape on commit (Enter, Escape, Tab, blur,
// or a click elsewhere). Node-layer and edge-layer leave a field alone
// while it is being edited.

import type { Board } from "./board";
import type { AreaShape, LineageNode, NoteShape, Point } from "./types";
import { generateId } from "./utils";
import { isPrimaryMod } from "../platform/env";

interface Active {
  kind: "shape" | "edge";
  id: string;
  field: string;
  el: HTMLElement;
  plain: boolean;
  off: () => void;
}

export interface StartOptions {
  /** Client point to put the caret at. */
  caret?: Point;
  selectAll?: boolean;
}

const SINGLE_LINE = (field: string) => field !== "summary" && field !== "text";

export class FieldEditor {
  active: Active | null = null;

  constructor(private board: Board) {}

  isEditing(id?: string): boolean {
    return !!this.active && (id == null || this.active.id === id);
  }

  /** What the field being edited says so far. */
  text(): string {
    return this.active ? textOf(this.active.el) : "";
  }

  start(id: string, field: string, opts: StartOptions = {}): boolean {
    this.commit();
    const b = this.board;
    const s = b.state.get(id);
    if (!s || s.type === "draw" || s.type === "image") return false;
    b.nodes.editing = { id, field };
    b.nodes.sync();
    const shapeEl = b.nodes.element(id);
    const el = shapeEl?.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"]`);
    if (!shapeEl || !el) {
      b.nodes.editing = null;
      return false;
    }
    shapeEl.classList.add("is-editing", `is-editing-${field.split(":")[0]}`);
    this.begin("shape", id, field, el, opts);
    return true;
  }

  startEdgeLabel(edgeId: string): boolean {
    this.commit();
    const b = this.board;
    b.edges.render();
    const el = b.edges.labelElement(edgeId);
    if (!el) return false;
    b.edges.editingLabel = edgeId;
    this.begin("edge", edgeId, "label", el, { selectAll: true });
    return true;
  }

  private begin(kind: "shape" | "edge", id: string, field: string, el: HTMLElement, opts: StartOptions): void {
    el.setAttribute("contenteditable", "plaintext-only");
    const plain = el.getAttribute("contenteditable") === "plaintext-only" && el.isContentEditable;
    if (!plain) el.setAttribute("contenteditable", "true");
    el.spellcheck = !SINGLE_LINE(field) || field === "title";
    el.classList.add("is-editing");

    const onKey = (e: KeyboardEvent) => this.onKey(e);
    const onBlur = () => {
      // Blur caused by our own commit is already handled.
      if (this.active?.el === el) this.commit();
    };
    const onPaste = (e: ClipboardEvent) => this.onPaste(e);
    el.addEventListener("keydown", onKey);
    el.addEventListener("blur", onBlur);
    el.addEventListener("paste", onPaste);
    this.active = {
      kind, id, field, el, plain,
      off: () => {
        el.removeEventListener("keydown", onKey);
        el.removeEventListener("blur", onBlur);
        el.removeEventListener("paste", onPaste);
      },
    };
    el.focus({ preventScroll: true });
    placeCaret(el, opts);
  }

  private onKey(e: KeyboardEvent): void {
    const a = this.active;
    if (!a) return;
    // Board shortcuts never see keys typed into a field.
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      this.commit();
      return;
    }
    if (e.key === "Enter") {
      const mod = isPrimaryMod(e);
      if (mod && a.kind === "shape" && a.field === "title") {
        e.preventDefault();
        const id = a.id;
        this.commit();
        if (this.board.state.getNode(id)) this.board.hooks.fillNode(id);
        return;
      }
      if (a.field === "text" && !mod) return;        // notes: Enter is a newline
      if (a.field === "summary" && e.shiftKey) return; // summary: ⇧↩ newline
      e.preventDefault();
      if (a.kind === "shape" && a.field.startsWith("link:") && textOf(a.el).trim()) {
        const id = a.id, after = a.field.slice(5);
        this.commit();
        this.insertLinkAfter(id, after);
        return;
      }
      this.commit();
      return;
    }
    if (isPrimaryMod(e) && !e.shiftKey && !e.altKey && a.kind === "shape"
        && (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft")) {
      // Hush flowchart: ⌘→ child, ⌘↓ sibling, ⌘← parent.
      const s = this.board.state.get(a.id);
      if (s?.type !== "node" && s?.type !== "note") return;
      e.preventDefault();
      const id = a.id, key = e.key;
      this.commit();
      if (!this.board.state.get(id)) return;
      if (key === "ArrowRight") this.board.flowChild(id);
      else if (key === "ArrowDown") this.board.flowSibling(id);
      else this.board.flowParent(id);
      return;
    }
    if (e.key === "Tab" && a.kind === "shape") {
      e.preventDefault();
      const next = this.neighbour(a.id, a.field, e.shiftKey ? -1 : 1);
      const id = a.id;
      this.commit({ keepEmpty: !!next });
      if (next) this.start(id, next, { selectAll: true });
    }
  }

  private onPaste(e: ClipboardEvent): void {
    const a = this.active;
    const dt = e.clipboardData;
    if (!a || !dt) return;
    // Images bubble on to the board's paste handler (thumbnail).
    if (Array.from(dt.items).some((i) => i.kind === "file" && i.type.startsWith("image/"))) return;
    let text = dt.getData("text/plain");
    if (!text) return;
    e.stopPropagation();
    if (a.kind === "shape" && a.field.startsWith("link:")) {
      // A pasted list becomes one link per line.
      const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean);
      if (lines.length > 1) {
        e.preventDefault();
        insertText(lines[0]);
        const id = a.id, after = a.field.slice(5);
        this.commit();
        let prev = after;
        this.board.state.editNode(id, (n) => {
          const links = n.links.slice();
          for (const label of lines.slice(1)) {
            const at = links.findIndex((l) => l.id === prev);
            const link = { id: generateId("l"), label };
            links.splice(at + 1, 0, link);
            prev = link.id;
          }
          return { ...n, links };
        });
        this.board.state.recordHistory();
        return;
      }
    }
    if (SINGLE_LINE(a.field)) text = text.replace(/\s*\r?\n\s*/g, " ").trim();
    if (!a.plain || SINGLE_LINE(a.field)) {
      e.preventDefault();
      insertText(text);
    }
  }

  private neighbour(id: string, field: string, dir: 1 | -1): string | null {
    const s = this.board.state.get(id);
    if (!s || s.type !== "node") return null;
    const order = ["title", "year", "summary", ...s.links.map((l) => `link:${l.id}`)];
    const i = order.indexOf(field);
    return order[i + dir] ?? null;
  }

  private insertLinkAfter(id: string, after: string): void {
    const linkId = generateId("l");
    this.board.state.patchShape<LineageNode>(id, (n) => {
      const links = n.links.slice();
      links.splice(links.findIndex((l) => l.id === after) + 1, 0, { id: linkId, label: "" });
      return { ...n, links };
    });
    this.board.nodes.sync();
    this.start(id, `link:${linkId}`);
  }

  /** Write the field back and leave edit mode. A node left with nothing in
   *  it is discarded, like an empty note, unless `keepEmpty`: the person is
   *  going on to another part of the same node. */
  commit(opts: { keepEmpty?: boolean } = {}): void {
    const a = this.active;
    if (!a) return;
    this.active = null;
    a.off();
    const raw = textOf(a.el).replace(/ /g, " ");
    a.el.removeAttribute("contenteditable");
    a.el.classList.remove("is-editing");
    if (document.activeElement === a.el) a.el.blur();
    window.getSelection()?.removeAllRanges();
    const b = this.board;
    const st = b.state;

    if (a.kind === "edge") {
      b.edges.editingLabel = null;
      const label = oneLine(raw).slice(0, 48);
      const edge = st.edges.find((e) => e.id === a.id);
      if (edge && edge.label !== label) {
        st.patchEdge(a.id, { label });
        st.recordHistory();
      }
      b.edges.render();
      return;
    }

    b.nodes.editing = null;
    const shapeEl = b.nodes.element(a.id);
    shapeEl?.classList.remove("is-editing", `is-editing-${a.field.split(":")[0]}`);
    const s = st.get(a.id);
    if (!s) return;
    if (s.type === "node") {
      this.commitNode(s, a.field, raw);
      const now = st.getNode(s.id);
      if (now && !opts.keepEmpty && isBlank(now)) st.removeShapes([s.id]);
    }
    else if (s.type === "note") {
      const text = raw.replace(/\s+$/, "");
      if (!text.trim()) st.removeShapes([s.id]);
      else if (text !== s.text) st.patchShape<NoteShape>(s.id, { text });
    } else if (s.type === "area") {
      const title = oneLine(raw);
      if (title !== s.title) st.patchShape<AreaShape>(s.id, { title });
    }
    st.recordHistory();
    b.nodes.sync();
    // The layout waited while the field was typed into.
    b.arranger.schedule();
  }

  private commitNode(n: LineageNode, field: string, raw: string): void {
    const st = this.board.state;
    if (field === "title") {
      const title = oneLine(raw);
      if (title !== n.title) st.editNode(n.id, { title });
      if (title && !n.title) this.board.hooks.titled(n.id);
    } else if (field === "summary") {
      const summary = raw.trim();
      if (summary !== n.summary) st.editNode(n.id, { summary });
    } else if (field === "year") {
      const year = oneLine(raw).slice(0, 32);
      if (year !== (n.year ?? "")) st.editNode(n.id, { year: year || undefined });
    } else if (field.startsWith("link:")) {
      const linkId = field.slice(5);
      const label = oneLine(raw);
      const link = n.links.find((l) => l.id === linkId);
      if (!label) {
        // An unlabelled row that carries connections reads as their targets;
        // clearing its label keeps it. An empty row with nothing goes.
        if (!st.edges.some((e) => e.fromLink === linkId)) {
          const without = (x: LineageNode) => ({ ...x, links: x.links.filter((l) => l.id !== linkId) });
          // A row added and left empty was never a change to the node.
          if (link?.label) st.editNode(n.id, without);
          else st.patchShape<LineageNode>(n.id, without);
        } else if (link?.label) {
          st.editNode(n.id, (x) => ({ ...x, links: x.links.map((l) => (l.id === linkId ? { ...l, label: "" } : l)) }));
        }
      } else if (link && link.label !== label) {
        st.editNode(n.id, (x) => ({ ...x, links: x.links.map((l) => (l.id === linkId ? { ...l, label } : l)) }));
      }
    }
  }

  /** Abandon editing without writing anything back. */
  cancel(): void {
    const a = this.active;
    if (!a) return;
    this.active = null;
    a.off();
    a.el.removeAttribute("contenteditable");
    a.el.classList.remove("is-editing");
    if (a.kind === "edge") this.board.edges.editingLabel = null;
    else {
      this.board.nodes.editing = null;
      this.board.nodes.element(a.id)?.classList.remove("is-editing", `is-editing-${a.field.split(":")[0]}`);
    }
    this.board.nodes.sync();
    this.board.edges.render();
    this.board.arranger.schedule();
  }
}

/** A node with nothing in it. */
function isBlank(n: LineageNode): boolean {
  return !n.title && !n.summary && !n.kind && !n.year && !n.image && n.links.every((l) => !l.label);
}

function textOf(el: HTMLElement): string {
  // innerText turns <br>/<div> (contenteditable=true fallback) into \n.
  return el.innerText ?? el.textContent ?? "";
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function insertText(text: string): void {
  // execCommand keeps the edit on the native undo stack; deprecated but
  // still the only way to do that in every engine.
  if (!document.execCommand("insertText", false, text)) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    r.deleteContents();
    r.insertNode(document.createTextNode(text));
    r.collapse(false);
  }
}

function placeCaret(el: HTMLElement, opts: StartOptions): void {
  const sel = window.getSelection();
  if (!sel) return;
  if (opts.caret && !opts.selectAll) {
    const r = rangeAt(opts.caret.x, opts.caret.y);
    if (r && el.contains(r.startContainer)) {
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  if (!opts.selectAll) range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function rangeAt(x: number, y: number): Range | null {
  const d = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    if (!p) return null;
    const r = document.createRange();
    r.setStart(p.offsetNode, p.offset);
    r.collapse(true);
    return r;
  }
  return d.caretRangeFromPoint ? d.caretRangeFromPoint(x, y) : null;
}
