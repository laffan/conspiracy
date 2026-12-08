// The base prompt and the "Build initial graph" button, top centre.
// ⌘-click (or ⌘↩) on the button asks for extra instructions first, the
// same convention as ⌘-clicking a link.

import { h } from "./dom";
import { I } from "./icons";
import { askText } from "./popover";
import { isPrimaryMod } from "../platform/env";

export interface PromptBarHost {
  build(prompt: string, instruction?: string): void;
  cancel(): void;
  promptChanged(prompt: string): void;
}

export class PromptBar {
  readonly el: HTMLFormElement;
  private input: HTMLInputElement;
  private buildBtn: HTMLButtonElement;
  private stopBtn: HTMLButtonElement;
  private busy = false;
  private graphExists = false;
  private summoned = false;

  constructor(parent: HTMLElement, private host: PromptBarHost) {
    this.input = h("input", {
      class: "cn-prompt-input", type: "text", spellcheck: "false", autocomplete: "off",
      placeholder: "A person, work or idea — e.g. “mediated memory”",
      "aria-label": "Base prompt",
    });
    this.buildBtn = h("button", { class: "cn-btn cn-btn-primary cn-build", type: "submit", title: "Build initial graph (⌘-click to add instructions)" });
    this.buildBtn.innerHTML = `${I.sparkle}<span>Build initial graph</span>`;
    this.stopBtn = h("button", { class: "cn-btn cn-stop", type: "button", title: "Stop the running AI requests" });
    this.stopBtn.innerHTML = `<span class="cn-spinner"></span><span>Stop</span>`;
    this.stopBtn.addEventListener("click", () => host.cancel());
    this.el = h("form", { class: "cn-promptbar cn-ui" }, this.input, this.buildBtn, this.stopBtn);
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
        title: `Build “${prompt}”`,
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

  /** Once the board holds a graph the bar steps aside; "/" (or the
   *  build button in the corner) brings it back. */
  setGraphExists(exists: boolean): void {
    this.graphExists = exists;
    this.updateHidden();
  }

  summon(): void {
    this.summoned = true;
    this.updateHidden();
    this.input.focus();
    this.input.select();
  }

  private updateHidden(): void {
    const hidden = this.graphExists && !this.busy && !this.summoned;
    this.el.classList.toggle("is-hidden", hidden);
    this.el.inert = hidden;
  }
}
