// "Create subgraph": the node, and how the new graph should use it.
//
// The same node can lead to very different graphs: a person listed as an
// influence can be followed back to their own influences, or forward to
// those they influenced. The modal shows the node beside a prompt for that
// direction, with suggestions from its kind and its own links.

import type { LineageNode } from "../canvas/types";
import { h } from "./dom";
import { I } from "./icons";

const BY_KIND: Record<string, string[]> = {
  person: ["Intellectual influences", "Who they influenced", "Key works", "Students and collaborators"],
  work: ["Sources it draws on", "Its reception", "Critiques of it", "Works it led to"],
  concept: ["Origins of the concept", "Later uses", "Critiques and debates"],
  theory: ["Origins of the theory", "Later uses", "Critiques and debates"],
  movement: ["Origins", "Key figures", "Legacy"],
  institution: ["Founding and context", "Key figures", "Legacy"],
  event: ["Causes and context", "Key figures", "Consequences"],
  other: ["Influences", "What it influenced"],
};

/** Ask how the new graph should use `node`. Resolves with the direction,
 *  or null when cancelled. */
export function askSubgraph(node: LineageNode, card: HTMLElement, parentTitle: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h("textarea", {
      class: "cn-sub-input", rows: "3",
      placeholder: "e.g. “intellectual influences”, “who drew on this”, “its reception in France”",
      "aria-label": "How the new graph should use this node",
    });
    const seen = new Set<string>();
    const suggestions = [...(BY_KIND[node.kind ?? "other"] ?? BY_KIND.other), ...node.links.map((l) => l.label.trim())]
      .filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
      .slice(0, 8);
    const chips = h("div", { class: "cn-sub-chips" }, ...suggestions.map((t) => {
      const b = h("button", { class: "cn-sub-chip", type: "button" }, t);
      b.addEventListener("click", () => {
        input.value = t;
        input.focus();
        sync();
      });
      return b;
    }));
    const create = h("button", { class: "cn-btn cn-btn-primary", type: "button", disabled: true }, "Create subgraph");
    const cancel = h("button", { class: "cn-btn", type: "button" }, "Cancel");
    const close = h("button", { class: "cn-icon-btn cn-modal-close", type: "button", title: "Close (esc)", "aria-label": "Close", html: I.close });
    const nodeBox = h("div", { class: "cn-sub-node" }, card);
    const modal = h("div", { class: "cn-sub-modal", role: "dialog", "aria-modal": "true", "aria-label": "Create subgraph" },
      close,
      h("div", { class: "cn-sub-head" }, h("span", { class: "cn-sub-icon", html: I.subgraph }), h("span", null, "New subgraph")),
      h("div", { class: "cn-sub-body" },
        nodeBox,
        h("div", { class: "cn-sub-form" },
          h("label", { class: "cn-sub-label" }, `How should the new graph use “${node.title}”?`),
          input,
          chips,
          h("p", { class: "cn-sub-hint" },
            "The AI builds a new graph that starts from this node and follows this direction. It is listed under ",
            h("b", null, parentTitle || "Untitled"),
            " in Projects, and the node links to it."),
        ),
      ),
      h("div", { class: "cn-sub-foot" }, h("span", { class: "cn-popover-hint" }, "↩ to create · esc to cancel"), cancel, create),
    );
    const backdrop = h("div", { class: "cn-modal-backdrop cn-ui" }, modal);
    const sync = () => { create.disabled = !input.value.trim(); };
    const done = (v: string | null) => {
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    const submit = () => {
      const v = input.value.replace(/\s+/g, " ").trim();
      if (v) done(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        done(null);
      }
    };
    input.addEventListener("input", sync);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    create.addEventListener("click", submit);
    cancel.addEventListener("click", () => done(null));
    close.addEventListener("click", () => done(null));
    backdrop.addEventListener("pointerdown", (e) => { if (e.target === backdrop) done(null); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    input.focus();
  });
}
