// Small floating panels anchored at a screen point: a one-field prompt
// (instructions for ⌘-click expansion) and a pick-one menu (node kind).
// Only one is open at a time; clicking outside or Escape closes it.

let closeCurrent: (() => void) | null = null;

function place(el: HTMLElement, at: { x: number; y: number }): void {
  document.body.append(el);
  const w = el.offsetWidth, h = el.offsetHeight;
  const x = Math.max(8, Math.min(window.innerWidth - w - 8, at.x - 12));
  let y = at.y + 14;
  if (y + h > window.innerHeight - 8) y = Math.max(8, at.y - h - 14);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

function open<T>(el: HTMLElement, at: { x: number; y: number }, wire: (done: (v: T | null) => void) => void): Promise<T | null> {
  closeCurrent?.();
  return new Promise<T | null>((resolve) => {
    let finished = false;
    const done = (v: T | null) => {
      if (finished) return;
      finished = true;
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", esc, true);
      el.remove();
      if (closeCurrent === cancel) closeCurrent = null;
      resolve(v);
    };
    const cancel = () => done(null);
    const outside = (e: PointerEvent) => { if (!el.contains(e.target as Node)) done(null); };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      done(null);
    };
    closeCurrent = cancel;
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", esc, true);
    place(el, at);
    wire(done);
  });
}

export function askText(at: { x: number; y: number }, opts: {
  title: string; placeholder?: string; submit?: string; initial?: string;
  /** Resolve with "" (not null) when submitted empty. */
  allowEmpty?: boolean;
  hint?: string;
  rows?: number;
}): Promise<string | null> {
  const el = document.createElement("div");
  el.className = "cn-popover cn-ask";
  const title = document.createElement("div");
  title.className = "cn-popover-title";
  title.textContent = opts.title;
  const input = document.createElement("textarea");
  input.rows = opts.rows ?? 3;
  input.placeholder = opts.placeholder ?? "";
  input.value = opts.initial ?? "";
  const row = document.createElement("div");
  row.className = "cn-popover-row";
  const hint = document.createElement("span");
  hint.className = "cn-popover-hint";
  hint.textContent = opts.hint ?? "↩ to run · esc to cancel";
  const go = document.createElement("button");
  go.className = "cn-btn cn-btn-primary";
  go.textContent = opts.submit ?? "Generate";
  row.append(hint, go);
  el.append(title, input, row);
  return open<string>(el, at, (done) => {
    const submit = () => {
      const v = input.value.trim();
      done(v || (opts.allowEmpty ? "" : null));
    };
    go.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    input.focus();
  });
}

export function chooseFrom(at: { x: number; y: number }, title: string, items: { value: string; label: string; current?: boolean }[]): Promise<string | null> {
  const el = document.createElement("div");
  el.className = "cn-popover cn-menu";
  const head = document.createElement("div");
  head.className = "cn-popover-title";
  head.textContent = title;
  el.append(head);
  const buttons = items.map((it) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cn-menu-item";
    b.classList.toggle("is-current", !!it.current);
    b.textContent = it.label;
    b.dataset.value = it.value;
    el.append(b);
    return b;
  });
  return open<string>(el, at, (done) => {
    for (const b of buttons) b.addEventListener("click", () => done(b.dataset.value!));
    (buttons.find((b) => b.classList.contains("is-current")) ?? buttons[0])?.focus();
  });
}

export function closePopover(): void {
  closeCurrent?.();
}
