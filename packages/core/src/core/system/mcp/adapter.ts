// The pinned upstream tarball ships the plain-Node manager and its declarations together.
// Resolve it beside the public config module so packaged and pnpm layouts use the same installation.
type ManagerModule = typeof import("../../../../node_modules/pi-mcp-adapter/dist/server-manager.js");
export type Manager = InstanceType<ManagerModule["McpServerManager"]>;
type AuthModule = typeof import("../../../../node_modules/pi-mcp-adapter/dist/mcp-auth.js");
export type OAuthStorage = ReturnType<AuthModule["getAuthStorageOptions"]>;
type FlowModule = typeof import("../../../../node_modules/pi-mcp-adapter/dist/mcp-auth-flow.js");
export type AuthHooks = Pick<NonNullable<Parameters<FlowModule["authenticate"]>[3]>,
  "signal" | "onAuthorizationUrl" | "openAuthorizationUrl" | "onAuthorizationInput">;

export async function loadAdapter() {
  const base = import.meta.resolve("pi-mcp-adapter/config");
  const manager: ManagerModule = await import(new URL("./server-manager.js", base).href);
  const auth: AuthModule = await import(new URL("./mcp-auth.js", base).href);
  // An unpatched installation would silently use OS credentials. Never start it.
  // On upgrades check for a public per-provider store with awaited writes;
  // cover refresh, registration, lock and sign-out in native-connections-oauth.
  if (auth.hostOAuthVersion !== 1) throw new Error("MCP Vault adapter unavailable");
  // pi-mcp-adapter 7.0.0 exposes token helpers publicly. Recheck for a public interactive
  // authenticate() on each bump using .agents/skills/update-dependencies/SKILL.md.
  const flow: FlowModule = await import(new URL("./mcp-auth-flow.js", base).href);
  const utils: typeof import("../../../../node_modules/pi-mcp-adapter/dist/utils.js") = await import(new URL("./utils.js", base).href);
  const elicitation: typeof import("../../../../node_modules/pi-mcp-adapter/dist/elicitation-handler.js") =
    await import(new URL("./elicitation-handler.js", base).href);
  const ui: typeof import("../../../../node_modules/pi-mcp-adapter/dist/ui-app-bridge-helpers.js") = await import(new URL("./ui-app-bridge-helpers.js", base).href);
  const resources: typeof import("../../../../node_modules/pi-mcp-adapter/dist/ui-resource-handler.js") = await import(new URL("./ui-resource-handler.js", base).href);
  const visibility: typeof import("../../../../node_modules/pi-mcp-adapter/dist/ui-tool-visibility.js") = await import(new URL("./ui-tool-visibility.js", base).href);
  return {
    ui, UiResourceHandler: resources.UiResourceHandler, visibility,
    callToolPausingForElicitation: elicitation.callToolPausingForElicitation,
    flow, resolveServerUrl: utils.resolveServerUrl, McpServerManager: manager.McpServerManager,
    captureOAuthAuthority: auth.captureOAuthAuthority,
    // Keep credential records and diagnostic strings inside the adapter boundary.
    loginStatus(name: string, url: string, options: OAuthStorage) {
      const saved = auth.inspectAuthForUrl(name, url, options);
      if (saved.status === "unavailable") return "unavailable";
      const tokens = saved.status === "present" && saved.entry.tokens;
      if (!tokens) return "missing";
      if (tokens.expiresAt !== undefined && tokens.expiresAt <= Date.now() / 1000 && !tokens.refreshToken) return "expired";
      return "saved";
    },
  };
}
