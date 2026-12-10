// Hover tooltips for every titled control.
//
// Native `title` tooltips are slow, unstyled, and never show on iPad (a
// trackpad pointer or a hovering Pencil gets nothing). One delegated
// listener covers every element with a `title` — including ones created
// later — by moving the text to `data-tip` on first hover, so the native
// tooltip never doubles up, and showing it in a styled bubble instead.

const SHOW_DELAY = 450;
/** Moving between controls soon after a tip hid shows the next at once. */
const WARM_MS = 400;

let tipEl: HTMLDivElement | null = null;
let current: HTMLElement | null = null;
let timer: number | null = null;
let hiddenAt = 0;

function bubble(): HTMLDivElement {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "cn-tooltip";
    tipEl.setAttribute("role", "tooltip");
    document.body.append(tipEl);
  }
  return tipEl;
}

/** The text for `el`, adopting a native `title` the first time. */
function tipText(el: HTMLElement): string {
  const title = el.getAttribute("title");
  if (title != null) {
    el.removeAttribute("title");
    if (title) {
      el.dataset.tip = title;
      // The title was the accessible name of an icon-only control.
      if (!el.getAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title);
    }
  }
  return el.dataset.tip ?? "";
}

function place(el: HTMLElement): void {
  const tip = bubble();
  const r = el.getBoundingClientRect();
  tip.style.left = "0px";
  tip.style.top = "0px";
  tip.classList.add("is-visible");
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const gap = 6;
  let top = r.bottom + gap;
  if (top + h > window.innerHeight - 4) top = r.top - gap - h;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(Math.max(4, top))}px`;
}

function show(el: HTMLElement): void {
  const text = tipText(el);
  if (!text || !el.isConnected) return;
  bubble().textContent = text;
  place(el);
}

export function hideTooltip(): void {
  if (timer != null) { clearTimeout(timer); timer = null; }
  if (tipEl?.classList.contains("is-visible")) {
    tipEl.classList.remove("is-visible");
    hiddenAt = performance.now();
  }
  current = null;
}

function targetOf(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest<HTMLElement>("[title], [data-tip]");
  // Text being edited keeps its own behaviour.
  if (!el || el.isContentEditable) return null;
  return el;
}

export function installTooltips(): void {
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = targetOf(e.target);
    if (el === current) return;
    hideTooltip();
    if (!el) return;
    current = el;
    tipText(el); // drop the native title before the browser shows it
    const warm = performance.now() - hiddenAt < WARM_MS;
    timer = window.setTimeout(() => {
      timer = null;
      if (current === el) show(el);
    }, warm ? 0 : SHOW_DELAY);
  }, true);
  document.addEventListener("pointerout", (e) => {
    if (!current) return;
    const to = e.relatedTarget;
    if (to instanceof Node && current.contains(to)) return;
    hideTooltip();
  }, true);
  const hideCold = () => { hideTooltip(); hiddenAt = 0; };
  document.addEventListener("pointerdown", hideCold, true);
  document.addEventListener("keydown", hideCold, true);
  document.addEventListener("wheel", hideCold, { capture: true, passive: true });
  window.addEventListener("scroll", hideCold, true);
  window.addEventListener("blur", hideCold);
}
