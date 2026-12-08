// ⌘Z / ⇧⌘Z as the iPad hands them over (ported from Hush's history-keys.js).
//
// iPadOS's menu bar claims ⌘Z for its Edit menu, so the page gets no
// keydown for it: the press becomes UIKit's `undo:`, which WebKit passes on
// only to an editable element with history of its own. The board keeps its
// own history and is not editable, so ⌘Z on the canvas would reach nothing.
//
// tauri-plugin-pencil's HistoryKeys.swift takes the two presses ahead of the
// menu and calls `window.__hushHistoryKey("undo" | "redo")`. This dispatches
// the keydown the press would have produced at the focused element, so the
// board's own shortcut handler runs exactly as on the Mac. A text field that
// nothing claims (a node field being edited, an input) gets its native undo.

function isTextField(el: Element | null): boolean {
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable);
}

function historyKeyEvent(redo: boolean): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", {
    key: redo ? "Z" : "z", code: "KeyZ", keyCode: 90, which: 90,
    metaKey: true, shiftKey: redo, bubbles: true, cancelable: true,
  } as KeyboardEventInit);
  if (ev.keyCode !== 90) {
    try {
      Object.defineProperty(ev, "keyCode", { get: () => 90 });
      Object.defineProperty(ev, "which", { get: () => 90 });
    } catch { /* read-only in this engine */ }
  }
  return ev;
}

export function installHistoryKeys(): void {
  window.__hushHistoryKey = (direction) => {
    const redo = direction === "redo";
    const active = document.activeElement;
    const target = active && active !== document.documentElement ? active : document.body;
    const ev = historyKeyEvent(redo);
    target.dispatchEvent(ev);
    if (!ev.defaultPrevented && isTextField(target)) {
      try { document.execCommand(redo ? "redo" : "undo"); } catch { /* no history */ }
    }
  };
}
