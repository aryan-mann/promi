// Narrow native plugin entry, built by @promi/runtime against its pinned 1.5 cohort.
// These are actual SDK exports, never Coding Agent adapters or replacement-shaped interfaces.
export { createRegistry, defineExtension, defineTool, section, hook, ToolTask } from "@earendil-works/pi-durable";
export { compile } from "@earendil-works/pi-schema";
export { formats } from "@earendil-works/pi-schema/formats";
export type { AgentChange, Extension, PromptSection, Harness, TaskId, ToolHookCall, ToolRegistration, ToolExecutionApi, ToolExecutionResult } from "@earendil-works/pi-durable";
export type { NativeContext, NativeJson, NativeSettings, NativePluginSource, NativePluginHost, NativePluginFactory, NativePluginInvocation, NativePluginService, NativeCredentialFetchInit } from "./plugin-contract.js";
export { registerNativePluginCommands, nativePluginCommands } from "./plugin-commands.js";
export type { NativePluginCommand, NativeCommandCompletion, NativeCommandReadContext, NativeCommandContext } from "./plugin-commands.js";
export { registerNativePluginChannels, nativePluginChannels, withNativePluginChannelRegistration } from "./plugin-channels.js";
export type { NativePluginChannel, NativePluginChannelContext } from "./plugin-channels.js";
export { registerNativePluginEventSources, nativePluginEventSources, withNativePluginEventSourceRegistration } from "./plugin-event-sources.js";
export type { NativeEventSource } from "./plugin-event-sources.js";
export { registerNativePluginProviders, nativePluginProviders, subscribeNativePluginProviders } from "./plugin-providers.js";
export type { NativeProviderConfig, NativeProviderModelConfig, NativePluginProviderRegistrar } from "./plugin-providers.js";
export { createPiProviderCompat } from "./plugin-pi-compat.js";
export type { PiProviderExtensionApi, PiCompatCommand, PiCompatCommandContext } from "./plugin-pi-compat.js";
export { loadPiProviderPackage, mapNativePluginImports, piPackageEntries } from "./plugin-pi-package.js";
export { createNativeMcpSource } from "./native-mcp.js";
export { createNativeSdk2McpSource, mcpJson, mcpObject } from "./native-mcp-sdk2.js";
export type { NativeSdk2SourceOptions } from "./native-mcp-sdk2.js";
export type { NativeMcpSourceOptions } from "./native-mcp.js";
export { NativeMcpConnection } from "./native-mcp-connection.js";
export type { NativeConnectionState, NativeConnectionStatus, NativeConnectionPin, NativeMcpConnectionOptions } from "./native-mcp-connection.js";
export {
  registerNativePluginSkills, registerNativePluginMcpServers, nativePluginSkills, nativePluginMcpServers,
  subscribeNativePluginSkills, subscribeNativePluginMcpServers,
} from "./plugin-resources.js";
export type { NativeSkillSource, NativeMcpServerDefinition, NativePluginResourceRegistrar } from "./plugin-resources.js";

export { registerPluginActionCards, withPluginActionCardRegistration, pluginActionCard } from "./plugin-action-cards.js";
export type { PluginActionCard } from "./plugin-action-cards.js";
export { PLUGIN_HOST_SERVICES, CredentialUnavailableError, credentialStatus, credentialFetch, authorizeModel } from "./plugin-host-services.js";
export type { NativeCredentialStatus } from "./plugin-host-services.js";
export { registerToolModelFilters, withToolModelFilterRegistration, nativeToolModelFilters } from "./plugin-tool-models.js";
export type { NativeToolModel, NativeToolModelFilter } from "./plugin-tool-models.js";
