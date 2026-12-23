import { createContext, type ReactNode, use, useMemo } from "react";
import type { SettingsView } from "../settings-layout.js";
export type { SettingsView } from "../settings-layout.js";

interface SettingsNavigation {
  settingsOpen: boolean;
  openSettings(view?: SettingsView): void;
}

const SettingsNavigationContext = createContext<SettingsNavigation | undefined>(undefined);

export function SettingsNavigationProvider({ children, settingsOpen, openSettings }: SettingsNavigation & { children: ReactNode }) {
  const navigation = useMemo(() => ({ settingsOpen, openSettings }), [settingsOpen, openSettings]);
  return <SettingsNavigationContext value={navigation}>{children}</SettingsNavigationContext>;
}

export function useSettingsNavigation(): SettingsNavigation {
  const navigation = use(SettingsNavigationContext);
  if (!navigation) throw new Error("Settings navigation is unavailable");
  return navigation;
}
