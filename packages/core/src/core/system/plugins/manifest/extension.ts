import { z } from "zod";

import {
  pluginConfigurationDefinitionSchema,
  pluginPackageSourceSchema,
  pluginToolsSchema,
  type PluginDefinition,
  type PluginPackageSource,
} from "../definition.js";
import { DEFAULT_PLUGIN_CATEGORY, MAX_CONTRIBUTIONS, PROMI_NAMESPACE } from "./constants.js";
import { isRecord } from "./helpers.js";
import { mcpLifecycleSchema, promiFilePath } from "./schemas.js";

/**
 * `extensions["com.promi"]`. Each field is checked on its own, so one bad field disables only what
 * it describes and is reported; the rest of the plugin still loads.
 */
const promiExtensionFields = {
  /** Native code contract is separate from UI/resource compatibility versions. */
  native: z.object({ contract: z.literal(1), entry: z.string().regex(/^\.\/com\.promi\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.mjs$/u), hostTools: z.array(z.string().min(1).max(128)).max(100).optional(), providers: z.array(z.string().min(1).max(64)).max(32).optional() }).strict(),
  /** Public setup and usage guides, readable even when this plugin is off. */
  docs: z.string().max(240).regex(/^(?:\.\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*$/u),
  displayName: z.string().min(1).max(120),
  category: z.string().min(1).max(80),
  /** On until the user turns it off. Plugins are off by default. */
  defaultEnabled: z.boolean(),
  /** Always on and cannot be turned off (Promi's built-in plugins only). */
  required: z.literal(true),
  /** Not shown in Settings (Promi's built-in plugins only). */
  hidden: z.literal(true),
  /** A Pi package: `./com.promi/...` inside the plugin, or a `git:`/`npm:`/URL source. */
  package: pluginPackageSourceSchema,
  /** Where this plugin's tools go in the prompt. */
  tools: pluginToolsSchema,
  /** The plugin's Settings form, and optionally where its code reads the values. */
  configuration: pluginConfigurationDefinitionSchema,
  /** UI contributions; each entry is validated on its own so one bad entry does not hide the rest. */
  contributions: z.array(z.unknown()).max(MAX_CONTRIBUTIONS),
  /** One CSS file loaded into Promi's main window after its own styles. */
  stylesheet: promiFilePath("css", "iu"),
  /** Promi metadata for servers in the plugin's mcp.json, keyed by server name. */
  mcp: z.record(
    z.string().min(1).max(200),
    z.object({
      /** Sign in with OAuth using this registered client id. */
      oauthClientId: z.string().min(1).max(500).optional(),
      lifecycle: mcpLifecycleSchema.optional(),
    }).strict(),
  ),
  /** Format version of the data this plugin's code writes; raise it when old code could misread it. */
  dataVersion: z.number().int().min(1).max(1_000_000),
  /** Promi plugin host API this plugin needs. */
  apiVersion: z.number().int().min(1).max(1_000),
} as const;
type PromiExtensionField = keyof typeof promiExtensionFields;
export type PromiExtension = { -readonly [K in PromiExtensionField]?: z.infer<(typeof promiExtensionFields)[K]> };

/** Fields only Promi's own built-in plugins may use. */
const BUILT_IN_ONLY_FIELDS: ReadonlySet<PromiExtensionField> = new Set(["required", "hidden"]);

export interface ReadPromiExtensionOptions {
  readonly pluginName: string;
  /** Promi's built-in plugins may use `required`, `hidden` and `promi:` package aliases. */
  readonly builtIn?: boolean;
  readonly onDiagnostic: (message: string) => void;
}

/** Parse `extensions["com.promi"]` field by field, reporting and dropping what is invalid. */
export function readPromiExtension(raw: unknown, options: ReadPromiExtensionOptions): PromiExtension {
  const { pluginName, onDiagnostic } = options;
  if (raw === undefined) return {};
  if (!isRecord(raw)) {
    onDiagnostic(`Agent Plugin ${pluginName} ignores invalid ${PROMI_NAMESPACE} extension: it must be an object`);
    return {};
  }
  const extension: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(promiExtensionFields, key)) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores invalid ${PROMI_NAMESPACE}.${key}: Promi does not know this field`);
      continue;
    }
    const field = key as PromiExtensionField;
    if (BUILT_IN_ONLY_FIELDS.has(field) && !options.builtIn) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores invalid ${PROMI_NAMESPACE}.${key}: only Promi's built-in plugins may use it`);
      continue;
    }
    const parsed = promiExtensionFields[field].safeParse(value);
    if (!parsed.success) {
      onDiagnostic(`Agent Plugin ${pluginName} ignores invalid ${PROMI_NAMESPACE}.${key}: ${z.prettifyError(parsed.error)}`);
      continue;
    }
    extension[key] = parsed.data;
  }
  return extension as PromiExtension;
}

/** The Promi plugin definition an extension describes, before Promi decides where it came from. */
export function promiDefinition(
  identity: { id: string; name: string; description: string; source: string },
  extension: PromiExtension,
  packageSource: PluginPackageSource | undefined,
): PluginDefinition {
  return {
    id: identity.id,
    name: extension.displayName ?? identity.name,
    description: identity.description,
    category: extension.category ?? DEFAULT_PLUGIN_CATEGORY,
    source: identity.source,
    activation: extension.required ? "core" : extension.defaultEnabled ? "automatic" : "disabled",
    visibility: extension.hidden ? "hidden" : "settings",
    ...(packageSource !== undefined ? { package: packageSource } : {}),
    ...(extension.tools ? { tools: extension.tools } : {}),
    ...(extension.configuration ? { configuration: extension.configuration } : {}),
  };
}
