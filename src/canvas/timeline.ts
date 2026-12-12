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
//   click          show its connections on the timeline (and select it)
//   double-click   close the view and go to the node on the canvas
//   drag / scroll  move along; pinch, ⌘ / ⌥ + wheel, + / − zoom; 0 fits
//   esc / ×        close

import type { Board } from "./board";
import type { LineageNode, NodeKind } from "./types";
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
const AXIS_H = 30;
const PAD_X = 48;
/** Years drawn, fading, for a life whose end is not known. */
const UNKNOWN_LIFE = 40;
/** A life starting this recently with no end is taken to run to now. */
const LIVING = 100;
const MIN_PPY = 0.004;
const MAX_PPY = 120;
const SVG_NS = "http://www.w3.org/2000/svg";

interface Item {
  node: LineageNode;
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
  labelW: number;
  // Placed by layout():
  section: number;
  row: number;
  x0: number;
  x1: number;
  y: number;
  inside: boolean;
}

/** People a work is by: connected to it, or named among its creators. */
function creatorsOf(work: Item, people: Item[], board: Board): Item[] {
  const st = board.state;
  const linked = new Set<string>();
  for (const e of st.edges) {
    if (e.from === work.node.id) linked.add(e.to);
    if (e.to === work.node.id) linked.add(e.from);
  }
  const names = (work.node.creators ?? "").toLowerCase();
  return people.filter((p) => {
    if (linked.has(p.node.id)) return true;
    const family = p.node.title.trim().split(/\s+/).pop()?.toLowerCase() ?? "";
    return family.length > 2 && names.includes(family);
  });
}

export class TimelineView {
  private el: HTMLDivElement | null = null;
  private scroller!: HTMLDivElement;
  private canvas!: HTMLDivElement;
  private count!: HTMLSpanElement;
  private findBtn!: HTMLButtonElement;
  private undated!: HTMLDivElement;
  private tip!: HTMLDivElement;
  private items: Item[] = [];
  private byId = new Map<string, Item>();
  private minYear = 0;
  private maxYear = 0;
  private ppy = 1;
  private fitted = false;
  private selected: string | null = null;
  private finding = false;
  private queued = false;
  private offState: (() => void) | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pan: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  private pinch: { dist: number; ppy: number } | null = null;
  private measureCtx: CanvasRenderingContext2D | null = null;
  private onKey = (e: KeyboardEvent) => {
    if (!this.el || (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) return;
    const mod = e.metaKey || e.ctrlKey;
    let used = true;
    if (e.key === "Escape") {
      if (this.selected) this.select(null);
      else this.close();
    } else if (!mod && (e.key === "=" || e.key === "+")) this.zoomBy(1.4);
    else if (!mod && (e.key === "-" || e.key === "_")) this.zoomBy(1 / 1.4);
    else if (!mod && e.key === "0") this.fit();
    else if (!mod && e.key === "Y") this.close();
    else used = false;
    if (used) {
      e.preventDefault();
      e.stopPropagation();
    }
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
    const sel = [...this.board.state.selectedIds];
    this.selected = sel.length === 1 && this.board.state.getNode(sel[0]) ? sel[0] : null;
    this.offState = this.board.state.onChange((keys) => {
      // Another project: start again from the whole of it.
      if (keys.includes("loaded")) { this.fitted = false; this.selected = null; }
      if (keys.some((k) => k === "shapes" || k === "edges" || k === "loaded")) this.schedule();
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
    this.findBtn = document.createElement("button");
    this.findBtn.type = "button";
    this.findBtn.className = "cn-btn cn-tl-find";
    this.findBtn.addEventListener("click", () => { void this.findDates(); });
    const btn = (svg: string, label: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cn-icon-btn";
      b.title = label;
      b.setAttribute("aria-label", label);
      b.innerHTML = svg;
      b.addEventListener("click", run);
      return b;
    };
    head.append(
      icon, title, this.count, spacer, this.findBtn,
      btn(I.zoomOut, "Zoom out (−)", () => this.zoomBy(1 / 1.4)),
      btn(I.zoomIn, "Zoom in (+)", () => this.zoomBy(1.4)),
      btn(I.fit, "Fit the whole timeline (0)", () => this.fit()),
      btn(I.close, "Close timeline (esc)", () => this.close()),
    );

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
      // Pinch on a trackpad arrives as a wheel with ctrlKey; ⌘ / ⌥ + wheel
      // zooms too. Otherwise the panel scrolls as usual.
      if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
      e.preventDefault();
      const r = sc.getBoundingClientRect();
      this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX - r.left);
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
    const now = performance.now();
    if (id && this.lastTap?.id === id && now - this.lastTap.t < 400) {
      this.lastTap = null;
      this.close();
      this.board.focusShape(id);
      return;
    }
    this.lastTap = id ? { id, t: now } : null;
    this.select(id === this.selected ? null : id);
    if (id) this.board.state.setSelection([id]);
  }

  private lastTap: { id: string; t: number } | null = null;

  // ---------- data ----------

  private collect(): LineageNode[] {
    const st = this.board.state;
    this.items = [];
    this.byId.clear();
    const undated: LineageNode[] = [];
    for (const n of st.nodes()) {
      const span = nodeSpan(n);
      if (!span) { undated.push(n); continue; }
      const kind = n.kind ?? "other";
      let from = span.start, to = span.end ?? span.start, fade = false, bar = to > from;
      if (!bar && span.open) { to = Math.max(from + 1, THIS_YEAR); fade = true; bar = true; }
      if (!bar && kind === "person") {
        to = from > THIS_YEAR - LIVING ? THIS_YEAR : from + UNKNOWN_LIFE;
        fade = true;
        bar = to > from;
      }
      const item: Item = {
        node: n, span, kind, bar, from, to, fade,
        label: n.title.trim() || "Untitled",
        date: formatSpan(span),
        labelW: 0, section: 0, row: 0, x0: 0, x1: 0, y: 0, inside: false,
      };
      item.labelW = this.textWidth(item.label, 600) + (bar ? 0 : 8 + this.textWidth(item.date, 400, 11));
      this.items.push(item);
      this.byId.set(n.id, item);
    }
    if (this.items.length) {
      let lo = Infinity, hi = -Infinity;
      for (const it of this.items) { lo = Math.min(lo, it.from); hi = Math.max(hi, it.to); }
      if (hi - lo < 10) { const c = (lo + hi) / 2; lo = c - 5; hi = c + 5; }
      const pad = Math.max(1, (hi - lo) * 0.03);
      this.minYear = Math.floor(lo - pad);
      this.maxYear = Math.ceil(hi + pad);
    }
    return undated;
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

  /** Put every item in its kind's band, in the first row it fits. */
  private layout(): { height: number; width: number; bands: { label: string; top: number; height: number }[] } {
    const bands: { label: string; top: number; height: number }[] = [];
    let top = AXIS_H + 10;
    let right = this.x(this.maxYear) + PAD_X;
    SECTIONS.forEach((sec, si) => {
      const list = this.items.filter((it) => sec.kinds.includes(it.kind)).sort((a, b) => a.from - b.from || b.to - a.to);
      if (list.length === 0) return;
      const rows: number[] = [];
      for (const it of list) {
        it.section = si;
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
    });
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
    const undated = this.collect();
    if (!this.fitted) this.ppy = this.fitPPY();
    this.renderUndated(undated);
    this.renderHead(undated.length);
    if (this.items.length === 0) {
      this.canvas.replaceChildren(Object.assign(document.createElement("div"), {
        className: "cn-tl-empty",
        textContent: this.board.state.nodes().length
          ? "No node has a date yet. Add years to nodes, or use Find dates."
          : "There are no nodes on this board yet.",
      }));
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
    const frag = document.createDocumentFragment();

    // Grid and axis.
    const step = this.tickStep();
    const grid = document.createElementNS(SVG_NS, "svg");
    grid.classList.add("cn-tl-grid");
    grid.setAttribute("width", String(Math.ceil(width)));
    grid.setAttribute("height", String(Math.ceil(height)));
    const axis = document.createElement("div");
    axis.className = "cn-tl-axis";
    axis.style.width = `${Math.ceil(width)}px`;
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
      band.style.width = `${Math.ceil(width)}px`;
      const label = document.createElement("div");
      label.className = "cn-tl-band-label";
      label.textContent = b.label;
      band.append(label);
      frag.append(band);
    }

    const people = this.items.filter((it) => it.kind === "person" && it.bar);
    const worksBy = new Map<string, Item[]>();
    for (const w of this.items.filter((it) => it.kind === "work")) {
      for (const p of creatorsOf(w, people, this.board)) {
        (worksBy.get(p.node.id) ?? worksBy.set(p.node.id, []).get(p.node.id)!).push(w);
      }
    }
    const faded = this.board.state.fadedKinds;
    for (const it of this.items) {
      const el = document.createElement("div");
      el.dataset.node = it.node.id;
      el.style.setProperty("--kind", KIND_COLORS[it.kind]);
      el.classList.toggle("is-faded", faded.has(it.kind));
      el.classList.toggle("is-approx", !!it.span.approx);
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
        for (const w of worksBy.get(it.node.id) ?? []) {
          if (w.from < it.from || w.from > it.to) continue;
          const tick = document.createElement("span");
          tick.className = "cn-tl-work-tick";
          tick.style.left = `${this.x(w.from) - it.x0}px`;
          fill.append(tick);
        }
        const label = document.createElement("span");
        label.className = "cn-tl-label";
        label.textContent = it.label;
        el.append(fill, label);
      } else {
        el.className += ` cn-tl-item cn-tl-point ${it.kind === "work" ? "is-work" : ""}`;
        el.style.left = `${it.x0}px`;
        el.style.top = `${it.y}px`;
        const mark = document.createElement("span");
        mark.className = "cn-tl-mark";
        const label = document.createElement("span");
        label.className = "cn-tl-label";
        label.textContent = it.label;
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
    this.count.textContent = `${n} dated${undated ? ` · ${undated} without a date` : ""}`;
    const want = this.toDate();
    this.findBtn.hidden = want.length === 0 && !this.finding;
    this.findBtn.disabled = this.finding;
    this.findBtn.innerHTML = `${I.sparkle}<span>${this.finding ? "Finding dates…" : `Find dates (${want.length})`}</span>`;
    this.findBtn.title = this.finding
      ? "Asking the AI for years"
      : `Ask the AI for the years of ${want.length} node${want.length === 1 ? "" : "s"} with no date, or only a rough one`;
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
    const related = new Map<string, string>();
    if (sel) {
      for (const e of this.board.state.edges) {
        if (e.from === sel && this.byId.has(e.to)) related.set(e.to, e.label);
        if (e.to === sel && this.byId.has(e.from)) related.set(e.from, e.label);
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
    for (const [id, label] of related) {
      const b = this.byId.get(id)!;
      const p = this.anchor(a, b), q = this.anchor(b, a);
      const path = document.createElementNS(SVG_NS, "path");
      const my = (p.y + q.y) / 2;
      path.setAttribute("d", `M${p.x},${p.y} C${p.x},${my} ${q.x},${my} ${q.x},${q.y}`);
      svg.append(path);
      if (label) {
        const t = document.createElementNS(SVG_NS, "text");
        t.setAttribute("x", String((p.x + q.x) / 2 + 4));
        t.setAttribute("y", String(my - 3));
        t.textContent = label;
        svg.append(t);
      }
    }
  }

  /** Where a connection meets `it`: the point, or the place along a strip
   *  nearest the year of the other end. */
  private anchor(it: Item, other: Item): { x: number; y: number } {
    const y = it.y + ROW_H / 2;
    if (!it.bar) return { x: it.x0, y };
    const target = this.x(Math.min(Math.max(other.from, it.from), it.to));
    return { x: Math.min(Math.max(target, it.x0 + 4), it.x1 - 4), y };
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
    const people = this.items.filter((p) => p.kind === "person" && p.bar);
    if (it.kind === "work") {
      for (const p of creatorsOf(it, people, this.board)) {
        if (p.span.approx || p.span.fromLabel && p.span.end === undefined && !p.span.open) continue;
        const age = it.from - p.from;
        if (age > 0 && age < 110) lines.push(["cn-tl-tip-age", `${p.label} was ${age}`]);
      }
    } else if (it.kind === "person" && !it.span.approx) {
      const works = this.items.filter((w) => w.kind === "work" && creatorsOf(w, [it], this.board).length)
        .sort((a, b) => a.from - b.from).slice(0, 6);
      for (const w of works) {
        const age = w.from - it.from;
        if (age > 0 && age < 110) lines.push(["cn-tl-tip-age", `${w.label}: ${formatYear(w.from)}, at ${age}`]);
      }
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
