// Open a web address outside the app: the system browser in the Tauri app
// (a webview link would otherwise navigate the app itself, or do nothing),
// a new tab on the web.

import { IS_TAURI } from "./env";

export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (__TARGET__ === "app" && IS_TAURI) {
    try {
      // The opener plugin's command, called directly so the frontend does not
      // depend on the @tauri-apps/plugin-opener npm package.
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("plugin:opener|open_url", { url });
      return;
    } catch (e) {
      console.warn("[open] opener failed, falling back to window.open", e);
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
