// Canvas palettes. The set and the colours are Hush's (themes.ts, derived
// from thememirror.net); here a light and a dark theme are chosen
// separately and the appearance setting picks between them, so ink drawn
// in the "auto" colour flips with light / dark.

export type AppearanceMode = "light" | "dark" | "auto";

export interface CanvasTheme {
  name: string;
  variant: "light" | "dark";
  background: string;
  canvasBackground: string;
  foreground: string;
  headingColor: string;
  selection: string;
  accent: string;
  linkColor?: string;
  gridColor: string;
  uiBackground: string;
  uiBorder: string;
}

function light(name: string, bg: string, fg: string, heading: string, sel: string, accent: string): CanvasTheme {
  return {
    name, variant: "light", background: bg, canvasBackground: bg,
    foreground: fg, headingColor: heading, selection: sel, accent,
    gridColor: "rgba(0,0,0,0.16)", uiBackground: "rgba(255,255,255,0.94)", uiBorder: "rgba(0,0,0,0.1)",
  };
}

function dark(name: string, bg: string, fg: string, heading: string, sel: string, accent: string): CanvasTheme {
  return {
    name, variant: "dark", background: bg, canvasBackground: bg,
    foreground: fg, headingColor: heading, selection: sel, accent,
    gridColor: "rgba(255,255,255,0.13)", uiBackground: "rgba(36,36,44,0.94)", uiBorder: "rgba(255,255,255,0.11)",
  };
}

export const THEMES: Record<string, CanvasTheme> = {
  "default":           light("Default",           "#f4f5f7", "#1b1b1f", "#4285f4", "#4285f4", "#4285f4"),
  "paper":             light("Paper",             "#f7f4ee", "#2b2721", "#9a5b2e", "#d9cbb4", "#9a5b2e"),
  "tomorrow":          light("Tomorrow",          "#FFFFFF", "#4D4D4C", "#8959A8", "#D6D6D6", "#F5871F"),
  "ayu-light":         light("Ayu Light",         "#fcfcfc", "#5c6166", "#fa8d3e", "#036dd6", "#ffaa33"),
  "clouds":            light("Clouds",            "#ffffff", "#000000", "#46A609", "#BDD5FC", "#46A609"),
  "noctis-lilac":      light("Noctis Lilac",      "#f2f1f8", "#0c006b", "#ff5792", "#d5d1f2", "#ff5792"),
  "rose-pine-dawn":    light("Rose Pine Dawn",    "#faf4ed", "#575279", "#d7827e", "#dfdad0", "#d7827e"),
  "solarized-light":   light("Solarized Light",   "#fef7e5", "#586E75", "#268BD2", "#073642", "#D30102"),
  "night":             dark("Night",              "#17181c", "#e6e6e9", "#8ab4f8", "#3a3f4b", "#8ab4f8"),
  "dracula":           dark("Dracula",            "#2d2f3f", "#f8f8f2", "#bd93f9", "#44475a", "#bd93f9"),
  "cobalt":            dark("Cobalt",             "#00254b", "#FFFFFF", "#80FFC2", "#B36539", "#80FFC2"),
  "amy":               dark("Amy",                "#200020", "#D0D0FF", "#60B0FF", "#800000", "#7090B0"),
  "cool-glow":         dark("Cool Glow",          "#060521", "#E0E0E0", "#A3EBFF", "#122BBB", "#A3EBFF"),
  "barf":              dark("Barf",               "#15191E", "#EEF2F7", "#A3D295", "#90B2D5", "#C1E1B8"),
  "bespin":            dark("Bespin",             "#2e241d", "#BAAE9E", "#E9C062", "#DDF0FF", "#E9C062"),
  "birds-of-paradise": dark("Birds of Paradise",  "#3b2627", "#E6E1C4", "#EFAC32", "#16120E", "#EFAC32"),
};

export const LIGHT_THEME_IDS = Object.keys(THEMES).filter((k) => THEMES[k].variant === "light");
export const DARK_THEME_IDS = Object.keys(THEMES).filter((k) => THEMES[k].variant === "dark");

export function getEffectiveVariant(mode: AppearanceMode): "light" | "dark" {
  if (mode === "auto") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return mode;
}
