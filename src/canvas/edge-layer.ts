// Edges: an SVG of beziers with a dot where each one departs and where it
// arrives, and HTML labels at each curve's midpoint (HTML so a label is
// crisp at any zoom and editable in place). Edges that arrive on the same
// side of the same node fan apart along it, like Hush's edgeOffsets, so a
// node with many parents stays legible.

import type { BoardState } from "./state";
import type { Edge, Point } from "./types";
import { getShapeBounds } from "./utils";
import { bezier, dotD, boxToBox, dotToBox, offsetEnd, pathD, type EdgeGeometry } from "./edge-geometry";
import { linkAnchorY, restingMetrics, titleAnchorY } from "./node-layer";

const SVG_NS = "http://www.w3.org/2000/svg";
const HALF = 50000;

export class EdgeLayer {
  readonly svg: SVGSVGElement;
  readonly labels: HTMLDivElement;
  private g: SVGGElement;
  private preview: SVGPathElement;
  private els = new Map<string, { g: SVGGElement; line: SVGPathElement; hit: SVGPathElement; ends: SVGPathElement; label: HTMLDivElement }>();
  private geometry = new Map<string, EdgeGeometry>();
  editingLabel: string | null = null;

  constructor(parent: HTMLElement, private state: BoardState) {
    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("class", "cn-edges");
    this.svg.setAttribute("width", String(HALF * 2));
    this.svg.setAttribute("height", String(HALF * 2));
    this.svg.style.left = `${-HALF}px`;
    this.svg.style.top = `${-HALF}px`;
    this.g = document.createElementNS(SVG_NS, "g");
    this.g.setAttribute("transform", `translate(${HALF} ${HALF})`);
    this.preview = document.createElementNS(SVG_NS, "path");
    this.preview.setAttribute("class", "cn-edge-preview");
    this.g.append(this.preview);
    this.svg.append(this.g);
    this.labels = document.createElement("div");
    this.labels.className = "cn-edge-labels";
    parent.append(this.svg, this.labels);
  }

  geometryOf(id: string): EdgeGeometry | undefined {
    return this.geometry.get(id);
  }

  labelElement(id: string): HTMLDivElement | undefined {
    return this.els.get(id)?.label;
  }

  /** Where an edge would start: a link's dot, or the node's connector. */
  sourcePoint(nodeId: string, linkId?: string): Point | null {
    const s = this.state.get(nodeId);
    if (!s || s.type === "draw") return null;
    const b = getShapeBounds(s);
    const dy = linkId ? linkAnchorY(nodeId, linkId) : titleAnchorY(nodeId);
    if (dy === undefined) return linkId ? null : { x: b.maxX, y: (b.minY + b.maxY) / 2 };
    return { x: b.maxX, y: b.minY + dy };
  }

  private compute(e: Edge): EdgeGeometry | null {
    const from = this.state.get(e.from), to = this.state.get(e.to);
    if (!from || !to || from.type === "draw" || to.type === "draw") return null;
    // A node is entered level with its middle at rest, which the layout
    // puts level with the row the connection leaves from: an open chat
    // or toolbar below it doesn't bend the line.
    const tb = getShapeBounds(to);
    const rest = to.type === "node" ? restingMetrics(to.id) : undefined;
    if (rest) tb.maxY = Math.min(tb.maxY, tb.minY + rest.h);
    if (e.fromLink) {
      const p = this.sourcePoint(e.from, e.fromLink);
      if (p) return dotToBox(p, tb);
    }
    // A node's own connections leave from its connector beside the title
    // (keeping clear of the link dots) when the target lies to the right.
    if (from.type === "node") {
      const p = this.sourcePoint(e.from);
      if (p && tb.minX > p.x + 24) return dotToBox(p, tb);
    }
    return boxToBox(getShapeBounds(from), tb);
  }

  render(): void {
    const st = this.state;
    const raw = new Map<string, EdgeGeometry>();
    for (const e of st.edges) {
      const g = this.compute(e);
      if (g) raw.set(e.id, g);
    }
    // Fan out arrows arriving on the same side of the same node.
    const groups = new Map<string, Edge[]>();
    for (const e of st.edges) {
      const g = raw.get(e.id);
      if (!g) continue;
      const key = `${e.to}|${g.side}`;
      const arr = groups.get(key) ?? [];
      arr.push(e);
      groups.set(key, arr);
    }
    for (const [key, list] of groups) {
      if (list.length < 2) continue;
      const side = key.split("|")[1];
      const vertical = side === "left" || side === "right";
      const to = st.get(list[0].to)!;
      const tb = getShapeBounds(to);
      const len = vertical ? tb.maxY - tb.minY : tb.maxX - tb.minX;
      const step = Math.min(14, (len * 0.7) / (list.length - 1));
      list.sort((a, b) => {
        const ga = raw.get(a.id)!, gb = raw.get(b.id)!;
        return vertical ? ga.p0.y - gb.p0.y : ga.p0.x - gb.p0.x;
      });
      list.forEach((e, i) => {
        raw.set(e.id, offsetEnd(raw.get(e.id)!, (i - (list.length - 1) / 2) * step));
      });
    }
    this.geometry = raw;

    const seen = new Set<string>();
    for (const e of st.edges) {
      const g = raw.get(e.id);
      if (!g) continue;
      seen.add(e.id);
      let rec = this.els.get(e.id);
      if (!rec) {
        const grp = document.createElementNS(SVG_NS, "g");
        grp.setAttribute("class", "cn-edge");
        grp.dataset.edge = e.id;
        const hit = document.createElementNS(SVG_NS, "path");
        hit.setAttribute("class", "cn-edge-hit");
        hit.dataset.edge = e.id;
        const line = document.createElementNS(SVG_NS, "path");
        line.setAttribute("class", "cn-edge-line");
        const ends = document.createElementNS(SVG_NS, "path");
        ends.setAttribute("class", "cn-edge-ends");
        grp.append(hit, line, ends);
        this.g.insertBefore(grp, this.preview);
        const label = document.createElement("div");
        label.className = "cn-edge-label";
        label.dataset.edge = e.id;
        label.dataset.field = "label";
        label.dataset.placeholder = "label";
        this.labels.append(label);
        rec = { g: grp, line, hit, ends, label };
        this.els.set(e.id, rec);
      }
      const d = pathD(g);
      rec.line.setAttribute("d", d);
      rec.hit.setAttribute("d", d);
      rec.ends.setAttribute("d", `${dotD(g.p0)} ${dotD(g.p3)}`);
      const selected = st.selectedEdgeId === e.id;
      const touchesSelection = st.selectedIds.has(e.from) || st.selectedIds.has(e.to);
      rec.g.classList.toggle("is-selected", selected);
      rec.g.classList.toggle("is-related", !selected && touchesSelection);
      const faded = st.isFaded(st.get(e.from)) || st.isFaded(st.get(e.to));
      rec.g.classList.toggle("is-faded", faded);
      rec.label.classList.toggle("is-faded", faded);
      const mid = bezier(g, 0.5);
      rec.label.style.transform = `translate(${mid.x}px, ${mid.y}px) translate(-50%, -50%)`;
      if (this.editingLabel !== e.id && rec.label.textContent !== e.label) rec.label.textContent = e.label;
      rec.label.classList.toggle("is-empty", !e.label);
      rec.label.classList.toggle("is-selected", selected);
      rec.label.classList.toggle("is-related", !selected && touchesSelection);
    }
    for (const [id, rec] of this.els) {
      if (seen.has(id)) continue;
      rec.g.remove();
      rec.label.remove();
      this.els.delete(id);
      if (this.editingLabel === id) this.editingLabel = null;
    }
  }

  showPreview(from: Point, to: Point): void {
    const dx = Math.max(30, Math.abs(to.x - from.x) * 0.45);
    this.preview.setAttribute("d", `M${from.x},${from.y} C${from.x + dx},${from.y} ${to.x - dx},${to.y} ${to.x},${to.y}`);
    this.preview.style.display = "";
  }

  hidePreview(): void {
    this.preview.style.display = "none";
  }
}
