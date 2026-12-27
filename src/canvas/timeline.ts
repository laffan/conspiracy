// Timeline view: the graph's nodes along a line of years.
//
// A panel over the faded canvas. People are strips from birth to death
// (to the present for the living; fading out when the end is unknown),
// with a tick wherever one of their works falls; works are points at
// their publication; concepts, theories, movements, institutions and
// events are spans when they have an end and points otherwise. Each kind
// has a band of rows of its own, packed so that labels never overlap.
//
// Dates come from the nodes (dates.ts): years the AI gave, or the year
// label. Nodes with neither are listed under the timeline; "Find dates"
// asks the AI for the years of those, and of those dated only roughly.
//
// Layers: the graphs related to the open one (the graph it was made from,
// and the subgraphs made from its nodes, at any depth) can be shown on
// the same timeline. Arranged by kind, a node that is in more than one of
// them is drawn once, with a letter for each graph it is in; arranged by
// graph, each graph has rows of its own, and selecting a node also points
// to the same node in the other graphs. Only the open graph's nodes can be
// dated from here; the others are read from their saved projects.
//
// The timeline is one of the project's two views, beside the graph (the
// Graph | Timeline switch, or ⇧Y): the bottom toolbar's zoom and fit work
// on it, and selecting a node elsewhere (the outline) selects it here.
//
//   click          show its connections on the timeline (and select it)
//   double-click   go to the node in the graph view (in its own graph, if
//                  it is only in another one)
//   drag / scroll  move along; pinch, ⌘ + wheel, + / − zoom; 0 or 1 fits
//   esc            clear the selection

import type { Board } from "./board";
import type { Edge, LineageNode, NodeKind, Shape } from "./types";
import { KIND_COLORS, KIND_LABELS } from "./kinds";
import { formatSpan, formatYear, nodeSpan, THIS_YEAR, type Span } from "./dates";
import { I } from "../ui/icons";

const SECTIONS: { label: string; kinds: NodeKind[] }[] = [
  { label: "People", kinds: ["person"] },
  { label: "Works", kinds: ["work"] },
  { label: "Concepts and theories", kinds: ["concept", "theory"] },
  { label: "Movements and institutions", kinds: ["movement", "institution"] },
  { label: "Events", kinds: ["event"] },
  { label: "Other", kinds: ["other"] },
];

const ROW_H = 22;
const ROW_GAP = 8;
const HEAD_H = 28;
const SECTION_GAP = 16;
const LAYER_H = 34;
const LAYER_GAP = 14;
const AXIS_H = 30;
const PAD_X = 48;
/** Years drawn, fading, for a life whose end is not known. */
const UNKNOWN_LIFE = 40;
/** A life starting this recently with no end is taken to run to now. */
const LIVING = 100;
const MIN_PPY = 0.004;
const MAX_PPY = 120;
const BADGE_W = 16;
const SVG_NS = "http://www.w3.org/2000/svg";
const PREFS_KEY = "conspiracy.timelineLayers";

/** A graph that can be shown on the timeline beside the open one. */
export interface TimelineGraph {
  id: string;
  title: string;
  /** Depth in the family tree (0 for the graph everything came from). */
  depth: number;
  parentId?: string;
  parentNodeId?: string;
}

/** Set by the app: the open graph's family, and a way to read and open it. */
export interface TimelineSource {
  currentId(): string | null;
  /** The graph the open one descends from and every subgraph under it,
   *  in tree order (the open one included). */
  family(): TimelineGraph[];
  load(id: string): Promise<{ shapes: Shape[]; edges: Edge[] } | null>;
  /** Open another graph and go to one of its nodes. */
  open(graphId: string, nodeId: string): void;
}

interface Layer {
  id: string;
  letter: string;
  title: string;
  isBase: boolean;
}

/** A node in one graph. */
interface Source {
  layer: string;
  node: LineageNode;
  span: Span | null;
}

/** The same thing (person, work…) in each graph it is in. */
interface Group {
  sources: Source[];
}

interface Item {
  /** The node's id when it is in the open graph; graph:node otherwise. */
  key: string;
  /** The node drawn: the open graph's, or the one that gave the date. */
  home: Source;
  node: LineageNode;
  /** Its node in the open graph, if it is there. */
  baseId: string | null;
  /** Graphs it is in, in layer order. */
  layers: string[];
  group: Group;
  span: Span;
  kind: NodeKind;
  bar: boolean;
  /** Years drawn (equal for a point). */
  from: number;
  to: number;
  /** The end is open (still going) or unknown: the bar fades out. */
  fade: boolean;
  label: string;
  date: string;
  /** Letters of the graphs it is in, drawn after the label. */
  badges: string[];
  labelW: number;
  // Placed by layout():
  row: number;
  x0: number;
  x1: number;
  y: number;
  inside: boolean;
}

interface Link {
  from: string;
  to: string;
  label: string;
}

interface Band {
  label: string;
  top: number;
  height: number;
  layer?: Layer;
}

interface Prefs {
  /** Per open graph: the other graphs shown with it. */
  shown: Record<string, string[]>;
  by: "kind" | "graph";
}

function loadPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) || "null") as Partial<Prefs> | null;
    if (v && typeof v === "object") {
      return { shown: v.shown && typeof v.shown === "object" ? v.shown : {}, by: v.by === "graph" ? "graph" : "kind" };
    }
  } catch { /* fall through */ }
  return { shown: {}, by: "kind" };
}

function letterFor(i: number): string {
  return i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
}

/** A title for comparing across graphs: case, accents and punctuation aside. */
function titleKey(n: LineageNode): string {
  return n.title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function sectionOf(kind: NodeKind): number {
  return SECTIONS.findIndex((s) => s.kinds.includes(kind));
}

/** How good a date is: exact before rough, given years before a label. */
function spanScore(s: Source, base: string): number {
  if (!s.span) return 0;
  return 8 + (s.span.approx ? 0 : 4) + (s.span.fromLabel ? 0 : 2) + (s.layer === base ? 1 : 0);
}

/** People a work is by: connected to it, or named among its creators. */
function creatorsOf(work: Item, people: Item[], links: Link[]): Item[] {
  const linked = new Set<string>();
  for (const e of links) {
    if (e.from === work.key) linked.add(e.to);
    if (e.to === work.key) linked.add(e.from);
  }
  const names = work.group.sources.map((s) => s.node.creators ?? "").join(" ").toLowerCase();
  return people.filter((p) => {
    if (linked.has(p.key)) return true;
    const family = p.node.title.trim().split(/\s+/).pop()?.toLowerCase() ?? "";
    return family.length > 2 && names.includes(family);
  });
}

export class TimelineView {
  /** Set by the app; without it the timeline shows the open graph only. */
  source: TimelineSource | null = null;

  private el: HTMLDivElement | null = null;
  private scroller!: HTMLDivElement;
  private canvas!: HTMLDivElement;
  private count!: HTMLSpanElement;
  private layersBtn!: HTMLButtonElement;
  private menu: HTMLDivElement | null = null;
  private findBtn!: HTMLButtonElement;
  private undated!: HTMLDivElement;
  private tip!: HTMLDivElement;
  private items: Item[] = [];
  private byId = new Map<string, Item>();
  private links: Link[] = [];
  /** The graphs drawn, the open one first. */
  private active: Layer[] = [];
  private minYear = 0;
  private maxYear = 0;
  private ppy = 1;
  private fitted = false;
  private refitOnLoad = false;
  private selected: string | null = null;
  private finding = false;
  private building = false;
  private queued = false;
  private offState: (() => void) | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pan: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  private pinch: { dist: number; ppy: number } | null = null;
  private measureCtx: CanvasRenderingContext2D | null = null;
  private prefs = loadPrefs();
  /** Other graphs, as last read. Read afresh each time the view opens. */
  private cache = new Map<string, { nodes: LineageNode[]; edges: Edge[] }>();
  private loading = new Set<string>();
  private generation = 0;
  private lastTap: { id: string; t: number } | null = null;
  private onKey = (e: KeyboardEvent) => {
    if (!this.el) return;
    const t = e.target;
    if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== "checkbox")) return;
    const mod = e.metaKey || e.ctrlKey;
    let used = true;
    if (e.key === "Escape") {
      if (this.menu) this.closeMenu();
      else if (this.selected) this.select(null);
      else used = false;
    } else if (!mod && (e.key === "=" || e.key === "+")) this.zoomBy(1.4);
    else if (!mod && (e.key === "-" || e.key === "_")) this.zoomBy(1 / 1.4);
    else if (!mod && (e.key === "0" || e.key === "1")) this.fit();
    else if (!mod && e.key === "Y") this.close();
    else used = false;
    if (used) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  private onOutside = (e: PointerEvent) => {
    const t = e.target as Node | null;
    if (this.menu && t && !this.menu.contains(t) && !this.layersBtn.contains(t)) this.closeMenu();
  };

  constructor(private board: Board) {}

  get isOpen(): boolean {
    return !!this.el;
  }

  toggle(): void {
    if (this.el) this.close(); else this.open();
  }

  open(): void {
    if (this.el) return;
    this.board.lineage.close();
    this.build();
    this.fitted = false;
    this.resetLayers();
    const sel = [...this.board.state.selectedIds];
    this.selected = sel.length === 1 && this.board.state.getNode(sel[0]) ? sel[0] : null;
    this.offState = this.board.state.onChange((keys) => {
      // Another project: start again from the whole of it.
      if (keys.includes("loaded")) {
        this.fitted = false;
        this.selected = null;
        this.closeMenu();
        this.resetLayers();
      }
      if (keys.some((k) => k === "shapes" || k === "edges" || k === "loaded")) this.schedule();
      else if (keys.includes("selectedIds")) this.followSelection();
    });
    window.addEventListener("keydown", this.onKey, true);
    this.board.root.classList.add("is-timeline");
    document.body.classList.add("timeline-open");
    this.render();
    if (this.selected) requestAnimationFrame(() => this.reveal(this.selected!));
    this.board.root.dispatchEvent(new Event("cn-timeline"));
  }

  close(): void {
    if (!this.el) return;
    this.closeMenu();
    this.el.remove();
    this.el = null;
    this.offState?.();
    this.offState = null;
    window.removeEventListener("keydown", this.onKey, true);
    this.board.root.classList.remove("is-timeline");
    document.body.classList.remove("timeline-open");
    this.pointers.clear();
    this.pan = null;
    this.pinch = null;
    this.board.root.dispatchEvent(new Event("cn-timeline"));
  }

  /** An AI request is running (or has finished): while the timeline is
   *  empty it says that it is being built. */
  setBusy(busy: boolean): void {
    if (this.building === busy) return;
    this.building = busy;
    if (this.el) this.schedule();
  }

  /** A node selected somewhere else (the outline, a search) is selected
   *  and scrolled into view here too. */
  private followSelection(): void {
    const sel = [...this.board.state.selectedIds];
    if (sel.length !== 1 || sel[0] === this.selected || !this.byId.has(sel[0])) return;
    this.select(sel[0]);
    this.reveal(sel[0]);
  }

  /** The list of projects changed (one added, renamed or removed). */
  graphsChanged(): void {
    if (!this.el) return;
    if (this.menu) this.renderMenu();
    this.schedule();
  }

  private schedule(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      if (this.el) this.render();
    });
  }

  // ---------- shell ----------

  private build(): void {
    const el = document.createElement("div");
    el.className = "cn-timeline cn-ui";
    const panel = document.createElement("div");
    panel.className = "cn-tl-panel";

    const head = document.createElement("div");
    head.className = "cn-tl-head";
    const icon = document.createElement("span");
    icon.className = "cn-tl-icon";
    icon.innerHTML = I.timeline;
    const title = document.createElement("span");
    title.className = "cn-tl-title";
    title.textContent = "Timeline";
    this.count = document.createElement("span");
    this.count.className = "cn-tl-count";
    const spacer = document.createElement("span");
    spacer.className = "cn-tl-spacer";
    this.layersBtn = document.createElement("button");
    this.layersBtn.type = "button";
    this.layersBtn.className = "cn-btn cn-tl-layers-btn";
    this.layersBtn.setAttribute("aria-haspopup", "true");
    this.layersBtn.addEventListener("click", () => { if (this.menu) this.closeMenu(); else this.openMenu(); });
    this.findBtn = document.createElement("button");
    this.findBtn.type = "button";
    this.findBtn.className = "cn-btn cn-tl-find";
    this.findBtn.addEventListener("click", () => { void this.findDates(); });
    head.append(icon, title, this.count, spacer, this.layersBtn, this.findBtn);

    this.scroller = document.createElement("div");
    this.scroller.className = "cn-tl-scroll";
    this.canvas = document.createElement("div");
    this.canvas.className = "cn-tl-canvas";
    this.scroller.append(this.canvas);

    this.undated = document.createElement("div");
    this.undated.className = "cn-tl-undated";

    this.tip = document.createElement("div");
    this.tip.className = "cn-tl-tip";
    this.tip.hidden = true;

    panel.append(head, this.scroller, this.undated);
    el.append(panel, this.tip);
    document.body.append(el);
    this.el = el;
    this.wire();
  }

  private wire(): void {
    const sc = this.scroller;
    sc.addEventListener("wheel", (e) => {
      // As on the canvas: a swipe or the wheel scrolls (the panel's own
      // scrolling); a pinch (a wheel with ctrlKey), ⌘ + wheel or Ctrl +
      // wheel zooms.
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      e.preventDefault();
      const r = sc.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? sc.clientHeight : 1;
      const dy = Math.max(-120, Math.min(120, e.deltaY * unit));
      this.zoomBy(Math.exp(-dy * (e.ctrlKey && Math.abs(dy) < 50 ? 0.01 : 0.0025)), e.clientX - r.left);
    }, { passive: false });
    // Safari (and the macOS app) report trackpad pinches as gestures.
    let gestureScale = 1;
    sc.addEventListener("gesturestart", (e) => { e.preventDefault(); gestureScale = 1; });
    sc.addEventListener("gesturechange", (e) => {
      e.preventDefault();
      const g = e as unknown as { scale: number; clientX: number };
      const f = g.scale / gestureScale;
      gestureScale = g.scale;
      const r = sc.getBoundingClientRect();
      if (Number.isFinite(f) && f > 0) this.zoomBy(f, g.clientX - r.left);
    });
    sc.addEventListener("pointerdown", (e) => this.down(e));
    sc.addEventListener("pointermove", (e) => this.move(e));
    sc.addEventListener("pointerup", (e) => this.up(e));
    sc.addEventListener("pointercancel", (e) => this.up(e, true));
    sc.addEventListener("pointerleave", () => { this.tip.hidden = true; });
  }

  private itemAt(t: EventTarget | null): string | null {
    return (t as Element | null)?.closest?.<HTMLElement>("[data-node]")?.dataset.node ?? null;
  }

  private down(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.scroller.setPointerCapture(e.pointerId);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), ppy: this.ppy };
      this.pan = null;
      return;
    }
    this.pan = { x: e.clientX, y: e.clientY, left: this.scroller.scrollLeft, top: this.scroller.scrollTop, moved: false };
  }

  private move(e: PointerEvent): void {
    if (!this.pointers.has(e.pointerId)) {
      if (e.pointerType !== "touch") this.hover(e);
      return;
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const r = this.scroller.getBoundingClientRect();
      if (this.pinch.dist > 0) this.zoomTo(this.pinch.ppy * (d / this.pinch.dist), (a.x + b.x) / 2 - r.left);
      return;
    }
    const p = this.pan;
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < 4) return;
    p.moved = true;
    this.tip.hidden = true;
    this.scroller.scrollLeft = p.left - dx;
    this.scroller.scrollTop = p.top - dy;
  }

  private up(e: PointerEvent, cancelled = false): void {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    const wasPan = this.pan;
    if (this.pointers.size < 2) this.pinch = null;
    if (this.pointers.size === 0) this.pan = null;
    if (cancelled || !wasPan || wasPan.moved) return;
    // A tap or click (the scroller holds the pointer: look under it). A
    // second one on the same item soon after goes to it on the canvas (a
    // double-click, which touch screens don't send reliably).
    const id = this.itemAt(document.elementFromPoint(e.clientX, e.clientY));
    const it = id ? this.byId.get(id) : undefined;
    const now = performance.now();
    if (it && this.lastTap?.id === id && now - this.lastTap.t < 400) {
      this.lastTap = null;
      this.goTo(it);
      return;
    }
    this.lastTap = id ? { id, t: now } : null;
    this.select(id === this.selected ? null : id);
    if (it?.baseId) this.board.state.setSelection([it.baseId]);
  }

  /** Close the view and show the item's node on the canvas, opening its
   *  own graph when it isn't in this one. */
  private goTo(it: Item): void {
    this.close();
    if (it.baseId) this.board.focusShape(it.baseId);
    else this.source?.open(it.home.layer, it.home.node.id);
  }

  // ---------- layers ----------

  private baseId(): string {
    return this.source?.currentId() ?? "";
  }

  private family(): TimelineGraph[] {
    return this.source?.family() ?? [];
  }

  /** The other graphs chosen for the open one (that still exist). */
  private shownIds(): string[] {
    const base = this.baseId();
    const fam = new Set(this.family().map((g) => g.id));
    return (this.prefs.shown[base] ?? []).filter((id) => id !== base && fam.has(id));
  }

  private byGraph(): boolean {
    return this.prefs.by === "graph" && this.active.length > 1;
  }

  /** Read the other graphs afresh (they may have changed since). */
  private resetLayers(): void {
    this.generation++;
    this.cache.clear();
    this.loading.clear();
    this.refitOnLoad = this.shownIds().length > 0;
    this.ensureLoaded();
  }

  private ensureLoaded(): void {
    const src = this.source;
    if (!src) return;
    const gen = this.generation;
    for (const id of this.shownIds()) {
      if (this.cache.has(id) || this.loading.has(id)) continue;
      this.loading.add(id);
      src.load(id)
        .then((f) => f, () => null)
        .then((f) => {
          if (gen !== this.generation) return;
          this.loading.delete(id);
          this.cache.set(id, {
            nodes: (f?.shapes ?? []).filter((s): s is LineageNode => s.type === "node"),
            edges: f?.edges ?? [],
          });
          if (this.loading.size === 0 && this.refitOnLoad) {
            this.refitOnLoad = false;
            this.fitted = false;
          }
          if (this.el) {
            if (this.menu) this.renderMenu();
            this.schedule();
          }
        });
    }
  }

  private setShown(id: string, on: boolean): void {
    const base = this.baseId();
    const list = new Set(this.shownIds());
    if (on) list.add(id); else list.delete(id);
    if (list.size) this.prefs.shown[base] = [...list];
    else delete this.prefs.shown[base];
    this.savePrefs();
    this.fitted = false;
    this.refitOnLoad = on;
    this.ensureLoaded();
    this.render();
    this.renderMenu();
  }

  private setArrange(by: Prefs["by"]): void {
    if (this.prefs.by === by) return;
    this.prefs.by = by;
    this.savePrefs();
    this.render();
    this.renderMenu();
  }

  private savePrefs(): void {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs)); } catch { /* full or blocked */ }
  }

  private openMenu(): void {
    if (!this.el || this.menu) return;
    this.menu = document.createElement("div");
    this.menu.className = "cn-tl-menu";
    this.menu.setAttribute("role", "dialog");
    this.menu.setAttribute("aria-label", "Graphs on the timeline");
    this.el.append(this.menu);
    this.renderMenu();
    const r = this.layersBtn.getBoundingClientRect();
    const host = this.el.getBoundingClientRect();
    this.menu.style.top = `${Math.round(r.bottom - host.top + 6)}px`;
    this.menu.style.right = `${Math.max(8, Math.round(host.right - r.right))}px`;
    this.layersBtn.classList.add("is-active");
    this.layersBtn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", this.onOutside, true);
  }

  private closeMenu(): void {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    this.layersBtn.classList.remove("is-active");
    this.layersBtn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", this.onOutside, true);
  }

  private renderMenu(): void {
    const m = this.menu;
    if (!m) return;
    const base = this.baseId();
    const shown = new Set(this.shownIds());
    const fam = this.family();
    const head = document.createElement("div");
    head.className = "cn-tl-menu-label";
    head.textContent = "Graphs on the timeline";
    const rows = fam.map((g, i) => {
      const row = document.createElement("label");
      row.className = "cn-tl-layer-row";
      row.style.setProperty("--depth", String(g.depth));
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = g.id === base || shown.has(g.id);
      box.disabled = g.id === base;
      box.addEventListener("change", () => this.setShown(g.id, box.checked));
      const badge = document.createElement("span");
      badge.className = `cn-tl-badge${g.id === base ? " is-base" : ""}`;
      badge.textContent = letterFor(i);
      const title = document.createElement("span");
      title.className = "cn-tl-layer-title";
      title.textContent = g.title || "Untitled";
      title.title = g.title || "Untitled";
      row.append(box, badge, title);
      const note = g.id === base ? "this graph" : this.loading.has(g.id) ? "reading…" : "";
      if (note) {
        const n = document.createElement("span");
        n.className = "cn-tl-layer-note";
        n.textContent = note;
        row.append(n);
      }
      return row;
    });
    const arrange = document.createElement("div");
    arrange.className = "cn-tl-menu-label";
    arrange.textContent = "Arrange";
    const seg = document.createElement("div");
    seg.className = "cn-tl-seg";
    const several = shown.size > 0;
    for (const [by, label, hint] of [
      ["kind", "By kind", "One set of rows per kind; a node in several graphs is drawn once"],
      ["graph", "By graph", "Each graph has rows of its own"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = hint;
      b.disabled = !several;
      b.setAttribute("aria-pressed", String(this.prefs.by === by));
      b.addEventListener("click", () => this.setArrange(by));
      seg.append(b);
    }
    const hint = document.createElement("div");
    hint.className = "cn-tl-menu-hint";
    hint.textContent = several
      ? (this.prefs.by === "kind"
        ? "Letters after a name show which graphs it is in."
        : "Selecting a node also points to it in the other graphs.")
      : "Tick a graph to add its nodes to this timeline.";
    m.replaceChildren(head, ...rows, arrange, seg, hint);
  }

  private renderLayersBtn(): void {
    const fam = this.family();
    this.layersBtn.hidden = fam.length < 2;
    const n = this.shownIds().length;
    this.layersBtn.innerHTML = `${I.layers}<span>Graphs</span>${n ? `<span class="cn-tl-layers-n">+${n}</span>` : ""}`;
    this.layersBtn.title = n
      ? `Showing ${n} related graph${n === 1 ? "" : "s"} with this one`
      : "Show related graphs (subgraphs, or the graph this one came from) on the same timeline";
  }

  // ---------- data ----------

  /** The open graph and the other graphs shown, with their nodes. */
  private layerData(): { layer: Layer; nodes: LineageNode[]; edges: Edge[]; graph?: TimelineGraph }[] {
    const st = this.board.state;
    const base = this.baseId();
    const fam = this.family();
    const letters = new Map(fam.map((g, i) => [g.id, letterFor(i)]));
    const out: { layer: Layer; nodes: LineageNode[]; edges: Edge[]; graph?: TimelineGraph }[] = [{
      layer: { id: base, letter: letters.get(base) ?? "", title: fam.find((g) => g.id === base)?.title ?? "This graph", isBase: true },
      nodes: st.nodes(),
      edges: st.edges,
      graph: fam.find((g) => g.id === base),
    }];
    const shown = new Set(this.shownIds());
    for (const g of fam) {
      const data = shown.has(g.id) ? this.cache.get(g.id) : undefined;
      if (!data) continue;
      out.push({ layer: { id: g.id, letter: letters.get(g.id) ?? "", title: g.title, isBase: false }, ...data, graph: g });
    }
    return out;
  }

  /** Match up the nodes of the graphs drawn: a subgraph's root is the node
   *  it was made from; otherwise the same title (in the same band) is the
   *  same thing. A graph's own nodes are never merged with each other. */
  private groups(data: ReturnType<TimelineView["layerData"]>): Map<string, Group> {
    const groupOf = new Map<string, Group>();
    const byTitle = new Map<string, Group[]>();
    const roots = new Map<string, string>();
    for (const d of data) {
      const r = d.nodes.find((n) => n.root);
      if (r) roots.set(d.layer.id, r.id);
    }
    const has = (g: Group, layer: string) => g.sources.some((s) => s.layer === layer);
    for (const d of data) {
      const L = d.layer.id;
      for (const n of d.nodes) {
        const src: Source = { layer: L, node: n, span: nodeSpan(n) };
        const candidates: (Group | undefined)[] = [];
        // This graph's root ↔ the node in its parent it was made from.
        if (d.graph?.parentId && d.graph.parentNodeId && roots.get(L) === n.id) {
          candidates.push(groupOf.get(`${d.graph.parentId}:${d.graph.parentNodeId}`));
        }
        // A node here that a subgraph (already placed) was made from.
        for (const c of data) {
          if (c.graph?.parentId === L && c.graph.parentNodeId === n.id && roots.has(c.layer.id)) {
            candidates.push(groupOf.get(`${c.layer.id}:${roots.get(c.layer.id)}`));
          }
        }
        const tk = titleKey(n);
        const key = tk ? `${sectionOf(n.kind ?? "other")}|${tk}` : "";
        if (key) candidates.push(...(byTitle.get(key) ?? []));
        let g = candidates.find((c): c is Group => !!c && !has(c, L));
        if (!g) {
          g = { sources: [] };
          if (key) (byTitle.get(key) ?? byTitle.set(key, []).get(key)!).push(g);
        }
        g.sources.push(src);
        groupOf.set(`${L}:${n.id}`, g);
      }
    }
    return groupOf;
  }

  private collect(): LineageNode[] {
    const base = this.baseId();
    const data = this.layerData();
    this.active = data.map((d) => d.layer);
    const order = new Map(this.active.map((l, i) => [l.id, i]));
    const letter = new Map(this.active.map((l) => [l.id, l.letter]));
    const several = this.active.length > 1;
    const byGraph = this.byGraph();
    const groupOf = this.groups(data);
    this.items = [];
    this.byId.clear();
    this.links = [];
    // graph:node → the key of the item it is drawn as.
    const keyOf = new Map<string, string>();
    const keyFor = (s: Source) => s.layer === base ? s.node.id : `${s.layer}:${s.node.id}`;

    const add = (home: Source, group: Group, layers: string[]) => {
      const n = home.node;
      const span = home.span!;
      const kind = n.kind ?? "other";
      let from = span.start, to = span.end ?? span.start, fade = false, bar = to > from;
      if (!bar && span.open) { to = Math.max(from + 1, THIS_YEAR); fade = true; bar = true; }
      if (!bar && kind === "person") {
        to = from > THIS_YEAR - LIVING ? THIS_YEAR : from + UNKNOWN_LIFE;
        fade = true;
        bar = to > from;
      }
      const baseSrc = byGraph ? (home.layer === base ? home : undefined) : group.sources.find((s) => s.layer === base);
      const badges = !byGraph && several && !(layers.length === 1 && layers[0] === base)
        ? layers.map((l) => letter.get(l) ?? "").sort((a, b) => a.length - b.length || a.localeCompare(b)) : [];
      const item: Item = {
        key: baseSrc ? baseSrc.node.id : keyFor(home),
        home, node: baseSrc?.node ?? n, baseId: baseSrc?.node.id ?? null, layers, group,
        span, kind, bar, from, to, fade,
        label: (baseSrc?.node ?? n).title.trim() || "Untitled",
        date: formatSpan(span),
        badges,
        labelW: 0, row: 0, x0: 0, x1: 0, y: 0, inside: false,
      };
      item.labelW = this.textWidth(item.label, 600) + badges.length * BADGE_W + (badges.length ? 4 : 0)
        + (bar ? 0 : 8 + this.textWidth(item.date, 400, 11));
      this.items.push(item);
      this.byId.set(item.key, item);
      return item;
    };

    const seen = new Set<Group>();
    for (const d of data) {
      for (const n of d.nodes) {
        const g = groupOf.get(`${d.layer.id}:${n.id}`)!;
        if (byGraph) {
          const s = g.sources.find((x) => x.layer === d.layer.id && x.node.id === n.id)!;
          if (s.span) keyOf.set(`${s.layer}:${n.id}`, add(s, g, [s.layer]).key);
          continue;
        }
        if (seen.has(g)) continue;
        seen.add(g);
        // The best date among the graphs it is in.
        const home = [...g.sources].sort((a, b) => spanScore(b, base) - spanScore(a, base)
          || (order.get(a.layer) ?? 0) - (order.get(b.layer) ?? 0))[0];
        if (!home.span) continue;
        const layers = [...new Set(g.sources.map((s) => s.layer))].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
        const it = add(home, g, layers);
        for (const s of g.sources) keyOf.set(`${s.layer}:${s.node.id}`, it.key);
      }
    }

    // Connections, between items, from every graph drawn.
    const seenLink = new Set<string>();
    for (const d of data) {
      for (const e of d.edges) {
        const a = keyOf.get(`${d.layer.id}:${e.from}`), b = keyOf.get(`${d.layer.id}:${e.to}`);
        if (!a || !b || a === b) continue;
        const k = `${a}\n${b}\n${e.label}`;
        if (seenLink.has(k)) continue;
        seenLink.add(k);
        this.links.push({ from: a, to: b, label: e.label });
      }
    }

    if (this.items.length) {
      let lo = Infinity, hi = -Infinity;
      for (const it of this.items) { lo = Math.min(lo, it.from); hi = Math.max(hi, it.to); }
      if (hi - lo < 10) { const c = (lo + hi) / 2; lo = c - 5; hi = c + 5; }
      const pad = Math.max(1, (hi - lo) * 0.03);
      this.minYear = Math.floor(lo - pad);
      this.maxYear = Math.ceil(hi + pad);
    }
    // This graph's nodes with no date here (nor, arranged by kind, in any
    // other graph they are in).
    return data[0].nodes.filter((n) => !keyOf.has(`${base}:${n.id}`));
  }

  private textWidth(text: string, weight: number, size = 12): number {
    if (!this.measureCtx) this.measureCtx = document.createElement("canvas").getContext("2d");
    const ctx = this.measureCtx;
    if (!ctx) return text.length * size * 0.55;
    const family = getComputedStyle(document.body).getPropertyValue("--ui-font") || "sans-serif";
    ctx.font = `${weight} ${size}px ${family}`;
    return Math.ceil(ctx.measureText(text).width);
  }

  private x(year: number): number {
    return PAD_X + (year - this.minYear) * this.ppy;
  }

  /** Put every item in its kind's band, in the first row it fits; arranged
   *  by graph, each graph has a block of bands of its own. */
  private layout(): { height: number; width: number; bands: Band[] } {
    const bands: Band[] = [];
    let top = AXIS_H + 10;
    let right = this.x(this.maxYear) + PAD_X;
    const blocks = this.byGraph()
      ? this.active.map((l) => ({ layer: l as Layer | undefined, items: this.items.filter((it) => it.home.layer === l.id) }))
      : [{ layer: undefined as Layer | undefined, items: this.items }];
    for (const block of blocks) {
      if (!block.items.length) continue;
      const start = top;
      let head: Band | undefined;
      if (block.layer) {
        head = { label: block.layer.title, top, height: 0, layer: block.layer };
        bands.push(head);
        top += LAYER_H;
      }
      for (const sec of SECTIONS) {
        const list = block.items.filter((it) => sec.kinds.includes(it.kind)).sort((a, b) => a.from - b.from || b.to - a.to);
        if (list.length === 0) continue;
        const rows: number[] = [];
        for (const it of list) {
          it.x0 = this.x(it.from);
          it.x1 = it.bar ? Math.max(this.x(it.to), it.x0 + 8) : it.x0;
          it.inside = it.bar && it.labelW + 18 <= it.x1 - it.x0;
          const left = it.bar ? it.x0 : it.x0 - 7;
          const end = it.bar ? (it.inside ? it.x1 : it.x1 + 8 + it.labelW) : it.x0 + 10 + it.labelW;
          let row = rows.findIndex((r) => r <= left);
          if (row < 0) { row = rows.length; rows.push(0); }
          rows[row] = end + 12;
          it.row = row;
          it.y = top + HEAD_H + row * (ROW_H + ROW_GAP);
          right = Math.max(right, end + PAD_X);
        }
        const height = HEAD_H + rows.length * (ROW_H + ROW_GAP);
        bands.push({ label: sec.label, top, height });
        top += height + SECTION_GAP;
      }
      if (head) {
        head.height = top - start;
        top += LAYER_GAP;
      }
    }
    return { height: top + 10, width: right, bands };
  }

  private fitPPY(): number {
    const w = Math.max(200, this.scroller.clientWidth - PAD_X * 2 - 140);
    return Math.max(MIN_PPY, Math.min(MAX_PPY, w / Math.max(1, this.maxYear - this.minYear)));
  }

  // ---------- drawing ----------

  render(): void {
    if (!this.el) return;
    const keepYear = this.fitted ? this.yearAt(0) : null;
    this.ensureLoaded();
    const undated = this.collect();
    if (!this.fitted) this.ppy = this.fitPPY();
    this.renderUndated(undated);
    this.renderHead(undated.length);
    this.renderLayersBtn();
    if (this.items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cn-tl-empty";
      if (this.building) {
        // The subject is on the board, waiting for the rest: not "undated".
        this.undated.hidden = true;
        this.count.textContent = "";
        this.findBtn.hidden = true;
        empty.classList.add("is-building");
        empty.innerHTML = `<span class="cn-spinner"></span><span>Building the timeline…</span>`;
      } else if (this.board.state.nodes().length || this.active.length > 1) {
        empty.textContent = "No node has a date yet. Add years to nodes, or use Find dates.";
      } else {
        const title = document.createElement("p");
        title.className = "cn-tl-empty-title";
        const sub = document.createElement("p");
        if (this.board.state.shapes.length) {
          // Started by hand, with no nodes yet: the prompt entry is put away.
          title.textContent = "No nodes yet. Add some in the graph view, or press / to build from a subject.";
          sub.textContent = "Nodes with a year appear here.";
        } else {
          title.textContent = "Name a subject above and build its timeline.";
          sub.textContent = "The same nodes, connected, make its graph: switch views at any time.";
        }
        empty.append(title, sub);
      }
      this.canvas.replaceChildren(empty);
      this.canvas.style.width = "";
      this.canvas.style.height = "";
      return;
    }
    this.draw();
    if (keepYear !== null) this.scroller.scrollLeft = this.x(keepYear) - 0;
    this.fitted = true;
  }

  private yearAt(px: number): number {
    return this.minYear + (this.scroller.scrollLeft + px - PAD_X) / this.ppy;
  }

  private draw(): void {
    const { width, height, bands } = this.layout();
    const c = this.canvas;
    c.style.width = `${Math.ceil(width)}px`;
    c.style.height = `${Math.ceil(height)}px`;
    // Bands and the axis run the panel's width when the timeline is shorter.
    const full = Math.max(Math.ceil(width), this.scroller.clientWidth);
    const frag = document.createDocumentFragment();

    // Grid and axis.
    const step = this.tickStep();
    const grid = document.createElementNS(SVG_NS, "svg");
    grid.classList.add("cn-tl-grid");
    grid.setAttribute("width", String(full));
    grid.setAttribute("height", String(Math.ceil(height)));
    const axis = document.createElement("div");
    axis.className = "cn-tl-axis";
    axis.style.width = `${full}px`;
    const first = Math.ceil(this.minYear / step) * step;
    for (let y = first; y <= this.maxYear; y += step) {
      if (y === 0) continue;
      const x = Math.round(this.x(y)) + 0.5;
      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", String(x));
      line.setAttribute("x2", String(x));
      line.setAttribute("y1", String(AXIS_H));
      line.setAttribute("y2", String(height));
      grid.append(line);
      const t = document.createElement("span");
      t.className = "cn-tl-tick";
      t.style.left = `${x}px`;
      t.textContent = formatYear(y);
      axis.append(t);
    }
    if (THIS_YEAR >= this.minYear && THIS_YEAR <= this.maxYear) {
      const x = Math.round(this.x(THIS_YEAR)) + 0.5;
      const now = document.createElementNS(SVG_NS, "line");
      now.classList.add("cn-tl-now");
      for (const [k, v] of [["x1", x], ["x2", x], ["y1", AXIS_H], ["y2", height]] as const) now.setAttribute(k, String(v));
      grid.append(now);
      const t = document.createElement("span");
      t.className = "cn-tl-tick is-now";
      t.style.left = `${x}px`;
      t.textContent = "now";
      axis.append(t);
    }
    frag.append(grid, axis);

    for (const b of bands) {
      const band = document.createElement("div");
      band.className = "cn-tl-band";
      band.style.top = `${b.top}px`;
      band.style.height = `${b.height}px`;
      band.style.width = `${full}px`;
      const label = document.createElement("div");
      if (b.layer) {
        band.classList.add("is-layer");
        label.className = "cn-tl-layer-label";
        const badge = document.createElement("span");
        badge.className = `cn-tl-badge${b.layer.isBase ? " is-base" : ""}`;
        badge.textContent = b.layer.letter;
        const name = document.createElement("span");
        name.textContent = b.label || "Untitled";
        label.append(badge, name);
        if (b.layer.isBase) {
          const note = document.createElement("span");
          note.className = "cn-tl-layer-note";
          note.textContent = "this graph";
          label.append(note);
        }
      } else {
        label.className = "cn-tl-band-label";
        label.textContent = b.label;
      }
      band.append(label);
      frag.append(band);
    }

    const people = this.items.filter((it) => it.kind === "person" && it.bar);
    const worksBy = new Map<string, Item[]>();
    const byGraph = this.byGraph();
    for (const w of this.items.filter((it) => it.kind === "work")) {
      const candidates = byGraph ? people.filter((p) => p.home.layer === w.home.layer) : people;
      for (const p of creatorsOf(w, candidates, this.links)) {
        (worksBy.get(p.key) ?? worksBy.set(p.key, []).get(p.key)!).push(w);
      }
    }
    const faded = this.board.state.fadedKinds;
    const base = this.baseId();
    for (const it of this.items) {
      const el = document.createElement("div");
      el.dataset.node = it.key;
      el.style.setProperty("--kind", KIND_COLORS[it.kind]);
      el.classList.toggle("is-faded", faded.has(it.kind));
      el.classList.toggle("is-approx", !!it.span.approx);
      el.classList.toggle("is-elsewhere", !it.layers.includes(base));
      const label = document.createElement("span");
      label.className = "cn-tl-label";
      label.textContent = it.label;
      if (it.badges.length) {
        const badges = document.createElement("span");
        badges.className = "cn-tl-badges";
        for (const l of it.badges) {
          const b = document.createElement("span");
          b.className = "cn-tl-badge";
          b.textContent = l;
          badges.append(b);
        }
        label.append(badges);
      }
      if (it.bar) {
        el.className += " cn-tl-item cn-tl-bar";
        el.classList.toggle("is-fading", it.fade);
        el.classList.toggle("is-outside", !it.inside);
        el.style.left = `${it.x0}px`;
        el.style.top = `${it.y}px`;
        el.style.width = `${it.x1 - it.x0}px`;
        const fill = document.createElement("span");
        fill.className = "cn-tl-fill";
        // Their works, as ticks along the strip.
        for (const w of worksBy.get(it.key) ?? []) {
          if (w.from < it.from || w.from > it.to) continue;
          const tick = document.createElement("span");
          tick.className = "cn-tl-work-tick";
          tick.style.left = `${this.x(w.from) - it.x0}px`;
          fill.append(tick);
        }
        el.append(fill, label);
      } else {
        el.className += ` cn-tl-item cn-tl-point ${it.kind === "work" ? "is-work" : ""}`;
        el.style.left = `${it.x0}px`;
        el.style.top = `${it.y}px`;
        const mark = document.createElement("span");
        mark.className = "cn-tl-mark";
        const date = document.createElement("span");
        date.className = "cn-tl-date";
        date.textContent = it.date;
        el.append(mark, label, date);
      }
      frag.append(el);
    }
    const links = document.createElementNS(SVG_NS, "svg");
    links.classList.add("cn-tl-links");
    links.setAttribute("width", String(Math.ceil(width)));
    links.setAttribute("height", String(Math.ceil(height)));
    frag.append(links);
    c.replaceChildren(frag);
    this.paintSelection();
  }

  private tickStep(): number {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
    return steps.find((s) => s * this.ppy >= 64) ?? 10000;
  }

  private renderHead(undated: number): void {
    const n = this.items.length;
    const graphs = this.active.length;
    this.count.textContent = n || undated
      ? `${n} dated${undated ? ` · ${undated} without a date` : ""}${graphs > 1 ? ` · ${graphs} graphs` : ""}`
      : "";
    const want = this.toDate();
    this.findBtn.hidden = want.length === 0 && !this.finding;
    this.findBtn.disabled = this.finding;
    this.findBtn.innerHTML = `${I.sparkle}<span>${this.finding ? "Finding dates…" : `Find dates (${want.length})`}</span>`;
    this.findBtn.title = this.finding
      ? "Asking the AI for years"
      : `Ask the AI for the years of ${want.length} node${want.length === 1 ? "" : "s"} in this graph with no date, or only a rough one`;
  }

  private renderUndated(list: LineageNode[]): void {
    this.undated.replaceChildren();
    this.undated.hidden = list.length === 0;
    if (!list.length) return;
    const label = document.createElement("span");
    label.className = "cn-tl-undated-label";
    label.textContent = "No date";
    this.undated.append(label);
    for (const n of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cn-tl-chip";
      b.style.setProperty("--kind", KIND_COLORS[n.kind ?? "other"]);
      b.textContent = n.title || "Untitled";
      b.title = "Go to the node and give it a year";
      b.addEventListener("click", () => {
        this.close();
        this.board.focusShape(n.id);
        requestAnimationFrame(() => this.board.editor.start(n.id, "year"));
      });
      this.undated.append(b);
    }
  }

  /** Nodes worth asking the AI about: no years of their own (for their
   *  current label), and no date or only a rough one from the label. */
  private toDate(): LineageNode[] {
    return this.board.state.nodes().filter((n) => {
      if (!n.title.trim()) return false;
      if (n.dates && n.dates.label === (n.year ?? "")) return false;
      const span = nodeSpan(n);
      if (!span) return true;
      return !!span.approx || (n.kind === "person" && span.end === undefined && !span.open);
    });
  }

  private async findDates(): Promise<void> {
    const ids = this.toDate().map((n) => n.id);
    if (!ids.length || this.finding) return;
    this.finding = true;
    this.renderHead(0);
    try {
      await this.board.hooks.findDates(ids);
    } finally {
      this.finding = false;
      if (this.el) this.render();
    }
  }

  // ---------- selection and connections ----------

  private select(id: string | null): void {
    this.selected = id && this.byId.has(id) ? id : null;
    this.paintSelection();
  }

  private paintSelection(): void {
    const sel = this.selected && this.byId.has(this.selected) ? this.selected : null;
    const related = new Map<string, { label: string; same: boolean }>();
    if (sel) {
      for (const e of this.links) {
        if (e.from === sel && this.byId.has(e.to)) related.set(e.to, { label: e.label, same: false });
        if (e.to === sel && this.byId.has(e.from)) related.set(e.from, { label: e.label, same: false });
      }
      // Arranged by graph: the same node in the other graphs.
      const group = this.byId.get(sel)!.group;
      for (const it of this.items) {
        if (it.key !== sel && it.group === group && !related.has(it.key)) related.set(it.key, { label: "", same: true });
      }
    }
    this.canvas.classList.toggle("has-selection", !!sel);
    for (const el of Array.from(this.canvas.querySelectorAll<HTMLElement>("[data-node]"))) {
      const id = el.dataset.node!;
      el.classList.toggle("is-selected", id === sel);
      el.classList.toggle("is-related", related.has(id));
    }
    const svg = this.canvas.querySelector<SVGSVGElement>(".cn-tl-links");
    if (!svg) return;
    svg.replaceChildren();
    if (!sel) return;
    const a = this.byId.get(sel)!;
    // Labels already placed: the same words close by are drawn once, and
    // different words are moved up out of each other's way.
    const placed: { x: number; y: number; text: string }[] = [];
    const lines = document.createElementNS(SVG_NS, "g");
    const dots = document.createElementNS(SVG_NS, "g");
    dots.classList.add("cn-tl-ends");
    const pills = document.createElementNS(SVG_NS, "g");
    svg.append(lines, dots, pills);
    const dotAt = new Set<string>();
    const dot = (pt: { x: number; y: number }) => {
      const key = `${Math.round(pt.x)},${Math.round(pt.y)}`;
      if (dotAt.has(key)) return;
      dotAt.add(key);
      const c = document.createElementNS(SVG_NS, "circle");
      c.setAttribute("cx", String(pt.x));
      c.setAttribute("cy", String(pt.y));
      c.setAttribute("r", "3.5");
      dots.append(c);
    };
    for (const [id, { label, same }] of related) {
      const b = this.byId.get(id)!;
      // Each end leaves from a dot on the side facing the other: the top
      // or bottom edge, or, on the same row, both tops with an arc between.
      const sameRow = Math.abs(a.y - b.y) < 1;
      const aUp = sameRow || b.y < a.y;
      const bUp = sameRow || a.y < b.y;
      const p = this.anchor(a, b, aUp), q = this.anchor(b, a, bUp);
      const path = document.createElementNS(SVG_NS, "path");
      let mid: { x: number; y: number };
      if (sameRow) {
        const lift = Math.min(46, 12 + Math.abs(q.x - p.x) / 4);
        const top = Math.min(p.y, q.y) - lift;
        path.setAttribute("d", `M${p.x},${p.y} C${p.x},${top} ${q.x},${top} ${q.x},${q.y}`);
        mid = { x: (p.x + q.x) / 2, y: p.y - lift * 0.75 };
      } else {
        const my = (p.y + q.y) / 2;
        path.setAttribute("d", `M${p.x},${p.y} C${p.x},${my} ${q.x},${my} ${q.x},${q.y}`);
        mid = { x: (p.x + q.x) / 2, y: my };
      }
      if (same) path.classList.add("is-same");
      lines.append(path);
      dot(p);
      dot(q);
      if (label) {
        const x = mid.x;
        let y = mid.y;
        const near = (o: { x: number; y: number }) => Math.abs(o.x - x) < 90 && Math.abs(o.y - y) < 16;
        if (placed.some((o) => o.text === label && Math.abs(o.x - x) < 120 && Math.abs(o.y - y) < 32)) continue;
        for (let i = 0; i < 4 && placed.some(near); i++) y -= 16;
        placed.push({ x, y, text: label });
        // A small pill, readable over the strips it may cross.
        const w = Math.ceil(label.length * 5.7) + 12;
        const r = document.createElementNS(SVG_NS, "rect");
        r.setAttribute("x", String(x - w / 2));
        r.setAttribute("y", String(y - 8));
        r.setAttribute("width", String(w));
        r.setAttribute("height", "16");
        r.setAttribute("rx", "8");
        const t = document.createElementNS(SVG_NS, "text");
        t.setAttribute("x", String(x));
        t.setAttribute("y", String(y + 3.5));
        t.setAttribute("text-anchor", "middle");
        t.textContent = label;
        pills.append(r, t);
      }
    }
  }

  /** Where a connection meets `it`: on its top edge (`up`) or bottom edge,
   *  at the point's mark, or at the place along a strip nearest the year
   *  of the other end. */
  private anchor(it: Item, other: Item, up: boolean): { x: number; y: number } {
    if (!it.bar) return { x: it.x0, y: it.y + ROW_H / 2 + (up ? -8 : 8) };
    const y = up ? it.y : it.y + ROW_H;
    const inset = Math.min(ROW_H / 2, (it.x1 - it.x0) / 2);
    const target = this.x(Math.min(Math.max(other.from, it.from), it.to));
    return { x: Math.min(Math.max(target, it.x0 + inset), it.x1 - inset), y };
  }

  private hover(e: PointerEvent): void {
    const id = this.itemAt(e.target);
    const it = id ? this.byId.get(id) : undefined;
    if (!it) { this.tip.hidden = true; return; }
    const lines: [string, string][] = [];
    const kind = it.kind !== "other" ? KIND_LABELS[it.kind] : "";
    lines.push(["cn-tl-tip-meta", [kind, it.date].filter(Boolean).join(" · ")]);
    lines.push(["cn-tl-tip-title", it.label]);
    if (it.node.summary) lines.push(["cn-tl-tip-summary", it.node.summary]);
    const byGraph = this.byGraph();
    const people = this.items.filter((p) => p.kind === "person" && p.bar && (!byGraph || p.home.layer === it.home.layer));
    if (it.kind === "work") {
      for (const p of creatorsOf(it, people, this.links)) {
        if (p.span.approx || p.span.fromLabel && p.span.end === undefined && !p.span.open) continue;
        const age = it.from - p.from;
        if (age > 0 && age < 110) lines.push(["cn-tl-tip-age", `${p.label} was ${age}`]);
      }
    } else if (it.kind === "person" && !it.span.approx) {
      const works = this.items
        .filter((w) => w.kind === "work" && (!byGraph || w.home.layer === it.home.layer) && creatorsOf(w, [it], this.links).length)
        .sort((a, b) => a.from - b.from).slice(0, 6);
      for (const w of works) {
        const age = w.from - it.from;
        if (age > 0 && age < 110) lines.push(["cn-tl-tip-age", `${w.label}: ${formatYear(w.from)}, at ${age}`]);
      }
    }
    if (this.active.length > 1) {
      const names = it.layers.map((l) => this.active.find((a) => a.id === l)).filter((l): l is Layer => !!l)
        .map((l) => `${l.letter} · ${l.title || "Untitled"}${l.isBase ? " (this graph)" : ""}`);
      lines.push(["cn-tl-tip-layers", `In ${names.join("; ")}`]);
      if (!it.baseId) lines.push(["cn-tl-tip-hint", "Double-click to open it in its graph"]);
    }
    this.tip.replaceChildren(...lines.filter(([, t]) => t).map(([cls, text]) => {
      const d = document.createElement("div");
      d.className = cls;
      d.textContent = text;
      return d;
    }));
    this.tip.hidden = false;
    const w = this.tip.offsetWidth, h = this.tip.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 16;
    if (x + w > window.innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > window.innerHeight - 8) y = e.clientY - h - 12;
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ---------- zoom ----------

  zoomBy(f: number, px = this.scroller.clientWidth / 2): void {
    this.zoomTo(this.ppy * f, px);
  }

  private zoomTo(ppy: number, px: number): void {
    if (!this.items.length) return;
    // Out to a little past the whole timeline; in to a few days a pixel.
    const next = Math.max(Math.max(MIN_PPY, this.fitPPY() * 0.6), Math.min(MAX_PPY, ppy));
    if (Math.abs(next - this.ppy) < 1e-9) return;
    const year = this.yearAt(px);
    this.ppy = next;
    this.draw();
    this.scroller.scrollLeft = this.x(year) - px;
  }

  fit(): void {
    if (!this.items.length) return;
    this.ppy = this.fitPPY();
    this.draw();
    this.scroller.scrollLeft = 0;
  }

  /** Scroll so a node's item is in view. */
  private reveal(id: string): void {
    const it = this.byId.get(id);
    if (!it) return;
    const sc = this.scroller;
    const left = it.x0 - 80, right = (it.bar ? it.x1 : it.x0 + it.labelW) + 80;
    if (left < sc.scrollLeft || right > sc.scrollLeft + sc.clientWidth) sc.scrollLeft = Math.max(0, left);
    if (it.y < sc.scrollTop + AXIS_H || it.y + ROW_H > sc.scrollTop + sc.clientHeight) sc.scrollTop = Math.max(0, it.y - sc.clientHeight / 2);
  }
}
