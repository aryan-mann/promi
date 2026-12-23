export type Theme = "auto" | "light" | "dark";

/** The user's stored choice, following the operating system until they override it. */
export function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem("promi-theme");
    if (stored === "auto" || stored === "light" || stored === "dark") return stored;
  } catch {
    // Fall through to the automatic preference.
  }
  return "auto";
}

/**
 * Put the theme on the document.
 *
 * Called from the entry module before React mounts as well as from the app, because the
 * stylesheet's defaults are dark: resolving this in an effect would let a light-mode
 * window paint once in dark first. An inline script would be simpler but the renderer's
 * CSP allows `script-src 'self'` only.
 */
export function applyTheme(theme: Theme): void {
  const resolved = theme === "auto"
    ? matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"
    : theme;
  document.documentElement.dataset.theme = resolved;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", resolved === "light" ? "#f7f6f2" : "#0e1116");
}
