// The fetch the AI SDKs use. Inside Tauri requests go through the Rust
// side (@tauri-apps/plugin-http), which has no CORS and no webview
// origin to worry about; its scope is limited to the two API hosts in
// src-tauri/capabilities/default.json. In the browser it is plain fetch —
// both APIs allow direct browser calls when the client opts in.

import { IS_TAURI } from "./env";

export type FetchFn = typeof fetch;

let cached: Promise<FetchFn> | null = null;

export function getFetch(): Promise<FetchFn> {
  if (cached) return cached;
  cached = (async () => {
    if (__TARGET__ === "app" && IS_TAURI) {
      const mod = await import("@tauri-apps/plugin-http");
      return mod.fetch as unknown as FetchFn;
    }
    return window.fetch.bind(window);
  })();
  return cached;
}
