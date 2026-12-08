// Minimap: a small overview of the whole board, bottom-right, with the
// visible viewport outlined. Click or drag in it to move the view there.
// Like Hush's minimap it is opt-in (toggled from the top-right controls)
// and draws only when something changed.

import type { Board } from "./board";
import type { Bounds, Point } from "./types";
import { getShapeBounds, unionBounds } from "./utils";

const W = 200;
const H = 132;
const PAD = 10;

export class Minimap {
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private view = { scale: 1, ox: 0, oy: 0 };
  private queued = false;
  private visible = false;
  private off: (() => void)[] = [];

  constructor(parent: HTMLElement, private board: Board) {
    this.el = document.createElement("div");
    this.el.className = "cn-minimap cn-ui";
    this.canvas = document.createElement("canvas");
    this.el.append(this.canvas);
    parent.append(this.el);
    this.ctx = this.canvas.getContext("2d")!;
    this.off.push(board.onRender((keys) => {
      if (["shapes", "edges", "camera", "viewport", "sizes", "theme", "selectedIds"].some((k) => keys.has(k))) this.schedule();
    }));
    let dragging = false;
    const go = (e: PointerEvent) => this.jump(e);
    this.el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      this.el.setPointerCapture(e.pointerId);
      go(e);
    });
    this.el.addEventListener("pointermove", (e) => { if (dragging) go(e); });
    const end = () => { dragging = false; };
    this.el.addEventListener("pointerup", end);
    this.el.addEventListener("pointercancel", end);
    this.el.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
  }

  setVisible(on: boolean): void {
    this.visible = on;
    this.el.classList.toggle("is-hidden", !on);
    if (on) this.schedule();
  }

  private schedule(): void {
    if (!this.visible || this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  private jump(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const p: Point = {
      x: (e.clientX - r.left - this.view.ox) / this.view.scale,
      y: (e.clientY - r.top - this.view.oy) / this.view.scale,
    };
    const { w, h } = this.board.viewportSize;
    const z = this.board.state.camera.zoom;
    this.board.setCamera({ x: w / 2 - p.x * z, y: h / 2 - p.y * z, zoom: z });
  }

  private draw(): void {
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== W * dpr) {
      this.canvas.width = W * dpr;
      this.canvas.height = H * dpr;
      this.canvas.style.width = `${W}px`;
      this.canvas.style.height = `${H}px`;
    }
    const ctx = this.ctx;
    const st = this.board.state;
    const theme = this.board.theme;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const shapes = st.visibleShapes();
    const vp = this.board.viewportWorld();
    const content = unionBounds(shapes.map(getShapeBounds));
    const all: Bounds = content ? unionBounds([content, vp])! : vp;
    const bw = all.maxX - all.minX || 1, bh = all.maxY - all.minY || 1;
    const scale = Math.min((W - PAD * 2) / bw, (H - PAD * 2) / bh);
    const ox = (W - bw * scale) / 2 - all.minX * scale;
    const oy = (H - bh * scale) / 2 - all.minY * scale;
    this.view = { scale, ox, oy };
    const X = (x: number) => ox + x * scale;
    const Y = (y: number) => oy + y * scale;

    // Edges first, as faint centre-to-centre lines.
    ctx.strokeStyle = withAlpha(theme.foreground, 0.22);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const e of st.edges) {
      const a = st.get(e.from), b = st.get(e.to);
      if (!a || !b) continue;
      const ba = getShapeBounds(a), bb = getShapeBounds(b);
      ctx.moveTo(X((ba.minX + ba.maxX) / 2), Y((ba.minY + ba.maxY) / 2));
      ctx.lineTo(X((bb.minX + bb.maxX) / 2), Y((bb.minY + bb.maxY) / 2));
    }
    ctx.stroke();

    for (const s of shapes) {
      const b = getShapeBounds(s);
      const x = X(b.minX), y = Y(b.minY), w = Math.max(1.5, (b.maxX - b.minX) * scale), h = Math.max(1.5, (b.maxY - b.minY) * scale);
      const sel = st.selectedIds.has(s.id);
      switch (s.type) {
        case "area":
          ctx.strokeStyle = withAlpha(theme.foreground, 0.3);
          ctx.strokeRect(x + 0.5, y + 0.5, w, h);
          break;
        case "draw":
          ctx.strokeStyle = withAlpha(s.colorIsAuto ? theme.foreground : s.color, 0.6);
          ctx.beginPath();
          s.points.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
          ctx.stroke();
          break;
        default:
          ctx.fillStyle = sel ? theme.accent : withAlpha(theme.foreground, s.type === "node" ? (s.root ? 0.7 : 0.45) : 0.25);
          ctx.fillRect(x, y, w, h);
      }
    }

    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(X(vp.minX), Y(vp.minY), (vp.maxX - vp.minX) * scale, (vp.maxY - vp.minY) * scale);
  }

  destroy(): void {
    for (const f of this.off) f();
    this.el.remove();
  }
}

/** `#rrggbb` (or `#rgb`) → rgba() with alpha; other colours pass through. */
export function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  const n = parseInt(hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
