// The in-app browser: DOI pages, PDFs and other links open in a modal
// rather than the system browser.
//
// This file draws the chrome: back / forward / reload, an address field
// with copy and share attached to it, "open in your browser" and close.
// The page itself is a native web view the Tauri shell lays over the
// modal's body (src-tauri/src/browser.rs): a child webview on the desktop,
// a WKWebView on iPad. What it is showing comes back as events, the
// desktop's `browser-state` or the iPad plugin's `state`.
//
// The web build cannot show other sites inside the page (most refuse to
// be framed), so there links open in a new tab.
//
// Native views sit above everything on the page, so nothing of the app's
// may be shown over the body while it is open: feedback stays in the bar.
//
// After the capture browser in laffan/zotero-helper.

import { h } from "./dom";
import { I } from "./icons";
import { IS_TAURI, isIOS } from "../platform/env";
import { copyText } from "../platform/clipboard";

interface BrowserState {
  url?: string;
  title?: string;
  loading?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
}

/** What was typed in the address field, as an address to go to: a web
 *  address (https:// added if missing), a DOI (to doi.org), or else a
 *  search. */
export function addressToUrl(typed: string): string | null {
  const t = typed.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  const doi = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i.exec(t);
  if (doi) return `https://doi.org/${doi[1]}`;
  if (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

let current: BrowserModal | null = null;

/** Open `url` in the in-app browser (or a new tab on the web). */
export function openLink(url: string, title?: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  if (__TARGET__ !== "app" || !IS_TAURI) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  if (current) current.go(url);
  else current = new BrowserModal(url, title);
}

class BrowserModal {
  private backdrop: HTMLDivElement;
  private body: HTMLDivElement;
  private input: HTMLInputElement;
  private titleEl: HTMLSpanElement;
  private status: HTMLSpanElement;
  private back: HTMLButtonElement;
  private fwd: HTMLButtonElement;
  private reloadBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;
  private shareBtn: HTMLButtonElement;
  private url: string;
  private typing = false;
  private opened = false;
  private closed = false;
  private cleanups: (() => void)[] = [];
  private statusTimer = 0;
  private readonly ios = isIOS();

  constructor(url: string, title?: string) {
    this.url = url;
    const btn = (icon: string, label: string, onclick: () => void, cls = "cn-icon-btn") =>
      h("button", { class: cls, type: "button", title: label, "aria-label": label, html: icon, onclick });

    this.back = btn(I.arrowLeft, "Back (⌘[)", () => this.history(-1));
    this.fwd = btn(I.arrowRight, "Forward (⌘])", () => this.history(1));
    this.reloadBtn = btn(I.reload, "Reload (⌘R)", () => this.reload());
    this.input = h("input", {
      class: "cn-browser-url", type: "text", inputmode: "url", autocapitalize: "off", autocorrect: "off",
      spellcheck: "false", "aria-label": "Address", placeholder: "Address, DOI or words to search for",
    });
    this.input.value = url;
    this.input.addEventListener("input", () => { this.typing = true; });
    this.input.addEventListener("focus", () => this.input.select());
    this.input.addEventListener("blur", () => {
      this.typing = false;
      this.input.value = this.url;
    });
    this.copyBtn = btn(I.copy, "Copy address", () => void this.copy(), "cn-browser-attach");
    this.shareBtn = btn(I.share, "Share", () => void this.share(), "cn-browser-attach");
    const form = h("form", { class: "cn-browser-address" }, this.input, this.copyBtn, this.shareBtn);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const next = addressToUrl(this.input.value);
      if (!next) return;
      this.typing = false;
      this.input.blur();
      this.go(next);
    });
    const external = btn(I.external, "Open in your browser", () => void this.openOutside());
    const close = btn(I.close, "Close (Esc)", () => this.close());

    this.titleEl = h("span", { class: "cn-browser-title" }, title ?? "");
    this.status = h("span", { class: "cn-browser-status", role: "status", "aria-live": "polite" });
    this.body = h("div", { class: "cn-browser-body" }, h("div", { class: "cn-browser-placeholder" }, "Opening…"));
    const panel = h("div", { class: "cn-browser", role: "dialog", "aria-label": "Browser", tabindex: "-1" },
      h("header", { class: "cn-browser-bar" },
        h("div", { class: "cn-browser-nav" }, this.back, this.fwd, this.reloadBtn),
        form,
        h("div", { class: "cn-browser-nav" }, external, close)),
      h("div", { class: "cn-browser-sub" }, this.titleEl, this.status),
      this.body);
    this.backdrop = h("div", { class: "cn-modal-backdrop cn-browser-backdrop cn-ui" }, panel);
    this.backdrop.addEventListener("pointerdown", (e) => { if (e.target === this.backdrop) this.close(); });
    // Keys stay in the modal: the canvas must not act on them.
    this.backdrop.addEventListener("keydown", (e) => this.onKey(e));
    document.body.append(this.backdrop);
    // Focus inside the modal so its keys (Esc, ⌘L, ⌘[ …) reach it.
    panel.focus({ preventScroll: true });

    // Desktop: history is not visible to the app, so both stay enabled.
    this.setState({ canGoBack: !this.ios, canGoForward: !this.ios, loading: true });
    requestAnimationFrame(() => void this.open());
  }

  // ---------- native view ----------

  /** The body's rectangle, and the page's height: the desktop shell uses
   *  it to place the view where the page is, below the title bar
   *  (src-tauri/src/browser.rs). */
  private rect(): { x: number; y: number; w: number; h: number; vh: number } {
    const r = this.body.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, vh: window.innerHeight };
  }

  private async open(): Promise<void> {
    const { invoke } = await import("@tauri-apps/api/core");
    await this.listen();
    if (this.closed) return;
    try {
      await invoke("browser_open", { url: this.url, ...this.rect() });
      this.opened = true;
      this.body.replaceChildren();
    } catch (e) {
      this.showError(String(e));
      return;
    }
    if (this.closed) { void invoke("browser_close").catch(() => {}); return; }
    const sync = () => {
      if (this.opened) void invoke("browser_set_bounds", this.rect()).catch(() => {});
    };
    const ro = new ResizeObserver(sync);
    ro.observe(this.body);
    window.addEventListener("resize", sync);
    this.cleanups.push(() => { ro.disconnect(); window.removeEventListener("resize", sync); });
  }

  private async listen(): Promise<void> {
    const onState = (s: BrowserState) => { if (!this.closed) this.setState(s); };
    try {
      if (this.ios) {
        const { addPluginListener } = await import("@tauri-apps/api/core");
        const l = await addPluginListener<BrowserState>("browser-view", "state", onState);
        this.cleanups.push(() => void l.unregister());
      } else {
        const { listen } = await import("@tauri-apps/api/event");
        const un = await listen<BrowserState>("browser-state", (e) => onState(e.payload));
        this.cleanups.push(un);
      }
    } catch (e) {
      console.warn("[browser] state updates unavailable", e);
    }
  }

  private showError(message: string): void {
    this.setState({ loading: false });
    this.body.replaceChildren(h("div", { class: "cn-browser-placeholder" },
      h("p", null, "The page could not be opened here."),
      h("p", { class: "cn-browser-error" }, message),
      h("button", { class: "cn-btn", type: "button", onclick: () => void this.openOutside() }, "Open in your browser")));
  }

  private setState(s: BrowserState): void {
    if (s.url) {
      this.url = s.url;
      if (!this.typing && document.activeElement !== this.input) this.input.value = s.url;
    }
    if (s.title != null && s.title !== "") this.titleEl.textContent = s.title;
    if (s.loading != null) {
      this.backdrop.classList.toggle("is-loading", s.loading);
    }
    if (s.canGoBack != null) this.back.disabled = !s.canGoBack;
    if (s.canGoForward != null) this.fwd.disabled = !s.canGoForward;
  }

  // ---------- actions ----------

  async go(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) return;
    this.url = url;
    this.input.value = url;
    this.titleEl.textContent = "";
    if (!this.opened) return;
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      await invoke("browser_navigate", { url });
    } catch (e) {
      this.flash(String(e));
    }
  }

  private async history(step: number): Promise<void> {
    if (!this.opened) return;
    const { invoke } = await import("@tauri-apps/api/core");
    void invoke("browser_history", { step }).catch(() => {});
  }

  private async reload(): Promise<void> {
    if (!this.opened) return;
    const { invoke } = await import("@tauri-apps/api/core");
    void invoke("browser_reload").catch(() => {});
  }

  private async copy(): Promise<void> {
    const ok = await copyText(this.url);
    this.flash(ok ? "Address copied" : "Could not copy");
    if (!ok) return;
    this.copyBtn.innerHTML = I.check;
    this.copyBtn.classList.add("is-done");
    window.setTimeout(() => {
      this.copyBtn.innerHTML = I.copy;
      this.copyBtn.classList.remove("is-done");
    }, 1300);
  }

  /** The iPad share sheet; elsewhere the Web Share API where the web
   *  view has it, else the address is copied. */
  private async share(): Promise<void> {
    const title = this.titleEl.textContent || undefined;
    if (this.ios) {
      const r = this.shareBtn.getBoundingClientRect();
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("browser_share", { url: this.url, x: r.left, y: r.top, w: r.width, h: r.height });
        return;
      } catch (e) {
        console.warn("[browser] share sheet failed", e);
      }
    } else if (typeof navigator.share === "function") {
      try {
        await navigator.share({ url: this.url, title });
        return;
      } catch (e) {
        if ((e as DOMException)?.name === "AbortError") return;
        console.warn("[browser] Web Share failed", e);
      }
    }
    const ok = await copyText(this.url);
    this.flash(ok ? "Sharing isn't available here; address copied" : "Could not share or copy");
  }

  private async openOutside(): Promise<void> {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("plugin:opener|open_url", { url: this.url });
    } catch {
      window.open(this.url, "_blank", "noopener,noreferrer");
    }
  }

  private flash(message: string): void {
    this.status.textContent = message;
    clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout(() => { this.status.textContent = ""; }, 2400);
  }

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    let handled = true;
    if (e.key === "Escape") {
      if (document.activeElement === this.input && this.typing) {
        this.typing = false;
        this.input.value = this.url;
        this.input.select();
      } else this.close();
    } else if (mod && k === "l") {
      this.input.focus();
    } else if (mod && k === "w") {
      this.close();
    } else if (mod && k === "r") {
      void this.reload();
    } else if (mod && e.key === "[") {
      void this.history(-1);
    } else if (mod && e.key === "]") {
      void this.history(1);
    } else {
      handled = false;
    }
    if (handled) e.preventDefault();
    e.stopPropagation();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (current === this) current = null;
    clearTimeout(this.statusTimer);
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("browser_close")).catch(() => {});
    this.backdrop.remove();
  }
}
