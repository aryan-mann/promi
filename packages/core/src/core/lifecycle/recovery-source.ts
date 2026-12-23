import type { PromiRuntime } from "@promi/runtime";
import type { Extension, ToolRegistration } from "@promi/runtime/native";

/** Compiled composition only. Names filter eligibility; exact objects authenticate it.
 * A separately supplied compiled read-only product registration may bind threads_read;
 * the filesystem composition does not acquire that authority from its name.
 * This deliberately does NOT authenticate Bash backend policy or credential routes.
 */
export class NativeCoreRecoverySource {
  private readonly tools = new Map<string, ToolRegistration>();
  constructor(private readonly extension: Extension) {
    for (const tool of extension.tools ?? []) {
      // The compiled backend's executable slots cannot change and then be restored
      // between guards. Registry replacement/ABA is independently lease-fenced.
      Object.freeze(tool);
      if (["read", "write", "edit", "ls", "threads"].includes(tool.name)) this.tools.set(tool.name, tool);
    }
    if (extension.tools) Object.freeze(extension.tools);
    Object.freeze(extension);
  }
  capture(runtime: PromiRuntime, name: string, effective: ToolRegistration | undefined) {
    const original = this.tools.get(name);
    if (!original || !effective) throw new Error("Actual compiled core recovery source unavailable (Bash policy and arbitrary product tools are not authenticated)");
    return runtime.captureCoreRecoveryTool(this.extension, original, effective);
  }
}
