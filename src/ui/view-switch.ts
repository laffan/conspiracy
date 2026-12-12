// Graph | Timeline: the two ways of seeing a project, side by side as
// equals. The same control sits at the left of the prompt bar (where it
// says what the next build is centred on) and, when the prompt bar has
// stepped aside, on its own in the same place at the top.

import type { ProjectView } from "../project/model";
import { h } from "./dom";
import { I } from "./icons";

const VIEWS: { view: ProjectView; icon: string; label: string }[] = [
  { view: "graph", icon: I.graph, label: "Graph" },
  { view: "timeline", icon: I.timeline, label: "Timeline" },
];

export class ViewSwitch {
  readonly el: HTMLDivElement;
  private buttons = new Map<ProjectView, HTMLButtonElement>();
  private current: ProjectView = "graph";

  constructor(
    label: string,
    titles: Record<ProjectView, string>,
    private pick: (view: ProjectView) => void,
    cls = "",
  ) {
    this.el = h("div", { class: `cn-viewswitch ${cls}`.trim(), role: "radiogroup", "aria-label": label });
    for (const v of VIEWS) {
      const b = h("button", {
        class: "cn-viewswitch-btn", type: "button", role: "radio", title: titles[v.view],
        dataset: { view: v.view },
      });
      b.innerHTML = `${v.icon}<span>${v.label}</span>`;
      b.addEventListener("click", () => this.choose(v.view));
      this.buttons.set(v.view, b);
      this.el.append(b);
    }
    // Arrow keys move between the two, as in any radio group.
    this.el.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      e.stopPropagation();
      const next: ProjectView = this.current === "graph" ? "timeline" : "graph";
      this.choose(next);
      this.buttons.get(next)?.focus();
    });
    this.set("graph");
  }

  private choose(view: ProjectView): void {
    if (view !== this.current) this.pick(view);
  }

  set(view: ProjectView): void {
    this.current = view;
    for (const [v, b] of this.buttons) {
      const on = v === view;
      b.setAttribute("aria-checked", String(on));
      b.classList.toggle("is-active", on);
      b.tabIndex = on ? 0 : -1;
    }
  }
}
