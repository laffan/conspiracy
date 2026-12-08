// Right-hand outline: the lineage as an indented list of node titles.
//
// A lineage is a DAG, not a tree, so a node with several parents is
// listed under each of them (marked as a repeat) rather than breaking
// the outline's nesting; a connection back to an ancestor is listed once,
// marked as a loop, and not followed.

import type { Board } from "./board";
import type { Edge, LineageNode } from "./types";
import { I } from "../ui/icons";

interface Row {
  key: string;
  id: string;
  depth: number;
  via: string;
  repeat: boolean;
  loop: boolean;
  hasChildren: boolean;
}

const MAX_ROWS = 2000;

export function buildOutline(nodes: LineageNode[], edges: Edge[], collapsed: Set<string>): Row[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Edge[]>();
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    hasParent.add(e.to);
  }
  // Children in the order of the parent's links, then top to bottom.
  for (const [from, list] of out) {
    const parent = byId.get(from)!;
    const linkIndex = new Map(parent.links.map((l, i) => [l.id, i]));
    list.sort((a, b) => {
      const la = a.fromLink != null ? linkIndex.get(a.fromLink) ?? 999 : 999;
      const lb = b.fromLink != null ? linkIndex.get(b.fromLink) ?? 999 : 999;
      if (la !== lb) return la - lb;
      const na = byId.get(a.to)!, nb = byId.get(b.to)!;
      return na.position.y - nb.position.y || na.position.x - nb.position.x;
    });
  }
  const byPlace = (a: LineageNode, b: LineageNode) =>
    Number(!!b.root) - Number(!!a.root) || a.position.y - b.position.y || a.position.x - b.position.x;
  const roots = nodes.filter((n) => !hasParent.has(n.id)).sort(byPlace);

  const rows: Row[] = [];
  const shown = new Set<string>();
  const walk = (id: string, depth: number, via: string, path: string[], key: string) => {
    if (rows.length >= MAX_ROWS) return;
    const loop = path.includes(id);
    const repeat = !loop && shown.has(id);
    const kids = out.get(id) ?? [];
    rows.push({ key, id, depth, via, repeat, loop, hasChildren: !loop && kids.length > 0 });
    shown.add(id);
    if (loop || collapsed.has(key)) return;
    for (const e of kids) walk(e.to, depth + 1, e.label, [...path, id], `${key}/${e.id}`);
  };
  for (const r of roots) walk(r.id, 0, "", [], r.id);
  // Whatever is only reachable through a cycle.
  for (const n of nodes.slice().sort(byPlace)) if (!shown.has(n.id)) walk(n.id, 0, "", [], n.id);
  return rows;
}

export class OutlinePanel {
  readonly el: HTMLElement;
  private list: HTMLDivElement;
  private count: HTMLSpanElement;
  private collapsed = new Set<string>();
  private queued = false;
  private visible = false;
  private off: () => void;

  constructor(parent: HTMLElement, private board: Board, onClose: () => void) {
    this.el = document.createElement("aside");
    this.el.className = "cn-outline cn-ui";
    const head = document.createElement("header");
    const title = document.createElement("span");
    title.className = "cn-outline-title";
    title.textContent = "Outline";
    this.count = document.createElement("span");
    this.count.className = "cn-outline-count";
    const close = document.createElement("button");
    close.className = "cn-icon-btn";
    close.title = "Hide outline";
    close.innerHTML = I.close;
    close.addEventListener("click", onClose);
    head.append(title, this.count, close);
    this.list = document.createElement("div");
    this.list.className = "cn-outline-list";
    this.el.append(head, this.list);
    parent.append(this.el);

    this.off = board.onRender((keys) => {
      if (keys.has("shapes") || keys.has("edges") || keys.has("selectedIds")) this.schedule();
    });
    this.list.addEventListener("click", (e) => this.onClick(e));
    this.list.addEventListener("dblclick", (e) => {
      const row = (e.target as Element).closest<HTMLElement>(".cn-outline-row");
      if (!row) return;
      this.board.focusShape(row.dataset.id!);
      this.board.editor.start(row.dataset.id!, "title", { selectAll: true });
    });
    this.list.addEventListener("pointerover", (e) => this.hover((e.target as Element).closest<HTMLElement>(".cn-outline-row")?.dataset.id ?? null));
    this.list.addEventListener("pointerleave", () => this.hover(null));
  }

  setVisible(on: boolean): void {
    this.visible = on;
    this.el.classList.toggle("is-open", on);
    if (on) this.schedule();
  }

  private hovered: string | null = null;
  private hover(id: string | null): void {
    if (id === this.hovered) return;
    if (this.hovered) this.board.nodes.element(this.hovered)?.classList.remove("is-outline-hover");
    this.hovered = id;
    if (id) this.board.nodes.element(id)?.classList.add("is-outline-hover");
  }

  private onClick(e: MouseEvent): void {
    const row = (e.target as Element).closest<HTMLElement>(".cn-outline-row");
    if (!row) return;
    if ((e.target as Element).closest(".cn-outline-toggle")) {
      const key = row.dataset.key!;
      if (this.collapsed.has(key)) this.collapsed.delete(key); else this.collapsed.add(key);
      this.render();
      return;
    }
    const id = row.dataset.id!;
    if (e.shiftKey) this.board.state.toggleSelected(id);
    else this.board.focusShape(id);
  }

  private schedule(): void {
    if (!this.visible || this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.render();
    });
  }

  render(): void {
    const st = this.board.state;
    const nodes = st.nodes();
    const rows = buildOutline(nodes, st.edges, this.collapsed);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    this.count.textContent = nodes.length ? String(nodes.length) : "";
    const frag = document.createDocumentFragment();
    for (const r of rows) {
      const n = byId.get(r.id)!;
      const row = document.createElement("div");
      row.className = "cn-outline-row";
      row.dataset.id = r.id;
      row.dataset.key = r.key;
      row.style.paddingLeft = `${8 + r.depth * 14}px`;
      row.classList.toggle("is-selected", st.selectedIds.has(r.id));
      row.classList.toggle("is-repeat", r.repeat);
      row.classList.toggle("is-loop", r.loop);
      row.classList.toggle("is-root", !!n.root);
      const toggle = document.createElement("span");
      toggle.className = "cn-outline-toggle";
      if (r.hasChildren) {
        toggle.innerHTML = I.chevronDown;
        toggle.classList.toggle("is-collapsed", this.collapsed.has(r.key));
      }
      row.append(toggle);
      if (r.via) {
        const via = document.createElement("span");
        via.className = "cn-outline-via";
        via.textContent = r.via;
        row.append(via);
      }
      const label = document.createElement("span");
      label.className = "cn-outline-label";
      label.textContent = n.title || "Untitled";
      if (!n.title) label.classList.add("is-empty");
      row.append(label);
      if (r.repeat || r.loop) {
        const mark = document.createElement("span");
        mark.className = "cn-outline-mark";
        mark.textContent = r.loop ? "↺" : "↗";
        mark.title = r.loop ? "Leads back to an earlier node" : "Also listed under another parent";
        row.append(mark);
      }
      frag.append(row);
    }
    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cn-outline-empty";
      empty.textContent = "No nodes yet.";
      frag.append(empty);
    }
    this.list.replaceChildren(frag);
  }

  destroy(): void {
    this.off();
    this.el.remove();
  }
}
