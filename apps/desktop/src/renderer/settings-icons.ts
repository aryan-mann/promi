import { AppWindow, Archive, type LucideIcon, Puzzle, ShieldCheck, Sparkles, UserRound } from "lucide-react";

import type { SettingsGroupId } from "./settings-layout.js";

export const SETTINGS_GROUP_ICONS: Record<SettingsGroupId, LucideIcon> = {
  general: UserRound,
  models: Sparkles,
  extensions: Puzzle,
  security: ShieldCheck,
  chats: Archive,
  other: AppWindow,
};
