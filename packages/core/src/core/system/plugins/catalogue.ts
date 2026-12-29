import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, sep } from "node:path";
const moduleFile = fileURLToPath(import.meta.url);
const srcMarker = `${sep}src${sep}core${sep}system${sep}plugins${sep}`;
const srcIndex = moduleFile.lastIndexOf(srcMarker);
const assetBaseUrl = srcIndex >= 0
  ? pathToFileURL(moduleFile.slice(0, srcIndex + 1)).href
  : pathToFileURL(`${dirname(moduleFile)}${sep}`).href;
import type { NativePluginManagerOptions } from "./manager.js";

/** Distribution inputs, not historical package aliases. The build must copy these roots
 * beside native-bootstrap.mjs; no profile/package-cache enumeration belongs here. */
export const NATIVE_APPLICATION_ASSETS = Object.freeze([
  { root: "built-in-plugins/terminal-link", source: "Core" },
  { root: "built-in-plugins/todo-board", source: "Optional" },
  { root: "built-in-plugins/computer-use", source: "Optional" },
  { root: "built-in-plugins/discord", source: "Optional" },
  { root: "built-in-plugins/pi-web-search", source: "Optional" },
  { root: "built-in-plugins/time-awareness", source: "Core" },
] as const);
export function nativeApplicationCatalogue(): NonNullable<NativePluginManagerOptions["builtIns"]> {
  // Source and dist have different parent layout. This module is bundled into the bootstrap
  // entry, so URL resolution is relative to that entry in either layout.
  return NATIVE_APPLICATION_ASSETS.map(asset => ({ ...asset,
    root: fileURLToPath(new URL(`${asset.root}/`, assetBaseUrl)),
  }));
}
/** Allow approved native plugins to provide composer, voice and computer actions. */
export const NATIVE_HOST_INGRESS_ACCEPTED = true;
