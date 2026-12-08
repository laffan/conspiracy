/// <reference types="vite/client" />

/** "app" for the Tauri build, "web" for the GitHub Pages build. */
declare const __TARGET__: "app" | "web";

declare module "*.png?url" {
  const url: string;
  export default url;
}

interface Window {
  __TAURI_INTERNALS__?: unknown;
  /** Called by tauri-plugin-pencil's HistoryKeys.swift on iPad for ⌘Z / ⇧⌘Z. */
  __hushHistoryKey?: (direction: "undo" | "redo") => void;
}
