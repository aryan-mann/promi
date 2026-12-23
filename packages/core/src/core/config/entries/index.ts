import { ConfigDocuments } from "../registry.js";
import { compactionConfig } from "./compaction.js";
import { credentialRoutesConfig } from "./credential-routes.js";
import { dictationConfig } from "./dictation.js";
import { modelSelectorConfig } from "./model-selector.js";
import { modelsConfig } from "./models.js";
import { personalizationConfig } from "./personalization.js";
import { pluginsConfig } from "./plugins.js";
import { privateCredentialsConfig } from "./private-credentials.js";
import { sandboxConfig } from "./sandbox.js";
import { subagentsConfig } from "./subagents.js";
import { timezoneConfig } from "./timezone.js";
import { voiceConfig } from "./voice.js";

export const PRODUCT_CONFIG_KEYS = {
  compaction: compactionConfig.key,
  credentialRoutes: credentialRoutesConfig.key,
  dictation: dictationConfig.key,
  modelSelector: modelSelectorConfig.key,
  models: modelsConfig.key,
  personalization: personalizationConfig.key,
  plugins: pluginsConfig.key,
  privateCredentials: privateCredentialsConfig.key,
  sandbox: sandboxConfig.key,
  subagents: subagentsConfig.key,
  timezone: timezoneConfig.key,
  voice: voiceConfig.key,
} as const;

export const productConfigRegistry = new ConfigDocuments([
  compactionConfig,
  credentialRoutesConfig,
  dictationConfig,
  modelSelectorConfig,
  modelsConfig,
  personalizationConfig,
  pluginsConfig,
  privateCredentialsConfig,
  sandboxConfig,
  subagentsConfig,
  timezoneConfig,
  voiceConfig,
]);
