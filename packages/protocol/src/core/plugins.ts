import { z } from "zod";
import { credentialKeyHintsSchema, credentialTargetsSchema } from "../credential-config.js";
import { credentialConsumerContextSchema, credentialEndpointSchema, vaultCredentialApprovalSchema, vaultKeyHostsSchema, credentialAuthSchema } from "../vault.js";

export const pluginIdSchema = z.string().min(1).max(120);
export const pluginPreferenceSchema = z.enum(["automatic", "enabled", "disabled"]);
export type PluginPreference = z.infer<typeof pluginPreferenceSchema>;
const pluginConfigurationMetadata = {
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  hidden: z.boolean().optional(),
};
export const pluginConfigurationPropertySchema = z.discriminatedUnion("type", [
  z
    .object({
      ...pluginConfigurationMetadata,
      type: z.literal("string"),
      default: z.string().max(1_000),
      format: z.enum(["model-ref", "secret-ref"]).optional(),
      credentialEndpoint: credentialEndpointSchema.optional(),
      credentialEndpointSetting: z.string().min(1).max(120).optional(),
      credentialTargets: credentialTargetsSchema.optional(),
      /** More hosts the plugin needs this key for, besides the destination's own host. The chosen
       * key must allow all of them; requests may go only to these hosts. */
      credentialHosts: vaultKeyHostsSchema.optional(),
      /** Where Core puts the key: a header with an optional prefix, or a query parameter. */
      credentialAuth: credentialAuthSchema.optional(),
      /** Suggestions only, never an access grant. Omitted means all names/tags. */
      keyHints: credentialKeyHintsSchema.optional(),
      modelIdProperty: z.string().min(1).max(120).optional(),
      thinkingProperty: z.string().min(1).max(120).optional(),
      providerModels: z.object({
        setting: z.string().min(1).max(120),
        choices: z.record(z.string().min(1).max(120), z.array(z.object({
          id: z.string().regex(/^[\w./:@-]{1,200}$/u), name: z.string().min(1).max(120),
        }).strict()).min(1).max(50)),
      }).strict().optional(),
      minLength: z.number().int().nonnegative().optional(),
      maxLength: z.number().int().positive().max(1_000).optional(),
      enum: z.array(z.string().max(1_000)).min(1).max(100).optional(),
      /** Presentation and passive host-environment availability, never credential values. */
      enumOptions: z.record(z.string().max(1_000), z.object({
        label: z.string().min(1).max(120),
        description: z.string().min(1).max(240).optional(),
        hidden: z.boolean().optional(),
        requiresEnv: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,119}$/u)).min(1).max(20).optional(),
        credentialSetting: z.string().min(1).max(120).optional(),
        /** This choice can ask the human for a Vault key instead of requiring launch-time env. */
        requestCredential: z.boolean().optional(),
        disabledReason: z.string().min(1).max(500).optional(),
        autoFrom: z.array(z.string().max(1_000)).min(1).max(100).optional(),
      }).strict()).optional(),
    })
    .strict(),
  z
    .object({
      ...pluginConfigurationMetadata,
      type: z.literal("boolean"),
      default: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...pluginConfigurationMetadata,
      type: z.literal("integer"),
      default: z.number().int(),
      minimum: z.number().finite().optional(),
      maximum: z.number().finite().optional(),
      multipleOf: z.number().positive().optional(),
    })
    .strict(),
  z
    .object({
      ...pluginConfigurationMetadata,
      type: z.literal("number"),
      default: z.number().finite(),
      minimum: z.number().finite().optional(),
      maximum: z.number().finite().optional(),
      multipleOf: z.number().positive().optional(),
    })
    .strict(),
]);
export type PluginConfigurationProperty = z.infer<typeof pluginConfigurationPropertySchema>;
/** Values a model-ref's `thinkingProperty` may offer; `inherit` uses the chat's effort. */
const PLUGIN_THINKING_VALUES: ReadonlySet<string> = new Set([
  "inherit", "off", "minimal", "low", "medium", "high", "xhigh", "max",
]);
export const pluginConfigurationSchema = z
  .object({
    type: z.literal("object"),
    properties: z.record(z.string().min(1).max(120), pluginConfigurationPropertySchema),
    required: z.array(z.string().min(1).max(120)).max(100).default([]),
    additionalProperties: z.literal(false),
  })
  .strict()
  .superRefine((schema, context) => {
    for (const [settingId, property] of Object.entries(schema.properties)) {
      if (property.type !== "string") continue;
      const endpoint = property.credentialEndpoint;
      const endpointSetting = property.credentialEndpointSetting;
      const targets = property.credentialTargets;
      if (property.credentialAuth !== undefined && property.format !== "secret-ref") {
        context.addIssue({ code: "custom", path: ["properties", settingId, "credentialAuth"], message: "Only key settings can declare where the key goes." });
      }
      if (property.credentialHosts !== undefined && property.format !== "secret-ref") {
        context.addIssue({ code: "custom", path: ["properties", settingId, "credentialHosts"], message: "Only key settings can declare credential hosts." });
      }
      if (property.format === "secret-ref") {
        if (property.default !== "" || [endpoint, endpointSetting, targets].filter(value => value !== undefined).length !== 1 || property.enum !== undefined) {
          context.addIssue({ code: "custom", path: ["properties", settingId], message: "Credential fields must default to empty, have no enum and declare exactly one destination strategy." });
        }
        if (endpointSetting !== undefined) {
          const target = schema.properties[endpointSetting];
          if (target?.type !== "string" || target.format !== undefined || endpointSetting === settingId) {
            context.addIssue({ code: "custom", path: ["properties", settingId], message: "The credential destination must name a different plain string setting." });
          }
        }
        if (targets) {
          const selector = schema.properties[targets.setting];
          if (targets.setting === settingId || selector?.type !== "string" || selector.format !== undefined || !selector.enum) {
            context.addIssue({ code: "custom", path: ["properties", settingId, "credentialTargets"], message: "Credential target selection requires a different plain string enum." });
          }
          for (const [choice, target] of Object.entries(targets.cases)) {
            if (selector?.type !== "string" || !selector.enum?.includes(choice)) {
              context.addIssue({ code: "custom", path: ["properties", settingId, "credentialTargets", "cases", choice], message: "Credential target choices must belong to the selector enum." });
            }
            if ("endpointSetting" in target) {
              const destination = schema.properties[target.endpointSetting];
              if (target.endpointSetting === settingId || destination?.type !== "string" || destination.format !== undefined) {
                context.addIssue({ code: "custom", path: ["properties", settingId, "credentialTargets", "cases", choice], message: "A credential destination must name a different plain string setting." });
              }
            }
          }
        }
      } else if (endpoint !== undefined || endpointSetting !== undefined || targets !== undefined || property.keyHints !== undefined) {
        context.addIssue({ code: "custom", path: ["properties", settingId], message: "Credential destinations and keyHints require format secret-ref." });
      }
    }
    for (const [settingId, property] of Object.entries(schema.properties)) {
      if (property.type !== "string" || !property.enumOptions) continue;
      for (const [option, metadata] of Object.entries(property.enumOptions)) {
        if (metadata.requestCredential && metadata.credentialSetting === undefined) {
          context.addIssue({ code: "custom", path: ["properties", settingId, "enumOptions", option], message: "Requesting a credential requires a declared credential setting." });
        }
        if (metadata.credentialSetting !== undefined) {
          const credential = schema.properties[metadata.credentialSetting];
          if (credential?.type !== "string" || credential.format !== "secret-ref") {
            context.addIssue({ code: "custom", path: ["properties", settingId, "enumOptions", option, "credentialSetting"],
              message: "credentialSetting must refer to a secret-ref setting." });
          } else if (metadata.requestCredential && credential.credentialTargets?.setting === settingId
            && !Object.hasOwn(credential.credentialTargets.cases, option)) {
            context.addIssue({ code: "custom", path: ["properties", settingId, "enumOptions", option],
              message: "A requestable credential choice must declare its destination case." });
          }
        }
        if (property.format !== undefined || !property.enum?.includes(option) || (metadata.autoFrom &&
            (metadata.requiresEnv || metadata.credentialSetting || metadata.requestCredential || metadata.disabledReason || metadata.autoFrom.some(candidate =>
              candidate === option || !property.enum?.includes(candidate) ||
              !(property.enumOptions?.[candidate]?.requiresEnv || property.enumOptions?.[candidate]?.credentialSetting))))) {
          context.addIssue({ code: "custom", path: ["properties", settingId, "enumOptions", option],
            message: "Enum metadata requires a plain string enum and listed choices; automatic choices must refer to credential-gated choices" });
        }
      }
    }
    for (const [settingId, property] of Object.entries(schema.properties)) {
      if (property.type !== "string" || !property.providerModels) continue;
      const { setting, choices } = property.providerModels;
      const selector = schema.properties[setting];
      if (property.default !== "" || property.format !== undefined || property.enum !== undefined ||
          setting === settingId || selector?.type !== "string" || selector.format !== undefined ||
          Object.keys(choices).length === 0 || Object.entries(choices).some(([provider, models]) =>
            !selector.enum?.includes(provider) || new Set(models.map(model => model.id)).size !== models.length)) {
        context.addIssue({ code: "custom", path: ["properties", settingId, "providerModels"],
          message: "Provider models require an empty default, a separate provider enum and unique model IDs for its choices." });
      }
    }
    const claimedModelIdProperties = new Set<string>();
    for (const [settingId, property] of Object.entries(schema.properties)) {
      if (property.type !== "string" || property.modelIdProperty === undefined) continue;
      if (property.format !== "model-ref") {
        context.addIssue({
          code: "custom",
          path: ["properties", settingId, "modelIdProperty"],
          message: "modelIdProperty requires format model-ref",
        });
      }
      const modelIdProperty = schema.properties[property.modelIdProperty];
      if (
        property.modelIdProperty === settingId
        || modelIdProperty?.type !== "string"
        || modelIdProperty.format !== undefined
      ) {
        context.addIssue({
          code: "custom",
          path: ["properties", settingId, "modelIdProperty"],
          message: "modelIdProperty must refer to a different plain string setting",
        });
      }
      if (claimedModelIdProperties.has(property.modelIdProperty)) {
        context.addIssue({
          code: "custom",
          path: ["properties", settingId, "modelIdProperty"],
          message: "A model ID setting can belong to only one model-ref setting",
        });
      }
      claimedModelIdProperties.add(property.modelIdProperty);
    }
    const claimedThinkingProperties = new Set<string>();
    for (const [settingId, property] of Object.entries(schema.properties)) {
      if (property.type !== "string" || property.thinkingProperty === undefined) continue;
      const path = ["properties", settingId, "thinkingProperty"];
      if (property.format !== "model-ref") {
        context.addIssue({ code: "custom", path, message: "thinkingProperty requires format model-ref" });
      }
      const thinking = schema.properties[property.thinkingProperty];
      if (
        property.thinkingProperty === settingId
        || property.thinkingProperty === property.modelIdProperty
        || thinking?.type !== "string"
        || thinking.format !== undefined
        || !thinking.enum?.every((value) => PLUGIN_THINKING_VALUES.has(value))
      ) {
        context.addIssue({
          code: "custom",
          path,
          message: "thinkingProperty must refer to a different string setting whose enum lists inherit or thinking levels",
        });
      }
      if (claimedThinkingProperties.has(property.thinkingProperty)) {
        context.addIssue({ code: "custom", path, message: "A thinking setting can belong to only one model-ref setting" });
      }
      claimedThinkingProperties.add(property.thinkingProperty);
    }
  });
export type PluginConfigurationSchema = z.infer<typeof pluginConfigurationSchema>;
const pluginConfigurationValueSchema = z.union([
  z.string().max(1_000),
  z.number().finite(),
  z.boolean(),
]);
export const pluginStateSchema = z
  .object({
    id: pluginIdSchema,
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    category: z.string().min(1).max(80),
    documentation: z.string().regex(/^promi:\/\/plugin\/[a-z0-9.-]{1,64}\/index\.md$/u).optional(),
    /** Where the plugin comes from, used as a Settings filter: Core, Optional, a collection's name, or Built by you. */
    source: z.string().min(1).max(120),
    activation: z.enum(["core", "automatic", "disabled"]),
    preference: pluginPreferenceSchema,
    status: z.enum(["available", "installing", "enabled", "disabled", "unavailable"]),
    installed: z.boolean(),
    enabled: z.boolean(),
    canDisable: z.boolean(),
    configurationSchema: pluginConfigurationSchema.optional(),
    /** Non-secret consistency tokens; not grants and never entry identities or values. */
    credentialConsumers: z.record(z.string().min(1).max(120), credentialConsumerContextSchema).optional(),
    configurationAvailability: z.record(z.string().min(1).max(120),
      z.record(z.string().max(1_000), z.object({
        available: z.boolean(),
        message: z.string().min(1).max(500),
      }).strict())).optional(),
    configuration: z
      .record(z.string().min(1).max(120), pluginConfigurationValueSchema)
      .default({}),
    condition: z
      .object({
        met: z.boolean(),
        message: z.string().min(1).max(500),
      })
      .strict()
      .optional(),
    message: z.string().max(1_000).optional(),
    /** The plugin has a stylesheet that restyles Promi's main window while it is on. */
    restyles: z.literal(true).optional(),
  })
  .strict();
export type PluginState = z.infer<typeof pluginStateSchema>;

export const pluginUpdateSchema = z
  .object({
    preference: pluginPreferenceSchema.optional(),
    configuration: z
      .record(
        z.string().min(1).max(120),
        pluginConfigurationValueSchema,
      )
      .optional(),
    /** Explicit human selection proof; a stored reference alone is not an approval. */
    credentialSelections: z.record(z.string().min(1).max(120), vaultCredentialApprovalSchema).optional(),
  })
  .strict()
  .superRefine((update, context) => {
    for (const [field, selection] of Object.entries(update.credentialSelections ?? {})) {
      if (update.configuration?.[field] !== selection.reference) {
        context.addIssue({ code: "custom", path: ["credentialSelections", field], message: "A credential selection must match its configuration reference." });
      }
    }
  })
  .refine(
    (update) =>
      update.preference !== undefined || Object.keys(update.configuration ?? {}).length > 0,
    "At least one plugin field is required",
  );
export type PluginUpdate = z.infer<typeof pluginUpdateSchema>;

/** Local plugin lifecycle operations shared by Settings and the `plugin_lifecycle` chat tool. */
const reviewedPluginCopy = z.strictObject({
  id: z.string().min(1).max(256),
  data: z.strictObject({ version: z.int().positive(), copy: z.string().min(1).max(256) }).nullable(),
});
export const pluginLifecycleRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("inspect") }).strict(),
  /** Copy and check an authoring folder into the plugin's waiting (pending) slot. */
  z.object({ action: z.literal("prepare"), source: z.string().min(1).max(4_096) }).strict(),
  /** Make the waiting copy live; the old live copy becomes the single rollback copy. */
  z.object({
    action: z.literal("activate"),
    plugin: z.string().min(1).max(128),
    /** Run a copy older than the plugin's data after the user confirmed that risk. */
    reviewed: reviewedPluginCopy.optional(),
    acceptDataDowngrade: z.boolean().optional(),
  }).strict(),
  z.object({
    action: z.literal("rollback"),
    plugin: z.string().min(1).max(128),
    reviewed: reviewedPluginCopy.optional(),
    acceptDataDowngrade: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal("remove"), plugin: z.string().min(1).max(128) }).strict(),
  /** Turn a removed plugin's installed copy back on. */
  z.object({
    action: z.literal("restore"),
    plugin: z.string().min(1).max(128),
    reviewed: reviewedPluginCopy.optional(),
    acceptDataDowngrade: z.boolean().optional(),
  }).strict(),
]);
export type PluginLifecycleRequest = z.infer<typeof pluginLifecycleRequestSchema>;

const managedPluginCopySchema = z.object({
  id: z.string(),
  preparedAt: z.string(),
  source: z.string(),
  version: z.string().optional(),
  dataVersion: z.number().int().min(1).optional(),
  /** The copy restyles Promi's main window. */
  stylesheet: z.literal(true).optional(),
}).strict();
export type ManagedPluginCopy = z.infer<typeof managedPluginCopySchema>;

export const managedPluginSchema = z
  .object({
    plugin: z.string(),
    /** The saved choice for the current copy; live publication may still be pending. */
    enabled: z.boolean(),
    current: managedPluginCopySchema.optional(),
    previous: managedPluginCopySchema.optional(),
    /** Checked and waiting for approval. */
    pending: managedPluginCopySchema.optional(),
    /** User-facing status while an approved change is still being applied. */
    applyPending: z.string().optional(),
    data: z.object({ version: z.number().int().min(1), copy: z.string(), pluginVersion: z.string().optional() }).strict().optional(),
  })
  .strict();
export type ManagedPlugin = z.infer<typeof managedPluginSchema>;
export const pluginLifecycleInspectSchema = z.object({ plugins: z.array(managedPluginSchema) }).strict();
