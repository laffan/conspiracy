// Toasts: short messages bottom-centre, with an optional action button.

import { h } from "./dom";

let host: HTMLDivElement | null = null;

export function toast(message: string, action?: { label: string; run: () => void }, ms = 5200): void {
  if (!host) {
    host = h("div", { class: "cn-toasts cn-ui", role: "status", "aria-live": "polite" });
    document.body.append(host);
  }
  const el = h("div", { class: "cn-toast" }, h("span", null, message));
  let timer = 0;
  const close = () => {
    clearTimeout(timer);
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 180);
  };
  if (action) {
    el.append(h("button", { class: "cn-btn cn-btn-small", type: "button", onclick: () => { close(); action.run(); } }, action.label));
  }
  el.append(h("button", { class: "cn-toast-close", type: "button", "aria-label": "Dismiss", title: "Dismiss", onclick: close }, "×"));
  host.append(el);
  while (host.children.length > 3) host.firstElementChild!.remove();
  timer = window.setTimeout(close, action ? ms * 1.6 : ms);
}

export function clearToasts(): void {
  host?.replaceChildren();
}
