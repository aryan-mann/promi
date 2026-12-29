import type {
  ComputerProviderDeclaration,
  SpeechOutput,
  ComposerActionInputKind,
  ComposerActionResultKind,
  MessageComponent,
  PluginPagePermissions,
  PluginReferences,
} from "@promi/protocol";

import type { PluginDefinition } from "../definition.js";

export interface AgentPluginMessageComponent {
  readonly component: MessageComponent;
  readonly enabledBy?: string;
}

export interface AgentPluginComposerAction {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: string;
  readonly input: ComposerActionInputKind;
  readonly tool: string;
  readonly result: ComposerActionResultKind;
  readonly accept?: readonly string[];
  readonly languages?: readonly string[];
  readonly enabledBy?: string;
}

export interface AgentPluginSpeechOutput {
  readonly setup?: Omit<NonNullable<SpeechOutput["setup"]>, "setting" | "settingTitle" | "settingHidden">;
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly tool: string;
  readonly enabledBy?: string;
}

interface ContributionCommon {
  readonly permissions: PluginPagePermissions;
  readonly id: string;
  readonly title: string;
  readonly entryPath: string;
  /** Changes whenever the entry's content changes, so clients remount instead of reusing a stale view. */
  readonly generation: string;
  /** The boolean setting that must be on for this contribution to be offered. */
  readonly enabledBy?: string;
}

/** A UI contribution as discovered: where its entry lives and a digest of that entry. */
export type AgentPluginContribution =
  | (ContributionCommon & { readonly kind: "chatSurface" })
  | (ContributionCommon & { readonly kind: "fileViewer"; readonly fileSuffixes: readonly string[] })
  | (ContributionCommon & { readonly kind: "threadPanel"; readonly file: string; readonly tools: readonly string[]; readonly references?: PluginReferences })
  | (ContributionCommon & { readonly kind: "sidebarEntry"; readonly file: string });

export interface AgentPluginMcpOverride {
  readonly auth?: "oauth";
  readonly oauth?: {
    readonly clientId: string;
  };
  readonly lifecycle?: "lazy" | "eager" | "keep-alive" | "lazy-keep-alive";
}

export interface DiscoveredAgentPlugin {
  readonly root: string;
  /** The plugin as Promi manages it: one Settings row with one switch for everything below. */
  readonly definition: PluginDefinition;
  readonly version?: string;
  /** Canonical per-package documentation root. Never sent to a model or client. */
  readonly docsRoot?: string;
  readonly skillPaths: readonly string[];
  /** Whether the plugin has an mcp.json for the MCP adapter to load. */
  readonly hasMcpServers: boolean;
  readonly mcpOverrides: Readonly<Record<string, AgentPluginMcpOverride>>;
  /** `extensions["com.promi"].dataVersion`: the plugin data format this copy reads and writes. */
  readonly dataVersion?: number;
  /** Valid UI contributions. */
  readonly contributions: readonly AgentPluginContribution[];
  /** Declarative message UI, deliberately separate from canvas page contributions. */
  readonly messageComponents: readonly AgentPluginMessageComponent[];
  /** Composer buttons whose tool Promi calls itself; not pages either. */
  readonly composerActions: readonly AgentPluginComposerAction[];
  /** Voices for voice mode whose tool Promi calls itself. */
  readonly speechOutputs: readonly AgentPluginSpeechOutput[];
  /** Source-owned computer adapters; no canvas HTML or device access is implied. */
  readonly computerProviders?: readonly ComputerProviderDeclaration[];
  /** A valid app-wide stylesheet, with a digest of its content. */
  readonly stylesheet?: AgentPluginStylesheet;
}

export interface AgentPluginStylesheet {
  readonly path: string;
  readonly generation: string;
}

export interface DiscoverAgentPluginsOptions {
  readonly onDiagnostic?: (message: string) => void;
  /**
   * The Settings source of plugins placed directly in a root, by root path (for example
   * "Built by you" for the local plugin root). Plugins in a collection use the collection's name.
   */
  readonly rootSources?: Readonly<Record<string, string>>;
}

/** What one of Promi's built-in plugins contributes. */
export interface BuiltInContributions {
  readonly composerActions: readonly AgentPluginComposerAction[];
  readonly speechOutputs: readonly AgentPluginSpeechOutput[];
}
