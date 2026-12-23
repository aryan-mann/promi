import { defineExtension } from "@promi/runtime/native";
import { NativeSubagents, type NativeSubagentsOptions } from "./subagents.js";
import { createNativeChildSearch, createNativeChildFileInfo } from "./child-search.js";
import { createNativeChildTemporaryTools } from "./child-temporary-tools.js";

/** Install the subagents tool and the child-only tools before bind/resume. Types are read from
 * `core.subagents` on every start, so changing them needs no reinstall. */
export function installNativeSubagents(options: NativeSubagentsOptions): NativeSubagents {
  let subagents: NativeSubagents | undefined;
  const owner = () => { if (!subagents) throw new Error("Subagents are not ready yet"); return subagents; };
  const search = createNativeChildSearch(owner), info = createNativeChildFileInfo(owner);
  const files = defineExtension({ name: "promi.child-files", tools: [...(search.tools ?? []), ...(info.tools ?? [])] });
  const temporary = options.temporaryTools ? createNativeChildTemporaryTools(owner) : undefined;
  subagents = new NativeSubagents(options, { files, ...(temporary ? { temporary } : {}) });
  try {
    for (const extension of subagents.childExtensions) options.runtime.install(extension);
    options.runtime.install(subagents.extension);
    options.runtime.bindLifecycle(subagents);
    return subagents;
  } catch (error) { subagents.close(); throw error; }
}
