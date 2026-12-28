import { createHash } from "node:crypto";
import type { NativePluginSource } from "../system/plugins/contract.js";

export const PLUGIN_CONSUMER_PREFIX = "native-plugin:";

/** One replaceable approval per installed plugin and field. Only host-bundled
 * installations may move between build slots. The consumer also pins the bytes. */
export function pluginCredentialSlot(source: NativePluginSource, field: string, bundled: boolean): string {
  const origin = bundled ? `builtin:${source.plugin}` : source.root;
  const owner = createHash("sha256").update(JSON.stringify([source.plugin, origin])).digest("hex");
  return `${PLUGIN_CONSUMER_PREFIX}v2:${owner}/${encodeURIComponent(field)}/`;
}
