// Building and updating the DOM for each box shape.
//
// Hush paints text shapes into a canvas and lays DOM over it only for
// cards and outlines; here every box is DOM, because a lineage node is a
// small document (title, summary, a list of links with attachment dots,
// a thumbnail) that has to take pasted text and be edited in place.

import type { AreaShape, BoxShape, ImageShape, LineageNode, NoteShape } from "./types";
import type { SubgraphLink } from "./state";
import { DEFAULT_NODE_WIDTH, isBlueprint } from "./types";
import { I } from "../ui/icons";
import { KIND_COLORS, KIND_LABELS } from "./kinds";
import { doiUrl, hostOf, scholarUrl } from "../refs/references";

export interface ViewFlags {
  selected: boolean;
  busy: string | null;
  busyLinks: Set<string>;
  /** Field currently being edited on this shape (left alone by updates). */
  editing: string | null;
  /** Links that have outgoing edges. */
  linkedLinks: Set<string>;
  /** Titles of the nodes each link connects to, shown for unlabelled rows. */
  linkTargets: Map<string, string>;
  /** The labels of the connections leaving from each link ("draws on"). */
  linkRelations: Map<string, string[]>;
  /** Graphs made from this node (other projects). */
  subgraphs: SubgraphLink[];
  /** A DOI / PDF lookup is running for this node. */
  refPending: boolean;
  /** Its kind is switched off in the outline's filter. */
  faded: boolean;
  /** The only selected node: its chat is open. */
  chatOpen: boolean;
  /** An answer streaming into its chat ("" before the first words). */
  chatStream: string | undefined;
}

/** Whether Fill has anything to add: a titled node still missing its
 *  summary or any labelled link. */
export function needsFill(n: LineageNode): boolean {
  return !!n.title.trim() && (!n.summary.trim() || !n.links.some((l) => l.label.trim()));
}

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
        // The header (kind and year) comes first: a band in the kind's colour.
        div("cn-meta"),
        div("cn-thumb"),
        div("cn-portrait"),
        div("cn-title cn-field", { "data-field": "title", "data-placeholder": "Title" }),
        div("cn-summary cn-field", { "data-field": "summary", "data-placeholder": "Summary" }),
        createChat(),
        div("cn-refs"),
        div("cn-subgraphs"),
        div("cn-links"),
        div("cn-node-actions"),
        div("cn-busy"),
      );
      const dot = document.createElement("span");
      dot.className = "cn-node-dot";
      dot.title = "Drag to connect";
      const badge = document.createElement("span");
      badge.className = "cn-chat-badge";
      badge.title = "Follow-up chat · select the node to open it";
      badge.innerHTML = I.chat;
      el.append(badge, dot, div("cn-resize cn-resize-e", { "data-resize": "e" }));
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
  el.classList.toggle("is-faded", f.faded);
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
  el.classList.toggle("is-blueprint", isBlueprint(s));
  el.classList.toggle("is-busy", !!f.busy);
  el.classList.toggle("has-image", !!s.image);
  el.dataset.kind = s.kind || "";
  el.style.setProperty("--kind", KIND_COLORS[s.kind || "other"]);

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

  updatePortrait(el.querySelector(".cn-portrait") as HTMLDivElement, s);

  const meta = el.querySelector(".cn-meta") as HTMLDivElement;
  if (f.editing !== "year") {
    const kind = s.kind && s.kind !== "other" ? KIND_LABELS[s.kind] : "";
    meta.replaceChildren();
    // Without a kind, a selected node shows where to choose one.
    const k = document.createElement("span");
    k.className = "cn-kind";
    k.classList.toggle("is-unset", !kind);
    k.dataset.metaKind = "1";
    k.textContent = kind || "kind";
    k.title = "Choose the kind";
    meta.append(k);
    const y = document.createElement("span");
    y.className = "cn-year cn-field";
    y.dataset.field = "year";
    y.dataset.placeholder = "year";
    y.textContent = s.year || "";
    meta.append(y);
    meta.classList.toggle("is-empty", !kind && !s.year);
    meta.classList.toggle("is-band", !!kind);
  }

  setText(el.querySelector(".cn-title")!, s.title, f.editing, "title");
  const summary = el.querySelector(".cn-summary") as HTMLElement;
  setText(summary, s.summary, f.editing, "summary");
  summary.classList.toggle("is-empty", !s.summary);

  updateChat(el, s, f);
  updateRefs(el.querySelector(".cn-refs") as HTMLDivElement, s, f.refPending);
  updateSubgraphs(el.querySelector(".cn-subgraphs") as HTMLDivElement, f.subgraphs);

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
      const rel = document.createElement("span");
      rel.className = "cn-link-rel";
      row.append(label, rel, remove, dot);
    }
    existing.delete(link.id);
    const derived = !link.label ? f.linkTargets.get(link.id) ?? "" : "";
    if (editingLink !== link.id) setText(row.firstElementChild!, link.label || derived, null, "");
    // Editing starts from the real (empty) label, not the shown titles.
    else if (row.classList.contains("is-derived")) row.firstElementChild!.textContent = "";
    row.classList.toggle("is-derived", !!derived && editingLink !== link.id);
    // The kind of connection the row carries, as its edges are labelled.
    const rels = f.linkRelations.get(link.id) ?? [];
    const relText = rels.length > 2 ? `${rels.slice(0, 2).join(", ")} +${rels.length - 2}` : rels.join(", ");
    const relEl = row.querySelector(".cn-link-rel") as HTMLElement;
    if (relEl.textContent !== relText) relEl.textContent = relText;
    relEl.title = rels.length ? `Connection${rels.length > 1 ? "s" : ""}: ${rels.join(", ")}` : "";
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
      mk("set-ref", "Source", I.source, "Set the DOI, PDF or web address for this work, or look it up"),
      mk("expand-node", "More", I.sparkle, "Generate connections from this node (⌘-click for instructions)"),
    );
  }
  actions.classList.toggle("wants-fill", !s.summary && s.links.length === 0 && !!s.title);
  actions.classList.toggle("no-fill", !needsFill(s));

  const busy = el.querySelector(".cn-busy") as HTMLDivElement;
  busy.textContent = f.busy || "";
}

function createChat(): HTMLDivElement {
  const box = div("cn-chat");
  const log = div("cn-chat-log");
  const compose = div("cn-chat-compose");
  const input = document.createElement("textarea");
  input.className = "cn-chat-input";
  input.rows = 1;
  input.placeholder = "Ask a follow-up…";
  input.setAttribute("aria-label", "Ask a follow-up question about this node");
  input.spellcheck = true;
  const send = document.createElement("button");
  send.type = "button";
  send.className = "cn-chat-send";
  send.dataset.action = "chat-send";
  send.title = "Ask (↩) · ⇧↩ for a new line";
  send.innerHTML = I.arrowUp;
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "cn-chat-clear";
  clear.dataset.action = "chat-clear";
  clear.title = "Clear this chat";
  clear.innerHTML = I.trash;
  compose.append(input, send, clear);
  box.append(log, compose);
  return box;
}

/** Grow a chat box to fit what is typed, up to a few lines. */
export function fitChatInput(input: HTMLTextAreaElement): void {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
}

/** The follow-up chat under the summary: open on the only selected node,
 *  collapsed (with a badge in the corner) otherwise. */
function updateChat(el: HTMLElement, s: LineageNode, f: ViewFlags): void {
  const chat = s.chat ?? [];
  const streaming = f.chatStream !== undefined;
  el.classList.toggle("has-chat", chat.length > 0 || streaming);
  el.classList.toggle("is-chat-open", f.chatOpen);
  el.classList.toggle("is-chat-busy", streaming);
  const box = el.querySelector(".cn-chat") as HTMLDivElement;
  const log = box.querySelector(".cn-chat-log") as HTMLDivElement;
  const key = `${chat.length}|${chat[chat.length - 1]?.text.length ?? 0}|${streaming}`;
  if (log.dataset.key !== key) {
    log.dataset.key = key;
    log.replaceChildren(...chat.map((m) => {
      const d = div(`cn-chat-msg is-${m.role}`);
      d.textContent = m.text;
      return d;
    }));
    if (streaming) log.append(div("cn-chat-msg is-assistant is-streaming"));
  }
  if (streaming) {
    const live = log.lastElementChild as HTMLElement;
    const text = f.chatStream ?? "";
    if (live.textContent !== text) live.textContent = text;
    live.classList.toggle("is-waiting", !text);
  }
  const input = box.querySelector(".cn-chat-input") as HTMLTextAreaElement;
  input.disabled = streaming;
  (box.querySelector(".cn-chat-clear") as HTMLElement).hidden = chat.length === 0 || streaming;
}

/** A person's photo, beside the title and summary. Clicking it opens the
 *  Wikipedia article; ⌥-click opens the image's page (author, licence). */
function updatePortrait(box: HTMLDivElement, s: LineageNode): void {
  const p = s.image ? undefined : s.portrait;
  // A person's photo sits beside the title; a work's picture runs the
  // width of the node, whole.
  const work = !!p && s.kind !== "person";
  const key = p ? `${p.src}|${work}` : "";
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren();
  const node = box.closest(".cn-node");
  node?.classList.toggle("has-portrait", !!p);
  node?.classList.toggle("has-work-picture", work);
  if (!p) return;
  const what = work ? "Picture" : "Photo";
  const open = document.createElement("button");
  open.type = "button";
  open.className = "cn-portrait-open";
  open.dataset.action = "open-portrait";
  open.title = `${what} from Wikipedia: ${decodeURIComponent(p.page.split("/wiki/")[1] ?? "").replace(/_/g, " ")}\nClick for the article${p.credit ? ` · ⌥-click for the ${what.toLowerCase()}'s author and licence` : ""}`;
  open.setAttribute("aria-label", "Open the Wikipedia article");
  const img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  img.referrerPolicy = "no-referrer";
  img.loading = "lazy";
  img.src = p.src;
  // A photo that no longer loads takes no space.
  img.addEventListener("error", () => box.closest(".cn-node")?.classList.remove("has-portrait", "has-work-picture"));
  open.append(img);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "cn-portrait-remove";
  remove.dataset.action = "remove-portrait";
  remove.title = `Remove ${what.toLowerCase()}`;
  remove.innerHTML = I.close;
  box.append(open, remove);
}

/** The DOI / PDF / web pills under the summary. Rebuilt only when what
 *  they show changes. */
function updateRefs(box: HTMLDivElement, s: LineageNode, pending: boolean): void {
  const r = s.ref;
  const searchable = s.kind === "work" && !r && s.refLookup === "none" && !!s.title.trim();
  const key = JSON.stringify([r?.doi, r?.pdf, r?.url, r?.source, pending, searchable && scholarUrl(s)]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren();
  const pill = (cls: string, href: string, icon: string, label: string, detail: string, title: string, into: HTMLElement = box) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `cn-ref ${cls}`;
    b.dataset.action = "open-ref";
    b.dataset.href = href;
    b.title = title;
    b.innerHTML = `${icon}<span class="cn-ref-label"></span><span class="cn-ref-detail"></span>`;
    b.querySelector(".cn-ref-label")!.textContent = label;
    b.querySelector(".cn-ref-detail")!.textContent = detail;
    into.append(b);
  };
  const byHand = r?.source === "user";
  if (r?.pdf) {
    pill("cn-ref-pdf", r.pdf, I.doc, "PDF", hostOf(r.pdf), byHand ? `${r.pdf}\nAdded by hand` : `${r.pdf}\nOpen-access copy found through OpenAlex`);
  }
  if (r?.doi) {
    // Open and copy, joined as one control.
    const group = document.createElement("span");
    group.className = "cn-ref-group";
    box.append(group);
    pill("cn-ref-doi", doiUrl(r.doi), I.external, "DOI", r.doi, byHand ? `Open ${doiUrl(r.doi)}\nAdded by hand` : `Open ${doiUrl(r.doi)}\nConfirmed in Crossref`, group);
    const c = document.createElement("button");
    c.type = "button";
    c.className = "cn-ref cn-ref-copy";
    c.dataset.action = "copy-ref";
    c.dataset.copy = doiUrl(r.doi);
    c.title = `Copy ${doiUrl(r.doi)}`;
    c.setAttribute("aria-label", "Copy DOI link");
    c.innerHTML = I.copy;
    group.append(c);
  }
  if (r?.url && !r.pdf) {
    pill("cn-ref-web", r.url, I.link, hostOf(r.url) || "Link", "", byHand ? `${r.url}\nAdded by hand` : `${r.url}\nOpen-access page found through OpenAlex`);
  }
  if (pending) {
    const p = document.createElement("span");
    p.className = "cn-ref cn-ref-pending";
    p.textContent = "Finding source…";
    box.append(p);
  } else if (searchable) {
    pill("cn-ref-search", scholarUrl(s), I.search, "Search", "Google Scholar",
      "No DOI or open-access copy could be confirmed. Search Google Scholar for this work.");
  }
  box.classList.toggle("is-empty", box.childElementCount === 0);
}

/** Buttons that open the graphs made from this node. */
function updateSubgraphs(box: HTMLDivElement, subs: SubgraphLink[]): void {
  const key = JSON.stringify(subs);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...subs.map((g) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cn-subgraph";
    b.dataset.action = "open-subgraph";
    b.dataset.project = g.projectId;
    b.title = `Open the subgraph “${g.title}”`;
    b.innerHTML = `${I.subgraph}<span></span>`;
    b.querySelector("span")!.textContent = g.title;
    return b;
  }));
  box.classList.toggle("is-empty", subs.length === 0);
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
