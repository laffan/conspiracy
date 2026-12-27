// Keeps one DOM element per box shape in step with `state.shapes`, and
// measures them: sizes feed bounds / edges / layout / the minimap, and the
// vertical offset of each link's dot is where edges from that link leave.
//
// A node is also measured as it looks at rest: a selected node opens its
// chat and actions, a busy one a status line, and the layout must not
// move it for that. A node that is showing any of these is measured
// through a hidden copy without them.

import type { BoardState, SubgraphLink } from "./state";
import type { BoxShape, LineageNode } from "./types";
import { isBox } from "./types";
import { createShapeElement, fitChatInput, updateShapeElement } from "./node-view";
import { emitMeasuredSizesChanged, forgetMeasuredSize, setMeasuredSize } from "./utils";

/** nodeId → offsets (from the node's top) of its link dots and title row. */
const anchors = new Map<string, { title: number; links: Map<string, number> }>();

export function linkAnchorY(nodeId: string, linkId: string): number | undefined {
  return anchors.get(nodeId)?.links.get(linkId);
}
export function titleAnchorY(nodeId: string): number | undefined {
  return anchors.get(nodeId)?.title;
}

/** A node at rest (not selected, busy or being edited): its size, the
 *  middle of its title row, and the top and height of each link row,
 *  all from its top. */
export interface RestingMetrics {
  w: number;
  h: number;
  title: number;
  rows: Map<string, { top: number; h: number }>;
}
const resting = new Map<string, RestingMetrics>();

export function restingMetrics(nodeId: string): RestingMetrics | undefined {
  return resting.get(nodeId);
}

/** Classes that show something only while a node is selected, busy or
 *  being edited. */
const PASSING = ["is-selected", "is-busy", "is-chat-open", "is-chat-busy", "is-editing", "is-connect-target", "is-outline-hover", "is-lifted"];

function readMetrics(el: HTMLElement): RestingMetrics {
  const rows = new Map<string, { top: number; h: number }>();
  for (const dot of Array.from(el.querySelectorAll<HTMLElement>(".cn-dot"))) {
    const row = dot.parentElement as HTMLElement;
    rows.set(dot.dataset.link!, { top: row.offsetTop, h: row.offsetHeight });
  }
  const title = el.querySelector<HTMLElement>(".cn-title");
  const t = title ? title.offsetTop + Math.min(title.offsetHeight, 22) / 2 : 16;
  return { w: el.offsetWidth, h: el.offsetHeight, title: t, rows };
}

function sameResting(a: RestingMetrics | undefined, b: RestingMetrics): boolean {
  if (!a || Math.abs(a.w - b.w) > 0.5 || Math.abs(a.h - b.h) > 0.5 || Math.abs(a.title - b.title) > 0.5) return false;
  if (a.rows.size !== b.rows.size) return false;
  for (const [k, v] of a.rows) {
    const w = b.rows.get(k);
    if (!w || Math.abs(w.top - v.top) > 0.5 || Math.abs(w.h - v.h) > 0.5) return false;
  }
  return true;
}

/** What each node's link rows show besides their labels: which carry
 *  connections, the titles they lead to, and how those are labelled. */
export function linkInfo(st: BoardState): { linked: Set<string>; targets: Map<string, string>; relations: Map<string, string[]> } {
  const linked = new Set<string>();
  const targets = new Map<string, string>();
  const relations = new Map<string, string[]>();
  for (const e of st.edges) {
    if (!e.fromLink) continue;
    linked.add(e.fromLink);
    const t = st.getNode(e.to)?.title || "Untitled";
    const prev = targets.get(e.fromLink);
    targets.set(e.fromLink, prev ? `${prev}, ${t}` : t);
    const label = e.label.trim();
    if (!label) continue;
    const list = relations.get(e.fromLink) ?? relations.set(e.fromLink, []).get(e.fromLink)!;
    if (!list.includes(label)) list.push(label);
  }
  return { linked, targets, relations };
}

/** A node drawn once, outside the canvas (a modal, a preview): what it
 *  shows at rest, with nothing to click inside. */
export function staticCard(st: BoardState, n: LineageNode): HTMLElement {
  const { linked, targets, relations } = linkInfo(st);
  const card = createShapeElement(n);
  updateShapeElement(card, n, {
    selected: false, busy: null, busyLinks: new Set(), editing: null,
    linkedLinks: linked, linkTargets: targets, linkRelations: relations,
    subgraphs: st.subgraphs.get(n.id) ?? [], refPending: false, faded: false,
    chatOpen: false, chatStream: undefined,
  });
  card.style.transform = "";
  card.removeAttribute("data-id");
  card.classList.add("cn-static-card");
  return card;
}

export interface EditingRef { id: string; field: string }

const NONE: SubgraphLink[] = [];

export class NodeLayer {
  readonly root: HTMLDivElement;
  private els = new Map<string, { el: HTMLElement; shape: BoxShape }>();
  private observer: ResizeObserver;
  private measureQueued = false;
  private toMeasure = new Set<string>();
  /** Resting metrics read through a copy, and what they were read for. */
  private copies = new Map<string, { shape: BoxShape; key: string; m: RestingMetrics }>();
  editing: EditingRef | null = null;

  constructor(parent: HTMLElement, private state: BoardState) {
    this.root = document.createElement("div");
    this.root.className = "cn-shapes";
    parent.append(this.root);
    this.observer = new ResizeObserver((entries) => {
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.id;
        if (id) this.toMeasure.add(id);
      }
      this.queueMeasure();
    });
  }

  element(id: string): HTMLElement | undefined {
    return this.els.get(id)?.el;
  }

  /** Put a question back into a node's chat box (its request failed). */
  restoreChatDraft(id: string, text: string): void {
    const input = this.element(id)?.querySelector<HTMLTextAreaElement>(".cn-chat-input");
    if (!input || input.value.trim()) return;
    input.value = text;
    fitChatInput(input);
  }

  /** Reconcile DOM with state. Cheap when nothing changed: shapes are
   *  immutable, so an untouched shape is the same object as last time. */
  sync(force = false): void {
    const st = this.state;
    const { linked, targets, relations } = linkInfo(st);
    const seen = new Set<string>();
    let order = 0;
    for (const s of st.shapes) {
      if (!isBox(s)) continue;
      seen.add(s.id);
      let rec = this.els.get(s.id);
      // A note turned into a card (or back, by undo) keeps its id.
      if (rec && rec.shape.type !== s.type) {
        this.drop(s.id);
        rec = undefined;
      }
      if (!rec) {
        const el = createShapeElement(s);
        rec = { el, shape: s };
        this.els.set(s.id, rec);
        this.observer.observe(el);
        force = true;
        this.toMeasure.add(s.id);
      }
      const editingField = this.editing?.id === s.id ? this.editing.field : null;
      updateShapeElement(rec.el, s, {
        selected: st.selectedIds.has(s.id),
        busy: st.busyNodes.get(s.id) ?? null,
        busyLinks: st.busyLinks,
        refPending: st.refPending.has(s.id),
        faded: st.isFaded(s),
        editing: editingField,
        linkedLinks: linked,
        linkTargets: targets,
        linkRelations: relations,
        subgraphs: st.subgraphs.get(s.id) ?? NONE,
        chatOpen: st.selectedIds.size === 1 && st.selectedIds.has(s.id) && s.type === "node",
        chatStream: st.chatStreams.get(s.id),
      });
      if (rec.shape !== s) this.toMeasure.add(s.id);
      rec.shape = s;
      if (this.root.children[order] !== rec.el) this.root.insertBefore(rec.el, this.root.children[order] ?? null);
      order++;
    }
    for (const id of [...this.els.keys()]) if (!seen.has(id)) this.drop(id);
    if (force || this.toMeasure.size) this.queueMeasure();
  }

  /** Forget a shape's element and everything measured from it. */
  private drop(id: string): void {
    const rec = this.els.get(id);
    if (!rec) return;
    if (this.editing?.id === id) this.editing = null;
    this.observer.unobserve(rec.el);
    rec.el.remove();
    this.els.delete(id);
    forgetMeasuredSize(id);
    anchors.delete(id);
    resting.delete(id);
    this.copies.delete(id);
  }

  private queueMeasure(): void {
    if (this.measureQueued) return;
    this.measureQueued = true;
    requestAnimationFrame(() => {
      this.measureQueued = false;
      this.measureNow();
    });
  }

  /** Measure pending shapes synchronously (layout code calls this before
   *  it reads sizes of elements it has just created). */
  measureNow(ids?: Iterable<string>): void {
    const list = ids ? new Set(ids) : this.toMeasure;
    let changed = false;
    for (const id of list) {
      const rec = this.els.get(id);
      if (!rec) continue;
      const el = rec.el;
      if (setMeasuredSize(id, el.offsetWidth, el.offsetHeight)) changed = true;
      if (rec.shape.type === "node") {
        const links = new Map<string, number>();
        for (const dot of Array.from(el.querySelectorAll<HTMLElement>(".cn-dot"))) {
          const row = dot.parentElement as HTMLElement;
          links.set(dot.dataset.link!, row.offsetTop + row.offsetHeight / 2);
        }
        const title = el.querySelector<HTMLElement>(".cn-title");
        const t = title ? title.offsetTop + Math.min(title.offsetHeight, 22) / 2 : 16;
        const prev = anchors.get(id);
        if (!prev || prev.title !== t || !sameMap(prev.links, links)) changed = true;
        anchors.set(id, { title: t, links });
        const r = this.measureResting(id, rec.el, rec.shape);
        if (!sameResting(resting.get(id), r)) changed = true;
        resting.set(id, r);
      }
    }
    if (!ids) this.toMeasure.clear();
    if (changed) emitMeasuredSizesChanged();
  }

  private measureResting(id: string, el: HTMLElement, shape: BoxShape): RestingMetrics {
    const passing = PASSING.some((c) => el.classList.contains(c)) || el.querySelector(".is-editing") != null;
    if (!passing) {
      this.copies.delete(id);
      return readMetrics(el);
    }
    // What the copy depends on besides the shape: its width, its sources
    // and photo, and the titles shown on unlabelled link rows.
    const key = [
      el.offsetWidth,
      el.querySelector<HTMLElement>(".cn-refs")?.dataset.key ?? "",
      el.querySelector<HTMLElement>(".cn-portrait")?.dataset.key ?? "",
      el.querySelector(".cn-links")?.textContent ?? "",
      el.classList.contains("has-portrait"),
    ].join("|");
    const cached = this.copies.get(id);
    if (cached && cached.shape === shape && cached.key === key) return cached.m;
    const copy = el.cloneNode(false) as HTMLElement;
    // The chat is closed at rest: leave it out of the copy altogether.
    for (const child of Array.from(el.children)) {
      if (!child.classList.contains("cn-chat")) copy.append(child.cloneNode(true));
    }
    copy.classList.remove(...PASSING, ...Array.from(el.classList).filter((c) => c.startsWith("is-editing")));
    for (const f of Array.from(copy.querySelectorAll(".is-editing"))) f.classList.remove("is-editing");
    copy.removeAttribute("data-id");
    copy.style.visibility = "hidden";
    copy.style.pointerEvents = "none";
    // Images keep the size they have (a copy may not have decoded yet).
    const from = el.querySelectorAll("img"), to = copy.querySelectorAll("img");
    to.forEach((img, i) => {
      const o = from[i];
      if (!o) return;
      img.style.width = `${o.offsetWidth}px`;
      img.style.height = `${o.offsetHeight}px`;
    });
    this.root.append(copy);
    const m = readMetrics(copy);
    copy.remove();
    this.copies.set(id, { shape, key, m });
    return m;
  }

  destroy(): void {
    this.observer.disconnect();
    this.root.remove();
    this.els.clear();
  }
}

function sameMap(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (Math.abs((b.get(k) ?? -1e9) - v) > 0.5) return false;
  return true;
}
