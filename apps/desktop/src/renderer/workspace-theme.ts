import { createDevicePreference } from "./device-preference.js";

export const scenes = [
  { id: "aurora", name: "Aurora", image: null },
  { id: "valley", name: "Valley", image: "valley-wide.png" },
  { id: "lilies", name: "Water Lilies", image: "lilies.webp" },
  { id: "wave", name: "Great Wave", image: "wave.webp" },
] as const;

export type Scene = typeof scenes[number];

export function resolveScene(value: string | null): Scene {
  return scenes.find(scene => scene.id === value) ?? scenes[0];
}

// Keep the artwork independent of the user's existing Auto / Light / Dark choice.
// The device store uses object identity for snapshots, so always return a catalog entry.
export const workspaceTheme = createDevicePreference<Scene>("promi-workspace-theme", resolveScene, scene => scene.id);
