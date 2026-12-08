// Where are we running? The Tauri build (macOS / iPad) or the browser
// build for GitHub Pages. `__TARGET__` is fixed at build time, so the web
// bundle can drop Tauri-only code; the runtime check also covers the
// Vite dev server opened in an ordinary browser.

export const IS_TAURI: boolean =
  __TARGET__ === "app" && typeof window !== "undefined" && window.__TAURI_INTERNALS__ != null;

export const IS_WEB = !IS_TAURI;

/** iPadOS reports "MacIntel"; real Macs report no touch points. */
export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  if (/iPad|iPhone|iPod/.test(navigator.userAgent || "")) return true;
  const tp = typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0;
  return /Mac/i.test(navigator.platform || "") && tp > 1;
}

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPad|iPhone/i.test(navigator.platform || navigator.userAgent || "");

/** ⌘ on Apple platforms, Ctrl elsewhere. */
export function isPrimaryMod(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return IS_MAC ? e.metaKey : e.ctrlKey;
}
