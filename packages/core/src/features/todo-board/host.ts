import type { AppPaths } from "@promi/config";
import type { NativeContext, NativePluginInvocation, NativePluginService, NativePluginSource } from "@promi/runtime/plugins";
import type { NativePluginCaller } from "../../core/system/plugins/callers.js";
import { isAbsolute, join } from "node:path";

/** Where the Todo board plugin keeps its database. Must match `databasePath` in the plugin's
 * `com.promi/tools/data.ts`; core doesn't import plugin code. */
export function todoBoardDatabasePath(stateDir: string): string {
  if (typeof stateDir !== "string" || !isAbsolute(stateDir) || stateDir.includes("\0")) {
    throw new Error("The Todo board needs an absolute state directory");
  }
  return join(stateDir, "todo.sqlite");
}

/** Product bootstrap supplies its ACTUAL authenticated root/page owner. Never derive from call IDs,
 * request arguments, a claimed chat ID, tool hints, or conversation ID alone. This is metadata,
 * not permission to execute: secure()/native policy and page approval remain mandatory. */
export function todoBoardMetadataService(options: {
  paths: Pick<AppPaths, "stateDir">;
  source(): NativePluginSource | undefined;
  resolveCaller(invocation: NativePluginInvocation, context: NativeContext): Promise<Pick<NativePluginCaller, "chatId" | "fromPage" | "assertCurrent">>;
}): NativePluginService {
  // Capture the profile-owned path once, outside any model/plugin request.
  const stateDir = options.paths.stateDir;
  todoBoardDatabasePath(stateDir);
  return async (invocation, request, context) => {
    const check = () => {
      invocation.assertCurrent();
      const source = options.source();
      if (invocation.source.plugin !== "todo-board" || !source
        || source.identity !== invocation.source.identity || source.revision !== invocation.source.revision
        || source.epoch !== invocation.source.epoch || source.root !== invocation.source.root
        || source.digest !== invocation.source.digest) throw new Error("Unknown or changed Todo board source");
      context.abortSignal?.throwIfAborted();
    };
    check();
    if (request !== null) throw new Error("Todo board metadata accepts no caller parameters");
    const caller = await options.resolveCaller(invocation, context);
    check(); caller.assertCurrent();
    if (typeof caller.fromPage !== "boolean" || !(caller.chatId === null
      || typeof caller.chatId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(caller.chatId))) {
      throw new Error("Todo board caller is not ready");
    }
    return { stateDir, chatId: caller.chatId, fromPage: caller.fromPage };
  };
}
