import type { Theme } from "@glideapps/glide-data-grid";
import { useSyncExternalStore } from "react";

/**
 * Glide draws on a canvas, so CSS variables cannot reach it directly. This reads Promi's design
 * tokens as computed colours and redraws the grid whenever the theme or a plugin stylesheet changes.
 */

const TOKENS = {
  accent: "var(--accent)",
  accentContrast: "var(--accent-contrast)",
  accentSoft: "var(--accent-soft)",
  bg: "var(--bg)",
  border: "var(--border)",
  borderSoft: "var(--border-soft)",
  // The header and row numbers sit a shade off the cells in both light and dark themes.
  header: "color-mix(in srgb, var(--text) 4%, var(--bg))",
  headerHover: "color-mix(in srgb, var(--text) 8%, var(--bg))",
  // Every other row, a faint shade so long rows are easy to follow across.
  stripe: "color-mix(in srgb, var(--text) 2.5%, var(--bg))",
  // Lighter than the column lines, so rows read as bands rather than boxes.
  rowLine: "color-mix(in srgb, var(--border-soft) 55%, var(--bg))",
  text: "var(--text)",
  textDim: "var(--text-dim)",
  textFaint: "var(--text-faint)",
} as const;

type TokenName = keyof typeof TOKENS;
type Tokens = Record<TokenName, string> & { font: string };

export interface GridColors {
  readonly theme: Partial<Theme>;
  /** Applied to every other row. */
  readonly stripe: Partial<Theme>;
}

let cachedKey = "";
let cachedTheme: GridColors | undefined;
/** Reading tokens recalculates styles, so it happens only after something that could change them. */
let stale = true;

export function useGridTheme(): GridColors {
  return useSyncExternalStore(subscribeToTheme, readGridTheme, () => SERVER_THEME);
}

/** Server rendering has no styles to read; the grid repaints with real colours once mounted. */
const SERVER_THEME: GridColors = { theme: {}, stripe: {} };

function subscribeToTheme(onChange: () => void): () => void {
  // Nothing watched the theme while no grid was open.
  stale = true;
  const observer = new MutationObserver(() => {
    stale = true;
    onChange();
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
  // Plugin themes arrive as stylesheets added to or changed in <head>.
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => observer.disconnect();
}

function readGridTheme(): GridColors {
  if (cachedTheme && !stale) return cachedTheme;
  stale = false;
  const tokens = readTokens();
  const key = JSON.stringify(tokens);
  if (cachedTheme && key === cachedKey) return cachedTheme;
  cachedKey = key;
  cachedTheme = { theme: gridTheme(tokens), stripe: { bgCell: tokens.stripe } };
  return cachedTheme;
}

export function gridTheme(tokens: Tokens): Partial<Theme> {
  return {
    accentColor: tokens.accent,
    accentFg: tokens.accentContrast,
    accentLight: tokens.accentSoft,
    textDark: tokens.text,
    textMedium: tokens.textDim,
    textLight: tokens.textFaint,
    textBubble: tokens.text,
    bgIconHeader: tokens.textDim,
    fgIconHeader: tokens.bg,
    textHeader: tokens.textDim,
    textHeaderSelected: tokens.accentContrast,
    bgCell: tokens.bg,
    bgCellMedium: tokens.header,
    bgHeader: tokens.header,
    bgHeaderHasFocus: tokens.headerHover,
    bgHeaderHovered: tokens.headerHover,
    bgBubble: tokens.header,
    bgBubbleSelected: tokens.bg,
    bgSearchResult: tokens.accentSoft,
    borderColor: tokens.borderSoft,
    horizontalBorderColor: tokens.rowLine,
    headerBottomBorderColor: tokens.border,
    drilldownBorder: tokens.border,
    linkColor: tokens.accent,
    resizeIndicatorColor: tokens.accent,
    fontFamily: tokens.font,
    baseFontStyle: "13px",
    headerFontStyle: "600 12px",
    markerFontStyle: "11px",
    editorFontSize: "13px",
    cellHorizontalPadding: 8,
    cellVerticalPadding: 3,
    lineHeight: 1.4,
  };
}

function readTokens(): Tokens {
  // A probe resolves nested variables and color-mix() into colours the canvas understands.
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.append(probe);
  // Mixed colours compute as color(srgb …), which Glide's own colour blending cannot parse, so each
  // is painted onto a pixel and read back as rgba().
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const read = (value: string): string => {
    probe.style.color = value;
    const color = getComputedStyle(probe).color;
    if (!pixel || color.startsWith("rgb")) return color;
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = color;
    pixel.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = pixel.getImageData(0, 0, 1, 1).data;
    return `rgba(${red}, ${green}, ${blue}, ${((alpha ?? 255) / 255).toFixed(3)})`;
  };
  const tokens = Object.fromEntries(
    Object.entries(TOKENS).map(([name, variable]) => [name, read(variable)]),
  ) as Record<TokenName, string>;
  probe.style.fontFamily = "var(--font)";
  const font = getComputedStyle(probe).fontFamily;
  probe.remove();
  return { ...tokens, font };
}
