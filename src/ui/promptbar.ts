// The base prompt and the build button, top centre, with Graph | Timeline
// at its left: what the build is centred on, and the view it opens in.
// Both build the same kind of thing (connected nodes, dated where the
// years are known); a timeline-centred build spreads the nodes through
// time and dates every one. ⌘-click (or ⌘↩) on the button asks for extra
// instructions first, the same convention as ⌘-clicking a link.

import { h } from "./dom";
import { I } from "./icons";
import { askText } from "./popover";
import { ViewSwitch } from "./view-switch";
import { isPrimaryMod } from "../platform/env";
import type { ProjectView } from "../project/model";

export interface PromptBarHost {
  build(prompt: string, instruction?: string): void;
  cancel(): void;
  promptChanged(prompt: string): void;
  /** Graph | Timeline was switched in the bar. */
  pickView(view: ProjectView): void;
  /** The bar was shown or hidden. */
  visibilityChanged?(visible: boolean): void;
}

const PLACEHOLDER: Record<ProjectView, string> = {
  graph: "A person, work or idea — e.g. “mediated memory”",
  timeline: "A field, movement or idea — e.g. “the history of photography”",
};

export class PromptBar {
  readonly el: HTMLFormElement;
  private input: HTMLInputElement;
  private buildBtn: HTMLButtonElement;
  private stopBtn: HTMLButtonElement;
  private busy = false;
  private started = false;
  private summoned = false;
  private view: ProjectView = "graph";
  private visible: boolean | null = null;
  readonly views: ViewSwitch;

  constructor(parent: HTMLElement, private host: PromptBarHost) {
    this.views = new ViewSwitch("Build centred on", {
      graph: "Centred on the graph: the clearest threads of influence, dated where the years are known. Opens in the graph view.",
      timeline: "Centred on the timeline: nodes spread through the subject's history, every one dated, still connected as a graph. Opens in the timeline view.",
    }, (v) => host.pickView(v), "cn-prompt-views");
    this.input = h("input", {
      class: "cn-prompt-input", type: "text", spellcheck: "false", autocomplete: "off",
      placeholder: PLACEHOLDER.graph,
      "aria-label": "Base prompt",
    });
    this.buildBtn = h("button", { class: "cn-btn cn-btn-primary cn-build", type: "submit" });
    this.stopBtn = h("button", { class: "cn-btn cn-stop", type: "button", title: "Stop the running AI requests" });
    this.stopBtn.innerHTML = `<span class="cn-spinner"></span><span>Stop</span>`;
    this.stopBtn.addEventListener("click", () => host.cancel());
    this.el = h("form", { class: "cn-promptbar cn-ui" }, this.views.el, this.input, this.buildBtn, this.stopBtn);
    this.el.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submit(false);
    });
    this.buildBtn.addEventListener("click", (e) => {
      if (!isPrimaryMod(e)) return;
      e.preventDefault();
      void this.submit(true, { x: e.clientX, y: e.clientY });
    });
    this.input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && isPrimaryMod(e)) {
        e.preventDefault();
        const r = this.buildBtn.getBoundingClientRect();
        void this.submit(true, { x: r.left, y: r.bottom });
      } else if (e.key === "Escape") {
        this.input.blur();
      }
    });
    this.input.addEventListener("change", () => host.promptChanged(this.input.value.trim()));
    this.el.addEventListener("focusout", (e) => {
      if (e.relatedTarget instanceof Node && this.el.contains(e.relatedTarget)) return;
      this.summoned = false;
      this.updateHidden();
    });
    parent.append(this.el);
    this.setView("graph");
    this.updateHidden();
  }

  /** The open project's view: what the next build is centred on. */
  setView(view: ProjectView): void {
    this.view = view;
    this.views.set(view);
    this.input.placeholder = PLACEHOLDER[view];
    const what = view === "timeline" ? "timeline" : "graph";
    this.buildBtn.innerHTML = `${I.sparkle}<span>Build ${what}</span>`;
    this.buildBtn.title = `Build a ${what} of the subject (⌘-click to add instructions)`;
  }

  private async submit(instruct: boolean, at?: { x: number; y: number }): Promise<void> {
    const prompt = this.input.value.trim();
    if (!prompt) {
      this.input.focus();
      this.el.classList.add("is-shaking");
      setTimeout(() => this.el.classList.remove("is-shaking"), 400);
      return;
    }
    let instruction: string | undefined;
    if (instruct) {
      const v = await askText(at ?? { x: 0, y: 0 }, {
        title: `Build a ${this.view} of “${prompt}”`,
        placeholder: "Instructions — e.g. “focus on media theory”, “only pre-1950 sources”",
        submit: "Build",
      });
      if (v == null) return;
      instruction = v;
    }
    this.input.blur();
    this.summoned = false;
    this.host.build(prompt, instruction);
  }

  setPrompt(prompt: string): void {
    if (document.activeElement !== this.input) this.input.value = prompt;
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.el.classList.toggle("is-busy", busy);
    this.updateHidden();
  }

  /** Once there is something on the board (built, or put there by hand)
   *  the bar steps aside; "/" (or the build button in the corner) brings
   *  it back. */
  setStarted(started: boolean): void {
    this.started = started;
    this.updateHidden();
  }

  summon(): void {
    this.summoned = true;
    this.updateHidden();
    this.input.focus();
    this.input.select();
  }

  private updateHidden(): void {
    const hidden = this.started && !this.busy && !this.summoned;
    this.el.classList.toggle("is-hidden", hidden);
    this.el.inert = hidden;
    if (this.visible !== !hidden) {
      this.visible = !hidden;
      this.host.visibilityChanged?.(!hidden);
    }
  }
}
