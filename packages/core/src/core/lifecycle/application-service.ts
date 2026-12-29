import type { Models } from "@promi/runtime/models";
import * as P from "@promi/protocol";
import { assertOutsideNativeTask } from "@promi/runtime";
import { NativePromiService, type NativePromiServiceOptions } from "../chats/service.js";
import { AppError } from "../transport/errors.js";
import { nativeSecurityClassifiers } from "../security/judge-binding.js";
import type { NativeApplicationConnections } from "../system/mcp/application-connections.js";

/** Normal service hooks use the very same authenticated HTTP/chat operations. The
 * restricted entry supplies no feature owner; it never constructs these ports. */
export class NativeApplicationService extends NativePromiService {
  constructor(options: NativePromiServiceOptions, private readonly models: Models,
    private readonly connections?: () => NativeApplicationConnections | undefined) { super(options); }
  override async selectModelProvider(id: string, modelId: string) {
    const selected = await super.selectModelProvider(id, modelId);
    const main = this.options.store.profile();
    if (main) await this.inheritChatModel(main.id);
    return selected;
  }
  override securityClassifiers(): string[] {
    return nativeSecurityClassifiers(this.models, this.options.modelSettings.judgePolicy);
  }
  async signOutMcp(server: string, revision: string) {
    const connections = this.connections?.();
    if (!connections) throw new Error("Service sign-out unavailable.");
    return connections.signOut(server, revision);
  }
  async updateMcpSignIn(server: string, input: P.McpSignInRequest) {
    const connections = this.connections?.();
    if (!connections) throw new Error("Service sign-in unavailable.");
    return connections.updateSignIn(server, input);
  }
  protected override onChatObservationDisposed(id: string) { this.connections?.()?.apps.closeChatViews(id); }
  protected override onChatRetired(id: string) {
    this.pages.closeChat(id);
    this.connections?.()?.apps.closeChat(id);
  }
  requestMcpApp(id: string, app: string, request: P.McpAppRequest, signal: AbortSignal) {
    const apps = this.connections?.()?.apps;
    if (!apps) throw new AppError("not_found", "This app view has ended.");
    return apps.request(id, app, request, signal);
  }
  closeMcpAppView(id: string, app: string, token: string) { return this.connections?.()?.apps.closeView(id, app, token) ?? false; }
  async reconnectMcpServer(server: string, revision: string) {
    const connections = this.connections?.();
    if (!connections) throw new Error("Connections unavailable.");
    connections.reconnect(server, revision);
  }
  queueConnectionReload(chatId: string, server?: string): void {
    const connections = this.connections?.();
    if (!connections) throw new Error("Connections are unavailable.");
    const label = server ? `Connection reload (${server})` : "Connections reload";
    this.queueChatChange(chatId, label, async () => {
      if (server) {
        await connections.reloadServer(server, { forceProbe: true });
        return { title: `${server} reloaded`, content: `Refreshed connection ${server}. New turns use its updated tools.` };
      }
      await connections.reload();
      return { title: "Connections reloaded", content: "Refreshed approved connections. New turns use their updated tools." };
    }, { operation: "reload" });
  }
  async updateMcpServerEnabled(server: string, enabled: boolean, revision?: string, background?: boolean) {
    assertOutsideNativeTask("Turning a connection on or off");
    const connections = this.connections?.();
    if (!connections) throw new Error("Plugin connections unavailable.");
    return connections.setServerEnabled(server, enabled, revision, background);
  }
  override openMcpApps(id: string) { this.require(id); return this.connections?.()?.apps.openApps(id) ?? []; }
  override closeMcpApp(id: string, app: string) { return { closed: this.connections?.()?.apps.closeApp(id, app) ?? false }; }
  openMcpAppView(id: string, app: string) { return this.connections?.()?.apps.view(id, app); }
  consumeMcpAppDocument(id: string, token: string) { return this.connections?.()?.apps.consume(id, token); }
  override async updatePlugin(id: string, input: P.PluginUpdate, options?: { waitForApply?: boolean }) {
    assertOutsideNativeTask("Updating plugin settings");
    input = P.pluginUpdateSchema.parse(input);
    // Explicit user disable is cancellation. Ordinary Reload and other Settings
    // publications must drain accepted original work, not poison it to get zero.
    return super.updatePlugin(id, input, options);
  }
}
