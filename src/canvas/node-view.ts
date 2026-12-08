// Building and updating the DOM for each box shape.
//
// Hush paints text shapes into a canvas and lays DOM over it only for
// cards and outlines; here every box is DOM, because a lineage node is a
// small document (title, summary, a list of links with attachment dots,
// a thumbnail) that has to take pasted text and be edited in place.

import type { AreaShape, BoxShape, ImageShape, LineageNode, NoteShape } from "./types";
import { DEFAULT_NODE_WIDTH } from "./types";
import { I } from "../ui/icons";

export interface ViewFlags {
  selected: boolean;
  busy: string | null;
  busyLinks: Set<string>;
  /** Field currently being edited on this shape (left alone by updates). */
  editing: string | null;
  /** Links that have outgoing edges. */
  linkedLinks: Set<string>;
}

const KIND_LABEL: Record<string, string> = {
  concept: "Concept", person: "Person", work: "Work", theory: "Theory",
  movement: "Movement", event: "Event", institution: "Institution", other: "",
};

function div(cls: string, attrs: Record<string, string> = {}): HTMLDivElement {
  const d = document.createElement("div");
  d.className = cls;
  for (const [k, v] of Object.entries(attrs)) d.setAttribute(k, v);
  return d;
}

function setText(el: Element, text: string, editingField: string | null, field: string): void {
  if (editingField === field) return;
  if (el.textContent !== text) el.textContent = text;
}

export function createShapeElement(s: BoxShape): HTMLElement {
  const el = div(`cn-shape cn-${s.type}`, { "data-id": s.id });
  switch (s.type) {
    case "node": {
      el.append(
        div("cn-thumb"),
        div("cn-meta"),
        div("cn-title cn-field", { "data-field": "title", "data-placeholder": "Title" }),
        div("cn-summary cn-field", { "data-field": "summary", "data-placeholder": "Summary" }),
        div("cn-links"),
        div("cn-node-actions"),
        div("cn-busy"),
      );
      const dot = document.createElement("span");
      dot.className = "cn-node-dot";
      dot.title = "Drag to connect";
      el.append(dot, div("cn-resize cn-resize-e", { "data-resize": "e" }));
      break;
    }
    case "note":
      el.append(
        div("cn-note-text cn-field", { "data-field": "text", "data-placeholder": "Note" }),
        div("cn-resize cn-resize-e", { "data-resize": "e" }),
      );
      break;
    case "area":
      el.append(
        div("cn-area-frame"),
        div("cn-area-title cn-field", { "data-field": "title", "data-placeholder": "Area" }),
        div("cn-resize cn-resize-se", { "data-resize": "se" }),
      );
      break;
    case "image": {
      const img = document.createElement("img");
      img.draggable = false;
      img.alt = "";
      el.append(img, div("cn-resize cn-resize-se", { "data-resize": "se" }));
      break;
    }
  }
  return el;
}

export function updateShapeElement(el: HTMLElement, s: BoxShape, f: ViewFlags): void {
  el.style.transform = `translate(${s.position.x}px, ${s.position.y}px)`;
  el.classList.toggle("is-selected", f.selected);
  switch (s.type) {
    case "node": return updateNode(el, s, f);
    case "note": return updateNote(el, s, f);
    case "area": return updateArea(el, s, f);
    case "image": return updateImage(el, s);
  }
}

function updateNode(el: HTMLElement, s: LineageNode, f: ViewFlags): void {
  el.style.width = `${s.width || DEFAULT_NODE_WIDTH}px`;
  el.classList.toggle("is-root", !!s.root);
  el.classList.toggle("is-busy", !!f.busy);
  el.classList.toggle("has-image", !!s.image);
  el.dataset.kind = s.kind || "";

  const thumb = el.querySelector(".cn-thumb") as HTMLDivElement;
  if (s.image) {
    let img = thumb.querySelector("img");
    if (!img) {
      img = document.createElement("img");
      img.draggable = false;
      img.alt = "";
      thumb.append(img);
    }
    if (img.getAttribute("src") !== s.image) img.src = s.image;
  } else if (thumb.firstChild) {
    thumb.replaceChildren();
  }

  const meta = el.querySelector(".cn-meta") as HTMLDivElement;
  if (f.editing !== "year") {
    const kind = KIND_LABEL[s.kind || ""] || "";
    meta.replaceChildren();
    if (kind) {
      const k = document.createElement("span");
      k.className = "cn-kind";
      k.dataset.metaKind = "1";
      k.textContent = kind;
      meta.append(k);
    }
    const y = document.createElement("span");
    y.className = "cn-year cn-field";
    y.dataset.field = "year";
    y.dataset.placeholder = "year";
    y.textContent = s.year || "";
    meta.append(y);
    meta.classList.toggle("is-empty", !kind && !s.year);
  }

  setText(el.querySelector(".cn-title")!, s.title, f.editing, "title");
  const summary = el.querySelector(".cn-summary") as HTMLElement;
  setText(summary, s.summary, f.editing, "summary");
  summary.classList.toggle("is-empty", !s.summary);

  const links = el.querySelector(".cn-links") as HTMLDivElement;
  const editingLink = f.editing?.startsWith("link:") ? f.editing.slice(5) : null;
  const existing = new Map<string, HTMLElement>();
  for (const row of Array.from(links.children) as HTMLElement[]) existing.set(row.dataset.link!, row);
  const rows: HTMLElement[] = [];
  for (const link of s.links) {
    let row = existing.get(link.id);
    if (!row) {
      row = div("cn-link", { "data-link": link.id });
      const label = div("cn-link-label cn-field", { "data-field": `link:${link.id}`, "data-placeholder": "Link" });
      const remove = document.createElement("button");
      remove.className = "cn-link-remove";
      remove.type = "button";
      remove.title = "Remove link";
      remove.dataset.action = "remove-link";
      remove.innerHTML = I.close;
      const dot = document.createElement("span");
      dot.className = "cn-dot";
      dot.dataset.link = link.id;
      dot.title = "Click to expand · drag to connect";
      row.append(label, remove, dot);
    }
    existing.delete(link.id);
    if (editingLink !== link.id) setText(row.firstElementChild!, link.label, null, "");
    row.classList.toggle("is-expanded", !!link.expanded || f.linkedLinks.has(link.id));
    row.classList.toggle("is-busy", f.busyLinks.has(link.id));
    rows.push(row);
  }
  for (const row of existing.values()) row.remove();
  rows.forEach((row, i) => {
    if (links.children[i] !== row) links.insertBefore(row, links.children[i] ?? null);
  });
  links.classList.toggle("is-empty", s.links.length === 0);

  const actions = el.querySelector(".cn-node-actions") as HTMLDivElement;
  if (!actions.firstChild) {
    const mk = (action: string, label: string, ic: string, title: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `cn-action cn-action-${action}`;
      b.dataset.action = action;
      b.title = title;
      b.innerHTML = `${ic}<span>${label}</span>`;
      return b;
    };
    actions.append(
      mk("fill", "Fill", I.sparkle, "Fill in summary and links with AI (⌘↩ in the title)"),
      mk("add-link", "Link", I.plus, "Add a link"),
      mk("expand-node", "More", I.sparkle, "Generate connections from this node (⌘-click for instructions)"),
    );
  }
  actions.classList.toggle("wants-fill", !s.summary && s.links.length === 0 && !!s.title);

  const busy = el.querySelector(".cn-busy") as HTMLDivElement;
  busy.textContent = f.busy || "";
}

function updateNote(el: HTMLElement, s: NoteShape, f: ViewFlags): void {
  if (s.width) {
    el.style.width = `${s.width}px`;
    el.classList.add("fixed-width");
  } else {
    el.style.width = "";
    el.classList.remove("fixed-width");
  }
  setText(el.querySelector(".cn-note-text")!, s.text, f.editing, "text");
}

function updateArea(el: HTMLElement, s: AreaShape, f: ViewFlags): void {
  el.style.width = `${s.width}px`;
  el.style.height = `${s.height}px`;
  setText(el.querySelector(".cn-area-title")!, s.title, f.editing, "title");
}

function updateImage(el: HTMLElement, s: ImageShape): void {
  el.style.width = `${s.width}px`;
  el.style.height = `${s.height}px`;
  const img = el.querySelector("img")!;
  if (img.getAttribute("src") !== s.src) img.src = s.src;
}
