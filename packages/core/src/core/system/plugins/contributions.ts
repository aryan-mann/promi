import type { ComputerProvider, SpeechOutput } from "@promi/protocol";
import type { AgentPluginComposerAction, AgentPluginSpeechOutput } from "./manifest.js";

/** An enabled plugin's composer action, with what the core needs to call its tool. */
export type PluginComposerAction = Omit<AgentPluginComposerAction, "enabledBy"> & {
  readonly plugin: string;
  readonly pluginName: string;
  /** The Pi package source its tool must come from; built-ins have none. */
  readonly packageSource?: string;
};

/** An enabled plugin's voice for voice mode, with what the core needs to call its tool. */
export type PluginSpeechOutput = Omit<AgentPluginSpeechOutput, "enabledBy" | "setup"> & {
  readonly setup?: SpeechOutput["setup"];
  readonly plugin: string;
  readonly pluginName: string;
  readonly packageSource?: string;
};

/** A source-bound driver. Only its public metadata may leave core. */
export interface PluginComputerProvider {
  readonly public: ComputerProvider;
  readonly tool: string;
  readonly label: string;
  readonly pluginName: string;
  readonly packageSource: string;
}

