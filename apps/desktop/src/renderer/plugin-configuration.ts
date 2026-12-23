import type {
  PluginConfigurationProperty,
  PluginConfigurationSchema,
} from "@promi/protocol";

export type PluginConfigurationValue = string | number | boolean;
export type PluginConfiguration = Readonly<Record<string, PluginConfigurationValue>>;

export function visiblePluginConfigurationEntries(
  schema: PluginConfigurationSchema,
): Array<[string, PluginConfigurationProperty]> {
  // Companion model-ID and effort settings are shown inside their model picker.
  const companions = new Set(
    Object.values(schema.properties).flatMap((property) =>
      property.type === "string" && property.format === "model-ref"
        ? [property.modelIdProperty, property.thinkingProperty].filter((id) => id !== undefined)
        : [],
    ),
  );
  return Object.entries(schema.properties).filter(([settingId, property]) => !property.hidden && !companions.has(settingId));
}

/** The effort setting paired with a model picker, if its schema declares one. */
export function modelEffortSelection(
  property: Extract<PluginConfigurationProperty, { type: "string" }>,
  schema: PluginConfigurationSchema,
  configuration: PluginConfiguration,
): { settingId: string; value: string; allowed: readonly string[] } | undefined {
  if (!property.thinkingProperty) return undefined;
  const thinking = schema.properties[property.thinkingProperty];
  if (thinking?.type !== "string" || !thinking.enum) return undefined;
  return {
    settingId: property.thinkingProperty,
    value: stringValue(configuration[property.thinkingProperty], thinking.default),
    allowed: thinking.enum,
  };
}

export function modelRefSelection(
  settingId: string,
  property: Extract<PluginConfigurationProperty, { type: "string" }>,
  schema: PluginConfigurationSchema,
  configuration: PluginConfiguration,
): { value: string; defaultValue: string } {
  const providerOrRef = stringValue(configuration[settingId], property.default);
  if (!property.modelIdProperty) {
    return { value: providerOrRef, defaultValue: property.default };
  }
  const modelIdProperty = schema.properties[property.modelIdProperty];
  const modelIdDefault = modelIdProperty?.type === "string" ? modelIdProperty.default : "";
  return {
    value: joinModelRef(
      providerOrRef,
      stringValue(configuration[property.modelIdProperty], modelIdDefault),
    ),
    defaultValue: joinModelRef(property.default, modelIdDefault),
  };
}

export function modelRefConfigurationUpdate(
  settingId: string,
  property: Extract<PluginConfigurationProperty, { type: "string" }>,
  modelRef: string,
): Record<string, string> {
  if (!property.modelIdProperty) return { [settingId]: modelRef };
  if (!modelRef) return { [settingId]: "", [property.modelIdProperty]: "" };
  const separator = modelRef.indexOf("/");
  if (separator <= 0 || separator === modelRef.length - 1) {
    throw new Error("Invalid model reference");
  }
  return {
    [settingId]: modelRef.slice(0, separator),
    [property.modelIdProperty]: modelRef.slice(separator + 1),
  };
}

function joinModelRef(provider: string, modelId: string): string {
  return provider && modelId ? `${provider}/${modelId}` : "";
}

function stringValue(value: PluginConfigurationValue | undefined, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}
