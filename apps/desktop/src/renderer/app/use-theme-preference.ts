import { useEffect, useState } from "react";

import { applyTheme, initialTheme, type Theme } from "../theme.js";

export function useThemePreference() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem("promi-theme", theme);
    } catch {
      // Theme persistence is optional in privacy-restricted browser contexts.
    }
    if (theme !== "auto") return;
    const preference = matchMedia("(prefers-color-scheme: light)");
    const followSystem = (): void => applyTheme("auto");
    preference.addEventListener("change", followSystem);
    return () => preference.removeEventListener("change", followSystem);
  }, [theme]);
  return [theme, setTheme] as const;
}
