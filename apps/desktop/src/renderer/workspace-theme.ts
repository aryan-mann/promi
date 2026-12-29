import { createDevicePreference } from "./device-preference.js";

export const scenes = [
  { id: "aurora", name: "Aurora", image: null },
  { id: "valley", name: "Valley", image: "valley-wide.png" },
  { id: "lilies", name: "Water Lilies", image: "lilies.webp" },
  { id: "wave", name: "Great Wave", image: "wave.webp" },
  { id: "night-city", name: "Night City", image: "night-city.webp" },
  { id: "afterglow", name: "Afterglow", image: null },
  { id: "stillwater", name: "Stillwater", image: "stillwater.webp" },
  { id: "canopy", name: "Canopy", image: "canopy.webp" },
  { id: "rainfall", name: "Rainfall", image: null },
  { id: "midnight-reef", name: "Midnight Reef", image: null },
] as const;

export type Scene = typeof scenes[number];

export function resolveScene(value: string | null): Scene {
  return scenes.find(scene => scene.id === value) ?? scenes[0];
}

// Store a primitive so a plugin can arrive after startup without changing snapshot identity.
// Built-ins and plugins share one choice, independent of Auto / Light / Dark.
export const pluginThemeId = (plugin: string) => "plugin:" + plugin;
export const workspaceTheme = createDevicePreference("promi-workspace-theme",
  value => value?.startsWith("plugin:") ? value : resolveScene(value).id);
