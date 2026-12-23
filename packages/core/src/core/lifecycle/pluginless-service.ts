import { NativeApplicationService } from "./application-service.js";

/** Capability refusals at the actual Core API, not successful placeholder actions. */
export class PluginlessNativeService extends NativeApplicationService {
  override runPluginLifecycle(): never { return this.unavailableNative("Plugins in pluginless v1"); }
  override updatePlugin(): Promise<never> { return Promise.reject(new Error("Plugins are disabled in pluginless v1; no action was performed")); }
  override createAutomation(): never { return this.unavailableNative("Automations in pluginless v1"); }
  override updateAutomation(): never { return this.unavailableNative("Automations in pluginless v1"); }
  override deleteAutomation(): never { return this.unavailableNative("Automations in pluginless v1"); }
  override runAutomation(): never { return this.unavailableNative("Automations in pluginless v1"); }
  override setVoiceMode(_id: string, on: boolean): void {
    if (on) this.unavailableNative("Voice in pluginless v1");
    super.setVoiceMode(_id, false);
  }
}
