// iPad Apple Pencil bridge, as in Hush's pencil-bridge.js: in the iOS app
// strokes start only from the Pencil (fingers pan, pinch and select), and
// the Pencil's hardware double-tap toggles the eraser. The double-tap
// comes from the native `pencil` plugin (UIPencilInteraction), the only
// iOS API that reports it.

import { IS_TAURI, isIOS } from "./env";
import type { Board } from "../canvas/board";

declare global {
  interface Window {
    /** Called by the native pencil plugin for each step of a trackpad pinch
     *  (TrackpadPinch.swift): iPadOS gives web content no other sign of it. */
    __trackpadPinch?: (phase: "begin" | "change" | "end", scale: number, x: number, y: number) => void;
  }
}

export function initPencilBridge(board: Board): void {
  if (__TARGET__ !== "app" || !IS_TAURI || !isIOS()) return;
  board.setPencilOnly(true);
  let lastScale = 1;
  window.__trackpadPinch = (phase, scale, x, y) => {
    if (phase === "begin") { lastScale = scale || 1; return; }
    if (phase === "end") { lastScale = 1; return; }
    const factor = scale / (lastScale || 1);
    lastScale = scale;
    if (!Number.isFinite(factor) || factor <= 0 || board.lineage.isOpen) return;
    const r = board.root.getBoundingClientRect();
    board.zoomAt({ x: x - r.left, y: y - r.top }, factor);
  };
  import("@tauri-apps/api/core")
    .then(async ({ addPluginListener, invoke }) => {
      try { await invoke("plugin:pencil|set_chrome_hidden", { hidden: true }); } catch { /* older shell */ }
      await addPluginListener("pencil", "double-tap", () => {
        const st = board.state;
        if (st.tool !== "pen") {
          st.setDrawingSubTool("erase");
          st.setTool("pen");
          return;
        }
        st.setDrawingSubTool(st.drawingSubTool === "erase" ? "draw" : "erase");
      });
    })
    .catch((err) => console.warn("[pencil] double-tap listener unavailable:", err));
}
