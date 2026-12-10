// The fetch the AI SDKs and the reference lookups use. Inside Tauri
// requests go through the Rust side (@tauri-apps/plugin-http), which has no
// CORS and no webview origin to worry about; its scope is limited to the
// hosts in src-tauri/capabilities/default.json (the two AI APIs, Crossref,
// OpenAlex, Wikipedia and Wikidata). In the browser it is plain fetch: all
// of them allow direct browser calls (the AI APIs when the client opts in;
// Wikimedia with `origin=*`). Portrait images load as plain <img> tags.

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
