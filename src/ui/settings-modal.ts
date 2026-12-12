// Settings: a modal with a sidebar of tabs — Appearance and AI.

import { settings, NODE_FONTS, type AppSettings, type Effort, type NodeFont, type ProviderId } from "../settings/settings";
import { THEMES, LIGHT_THEME_IDS, DARK_THEME_IDS, type AppearanceMode } from "../canvas/themes";
import { ANTHROPIC_MODELS, OPENAI_MODELS, type ModelOption } from "../ai/providers";
import { h } from "./dom";
import { I } from "./icons";
import { IS_WEB } from "../platform/env";

type Tab = "appearance" | "ai";

export class SettingsModal {
  private backdrop: HTMLDivElement | null = null;
  private tab: Tab = "appearance";
  private body: HTMLDivElement | null = null;
  private off: (() => void) | null = null;

  open(tab: Tab = this.tab): void {
    this.tab = tab;
    if (this.backdrop) { this.render(); return; }
    const nav = h("nav", { class: "cn-modal-nav" });
    const tabs: [Tab, string, string][] = [["appearance", "Appearance", I.palette], ["ai", "AI", I.cpu]];
    for (const [id, label, ic] of tabs) {
      const b = h("button", { class: "cn-modal-tab", type: "button", dataset: { tab: id } });
      b.innerHTML = `${ic}<span>${label}</span>`;
      b.addEventListener("click", () => { this.tab = id; this.render(); });
      nav.append(b);
    }
    const close = h("button", { class: "cn-icon-btn cn-modal-close", type: "button", title: "Close", "aria-label": "Close" });
    close.innerHTML = I.close;
    close.addEventListener("click", () => this.close());
    this.body = h("div", { class: "cn-modal-body" });
    const modal = h("div", { class: "cn-modal", role: "dialog", "aria-modal": "true", "aria-label": "Settings" },
      h("div", { class: "cn-modal-side" }, h("div", { class: "cn-modal-heading" }, "Settings"), nav),
      h("div", { class: "cn-modal-main" }, close, this.body),
    );
    this.backdrop = h("div", { class: "cn-modal-backdrop cn-ui" }, modal);
    this.backdrop.addEventListener("pointerdown", (e) => { if (e.target === this.backdrop) this.close(); });
    this.backdrop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); this.close(); }
    });
    document.body.append(this.backdrop);
    this.off = settings.onChange(() => this.syncValues());
    this.render();
    (this.backdrop.querySelector(".cn-modal-tab.is-active") as HTMLElement | null)?.focus();
  }

  close(): void {
    this.off?.();
    this.off = null;
    this.backdrop?.remove();
    this.backdrop = null;
    this.body = null;
  }

  get isOpen(): boolean {
    return !!this.backdrop;
  }

  private render(): void {
    if (!this.backdrop || !this.body) return;
    for (const b of Array.from(this.backdrop.querySelectorAll<HTMLElement>(".cn-modal-tab"))) {
      b.classList.toggle("is-active", b.dataset.tab === this.tab);
    }
    this.body.replaceChildren(...(this.tab === "appearance" ? this.appearance() : this.ai()));
  }

  /** Inputs re-read their values when settings change elsewhere (e.g. the
   *  OS switched to dark mode while the modal is open). */
  private syncers: (() => void)[] = [];
  private syncValues(): void {
    for (const fn of this.syncers) fn();
  }

  // ---------- Appearance ----------

  private appearance(): HTMLElement[] {
    this.syncers = [];
    const s = () => settings.value;
    const set = (patch: Partial<AppSettings>) => settings.update(patch);
    return [
      h("h2", null, "Appearance"),
      field("Mode", this.segmented<AppearanceMode>(
        [["auto", "System"], ["light", "Light"], ["dark", "Dark"]],
        () => s().appearance, (v) => set({ appearance: v }),
      )),
      field("Light theme", this.themePicker(LIGHT_THEME_IDS, () => s().lightTheme, (v) => set({ lightTheme: v }))),
      field("Dark theme", this.themePicker(DARK_THEME_IDS, () => s().darkTheme, (v) => set({ darkTheme: v }))),
      field("Node font", this.select<NodeFont>(
        (Object.keys(NODE_FONTS) as NodeFont[]).map((k) => [k, NODE_FONTS[k].label]),
        () => s().nodeFont, (v) => set({ nodeFont: v }),
      )),
      h("h3", null, "Font sizes"),
      field("Interface", this.slider(11, 16, 1, () => s().uiFontSize, (v) => set({ uiFontSize: v }))),
      field("Node titles", this.slider(12, 22, 1, () => s().nodeTitleSize, (v) => set({ nodeTitleSize: v }))),
      field("Node text", this.slider(10, 18, 1, () => s().nodeTextSize, (v) => set({ nodeTextSize: v }))),
      field("Connection labels", this.slider(9, 16, 1, () => s().edgeLabelSize, (v) => set({ edgeLabelSize: v }))),
      h("h3", null, "Canvas"),
      field("Minimap", this.toggle(() => s().showMinimap, (v) => set({ showMinimap: v }))),
      field("Outline panel", this.toggle(() => s().showOutline, (v) => set({ showOutline: v }))),
    ];
  }

  // ---------- AI ----------

  private ai(): HTMLElement[] {
    this.syncers = [];
    const a = () => settings.value.ai;
    const set = settings.updateAI.bind(settings);
    const keyNote = IS_WEB
      ? "Keys are stored in this browser (localStorage) and sent only to the provider you choose, directly from the page."
      : "Keys are stored in this app's data folder on this device and sent only to the provider you choose.";
    return [
      h("h2", null, "AI"),
      field("Provider", this.segmented<ProviderId>(
        [["anthropic", "Anthropic"], ["openai", "OpenAI"]],
        () => a().provider, (v) => { set({ provider: v }); this.render(); },
      )),
      h("h3", null, "Anthropic"),
      field("API key", this.secret(() => a().anthropicKey, (v) => set({ anthropicKey: v }), "sk-ant-…")),
      field("Model", this.model(ANTHROPIC_MODELS, () => a().anthropicModel, (v) => set({ anthropicModel: v }))),
      h("h3", null, "OpenAI"),
      field("API key", this.secret(() => a().openaiKey, (v) => set({ openaiKey: v }), "sk-…")),
      field("Model", this.model(OPENAI_MODELS, () => a().openaiModel, (v) => set({ openaiModel: v }))),
      h("p", { class: "cn-note" }, keyNote),
      h("h3", null, "Generation"),
      field("Effort", this.segmented<Effort>(
        [["low", "Low"], ["medium", "Medium"], ["high", "High"]],
        () => a().effort, (v) => set({ effort: v }),
      ), "How much the model reasons before answering. Higher is slower and costs more."),
      field("Initial graph: nodes", this.number(2, 60, () => a().maxNodes, (v) => set({ maxNodes: v })), "Upper limit, including the subject."),
      field("Initial graph: levels", this.number(1, 25, () => a().maxDepth, (v) => set({ maxDepth: v })), "How far out from the subject the graph may reach."),
      field("Initial graph: per level", this.number(1, 20, () => a().maxPerLevel, (v) => set({ maxPerLevel: v })), "Most nodes at any one level, so the graph goes deep rather than wide."),
      field("Connections per expansion", this.number(1, 8, () => a().expandCount, (v) => set({ expandCount: v })), "Generated when a link is clicked."),
      h("h3", null, "Sources"),
      field("Find DOIs and PDFs", this.toggle(() => a().findSources, (v) => set({ findSources: v })),
        "For works the AI adds: a DOI the model suggests is kept only if Crossref confirms it, otherwise Crossref is searched by title, author and year. An open-access PDF is then looked up in OpenAlex. Nothing is shown that these services didn't confirm."),
      field("Find photos of people and pictures of works", this.toggle(() => a().findPortraits, (v) => set({ findPortraits: v })),
        "For people: the lead image of their English Wikipedia article (freely licensed images only), used when Wikidata confirms the article is about a person whose lifetime fits the node's date. For works that are seen rather than read (paintings, photographs, buildings, films): the lead image of the work's own article, used when the article's title names the work and Wikidata confirms it is a visual work."),
      field("OpenAlex API key", this.secret(() => a().openalexKey, (v) => set({ openalexKey: v }), "optional"),
        "Optional and free (openalex.org). DOI lookups work without it; with it, works Crossref has no record of are also searched in OpenAlex."),
    ];
  }

  // ---------- controls ----------

  private segmented<T extends string>(opts: [T, string][], get: () => T, set: (v: T) => void): HTMLElement {
    const wrap = h("div", { class: "cn-segmented", role: "radiogroup" });
    const buttons = opts.map(([v, label]) => {
      const b = h("button", { class: "cn-seg", type: "button", role: "radio" }, label);
      b.addEventListener("click", () => set(v));
      wrap.append(b);
      return [v, b] as const;
    });
    const sync = () => {
      for (const [v, b] of buttons) {
        b.classList.toggle("is-active", get() === v);
        b.setAttribute("aria-checked", String(get() === v));
      }
    };
    this.syncers.push(sync);
    sync();
    return wrap;
  }

  private select<T extends string>(opts: [T, string][], get: () => T, set: (v: T) => void): HTMLSelectElement {
    const sel = h("select", { class: "cn-select" }, ...opts.map(([v, label]) => h("option", { value: v }, label)));
    sel.addEventListener("change", () => set(sel.value as T));
    const sync = () => { sel.value = get(); };
    this.syncers.push(sync);
    sync();
    return sel;
  }

  private themePicker(ids: string[], get: () => string, set: (v: string) => void): HTMLElement {
    const wrap = h("div", { class: "cn-themes" });
    const items = ids.map((id) => {
      const t = THEMES[id];
      const b = h("button", { class: "cn-theme", type: "button", title: t.name, style: `--t-bg:${t.canvasBackground};--t-fg:${t.foreground};--t-accent:${t.accent}` },
        h("span", { class: "cn-theme-swatch" }, h("i"), h("b")),
        h("span", { class: "cn-theme-name" }, t.name));
      b.addEventListener("click", () => set(id));
      wrap.append(b);
      return [id, b] as const;
    });
    const sync = () => { for (const [id, b] of items) b.classList.toggle("is-active", get() === id); };
    this.syncers.push(sync);
    sync();
    return wrap;
  }

  private slider(min: number, max: number, step: number, get: () => number, set: (v: number) => void): HTMLElement {
    const input = h("input", { type: "range", min: String(min), max: String(max), step: String(step) });
    const out = h("output", { class: "cn-range-value" });
    input.addEventListener("input", () => { set(Number(input.value)); out.textContent = `${input.value}px`; });
    const sync = () => { input.value = String(get()); out.textContent = `${get()}px`; };
    this.syncers.push(sync);
    sync();
    return h("div", { class: "cn-range" }, input, out);
  }

  private number(min: number, max: number, get: () => number, set: (v: number) => void): HTMLInputElement {
    const input = h("input", { class: "cn-input cn-input-number", type: "number", min: String(min), max: String(max), step: "1", inputmode: "numeric" });
    input.addEventListener("change", () => {
      const v = Math.round(Number(input.value));
      if (Number.isFinite(v)) set(Math.max(min, Math.min(max, v)));
      input.value = String(get());
    });
    const sync = () => { if (document.activeElement !== input) input.value = String(get()); };
    this.syncers.push(sync);
    sync();
    return input;
  }

  private toggle(get: () => boolean, set: (v: boolean) => void): HTMLElement {
    const input = h("input", { type: "checkbox", class: "cn-switch-input" });
    input.addEventListener("change", () => set(input.checked));
    const sync = () => { input.checked = get(); };
    this.syncers.push(sync);
    sync();
    return h("label", { class: "cn-switch" }, input, h("span", { class: "cn-switch-track" }));
  }

  private secret(get: () => string, set: (v: string) => void, placeholder: string): HTMLElement {
    const input = h("input", {
      class: "cn-input cn-input-key", type: "password", placeholder, spellcheck: "false",
      autocomplete: "off", autocapitalize: "off",
    });
    input.addEventListener("change", () => set(input.value.trim()));
    input.addEventListener("input", () => set(input.value.trim()));
    const show = h("button", { class: "cn-btn cn-btn-small cn-btn-ghost", type: "button" }, "Show");
    show.addEventListener("click", () => {
      const hidden = input.type === "password";
      input.type = hidden ? "text" : "password";
      show.textContent = hidden ? "Hide" : "Show";
    });
    const sync = () => { if (document.activeElement !== input) input.value = get(); };
    this.syncers.push(sync);
    sync();
    return h("div", { class: "cn-key" }, input, show);
  }

  private model(options: ModelOption[], get: () => string, set: (v: string) => void): HTMLElement {
    const CUSTOM = "__custom__";
    const sel = h("select", { class: "cn-select" },
      ...options.map((m) => h("option", { value: m.id }, `${m.label} (${m.id})`)),
      h("option", { value: CUSTOM }, "Other model ID…"));
    const custom = h("input", { class: "cn-input", type: "text", placeholder: "model id", spellcheck: "false", autocapitalize: "off" });
    const sync = () => {
      const v = get();
      const known = options.some((m) => m.id === v);
      sel.value = known ? v : CUSTOM;
      custom.hidden = known;
      if (document.activeElement !== custom) custom.value = known ? "" : v;
    };
    sel.addEventListener("change", () => {
      if (sel.value === CUSTOM) {
        custom.hidden = false;
        custom.focus();
      } else set(sel.value);
    });
    custom.addEventListener("change", () => { if (custom.value.trim()) set(custom.value.trim()); });
    this.syncers.push(sync);
    sync();
    return h("div", { class: "cn-model" }, sel, custom);
  }
}

function field(label: string, control: HTMLElement, help?: string): HTMLElement {
  return h("div", { class: "cn-field-row" },
    h("div", { class: "cn-field-label" }, h("span", null, label), help ? h("small", null, help) : null),
    h("div", { class: "cn-field-control" }, control),
  );
}
