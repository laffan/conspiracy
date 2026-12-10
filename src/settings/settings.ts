// App settings: appearance and AI. Loaded once at boot, saved on change.

import { settingsStore } from "../platform/storage";
import { THEMES, getEffectiveVariant, type AppearanceMode, type CanvasTheme } from "../canvas/themes";

export type ProviderId = "anthropic" | "openai";
export type Effort = "low" | "medium" | "high";
export type NodeFont = "system" | "inter" | "lora" | "garamond";

export interface AISettings {
  provider: ProviderId;
  anthropicKey: string;
  openaiKey: string;
  anthropicModel: string;
  openaiModel: string;
  effort: Effort;
  /** Hard cap on nodes in an initial graph. */
  maxNodes: number;
  /** How many levels deep the initial graph may go. */
  maxDepth: number;
  /** New connections generated when a link is clicked. */
  expandCount: number;
  /** Look up DOIs and open-access PDFs for works (Crossref, OpenAlex). */
  findSources: boolean;
  /** Look up photos of people on Wikipedia. */
  findPortraits: boolean;
  /** Optional free OpenAlex API key (enables its title search). */
  openalexKey: string;
}

export interface AppSettings {
  appearance: AppearanceMode;
  lightTheme: string;
  darkTheme: string;
  uiFontSize: number;
  nodeTitleSize: number;
  nodeTextSize: number;
  edgeLabelSize: number;
  nodeFont: NodeFont;
  showMinimap: boolean;
  showOutline: boolean;
  /** Width of the outline panel in px. */
  outlineWidth: number;
  /** Node kinds hidden in the outline. */
  outlineHiddenKinds: string[];
  /** What scrolling (a mouse wheel or a two-finger trackpad swipe) does to
   *  the canvas. Pinching always zooms. */
  wheel: WheelMode;
  ai: AISettings;
}

export type WheelMode = "zoom" | "pan";

export const DEFAULT_SETTINGS: AppSettings = {
  appearance: "auto",
  lightTheme: "default",
  darkTheme: "night",
  uiFontSize: 13,
  nodeTitleSize: 15,
  nodeTextSize: 13,
  edgeLabelSize: 11,
  nodeFont: "system",
  showMinimap: true,
  showOutline: false,
  outlineWidth: 280,
  outlineHiddenKinds: [],
  wheel: "zoom",
  ai: {
    provider: "anthropic",
    anthropicKey: "",
    openaiKey: "",
    anthropicModel: "claude-opus-5-5",
    openaiModel: "gpt-6.2-astra",
    effort: "medium",
    maxNodes: 25,
    maxDepth: 5,
    expandCount: 3,
    findSources: true,
    findPortraits: true,
    openalexKey: "",
  },
};

export const NODE_FONTS: Record<NodeFont, { label: string; stack: string }> = {
  system: { label: "System", stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
  inter: { label: "Inter", stack: '"Inter", -apple-system, sans-serif' },
  lora: { label: "Lora", stack: '"Lora", Georgia, serif' },
  garamond: { label: "EB Garamond", stack: '"EB Garamond", Georgia, serif' },
};

type Listener = (s: AppSettings) => void;

class SettingsController {
  value: AppSettings = structuredClone(DEFAULT_SETTINGS);
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  async load(): Promise<void> {
    const raw = (await settingsStore.load()) as Partial<AppSettings> | null;
    if (raw && typeof raw === "object") {
      this.value = {
        ...DEFAULT_SETTINGS,
        ...raw,
        ai: { ...DEFAULT_SETTINGS.ai, ...(raw.ai || {}) },
      };
    }
    // "System" appearance follows the OS live.
    this.media?.addEventListener("change", () => {
      if (this.value.appearance === "auto") this.emit();
    });
  }

  update(patch: Partial<AppSettings>): void {
    this.value = { ...this.value, ...patch };
    this.emit();
    this.scheduleSave();
  }

  updateAI(patch: Partial<AISettings>): void {
    this.update({ ai: { ...this.value.ai, ...patch } });
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The canvas theme the current appearance resolves to. */
  theme(): CanvasTheme {
    const variant = getEffectiveVariant(this.value.appearance);
    const id = variant === "dark" ? this.value.darkTheme : this.value.lightTheme;
    return THEMES[id] ?? THEMES[variant === "dark" ? "night" : "default"];
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.value);
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      settingsStore.save(this.value).catch((e) => console.warn("settings save failed", e));
    }, 300);
  }
}

export const settings = new SettingsController();

/** Push the settings into CSS custom properties on <html>. */
export function applyAppearance(s: AppSettings, theme: CanvasTheme): void {
  const root = document.documentElement;
  root.dataset.variant = theme.variant;
  const set = (k: string, v: string) => root.style.setProperty(k, v);
  set("--bg", theme.canvasBackground);
  set("--fg", theme.foreground);
  set("--accent", theme.accent);
  set("--heading", theme.headingColor);
  set("--selection", theme.selection);
  set("--grid-dot", theme.gridColor);
  set("--ui-bg", theme.uiBackground);
  set("--ui-border", theme.uiBorder);
  set("--ui-font-size", `${s.uiFontSize}px`);
  set("--node-title-size", `${s.nodeTitleSize}px`);
  set("--node-text-size", `${s.nodeTextSize}px`);
  set("--edge-label-size", `${s.edgeLabelSize}px`);
  set("--node-font", NODE_FONTS[s.nodeFont]?.stack ?? NODE_FONTS.system.stack);
  root.style.colorScheme = theme.variant;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme.canvasBackground);
}
