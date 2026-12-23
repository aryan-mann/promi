import { describe, expect, it } from "vitest";

import {
  configurationTargetId,
  pluginDefinitionSchema,
  type PluginDefinition,
} from "../src/core/system/plugins/definition.js";

const settingSchema = {
  type: "object" as const,
  properties: {
    enabled: {
      type: "boolean" as const,
      title: "Enabled",
      description: "Enable the example feature.",
      default: true,
    },
  },
  required: [],
  additionalProperties: false as const,
};

const basePlugin = {
  id: "example",
  name: "Example",
  description: "An example plugin.",
  category: "Examples",
  source: "Examples",
  activation: "automatic" as const,
  visibility: "settings" as const,
};

describe("plugin configuration manifests", () => {
  it("accepts a unique bounded list of directly exposed tools", () => {
    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      tools: {
        direct: ["subagent_call", "subagent_list"],
        pinned: ["threads_read", "threads_write"],
      },
    }).success).toBe(true);

    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      tools: { direct: ["subagent_call", "subagent_call"] },
    }).success).toBe(false);

    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      tools: { direct: [], unexpected: true },
    }).success).toBe(false);

    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      tools: { direct: ["same_tool"], pinned: ["same_tool"] },
    }).success).toBe(false);
  });

  it("requires a schema and a bounded configuration target", () => {
    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: settingSchema,
        target: {
          type: "pi-settings",
          key: "example",
          propertyPaths: { enabled: ["feature", "enabled"] },
        },
      },
    }).success).toBe(true);

    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: settingSchema,
        target: { type: "custom-json", path: "extensions/example/config.json" },
      },
    }).success).toBe(true);

    for (const path of [
      "../outside.json",
      "..\\outside.json",
      "C:\\outside.json",
      "\\\\server\\config.json",
      "extensions\\example\\config.json",
    ]) {
      expect(pluginDefinitionSchema.safeParse({
        ...basePlugin,
        configuration: {
          schema: settingSchema,
          target: { type: "custom-json", path },
        },
      }).success).toBe(false);
    }

    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configurationSchema: settingSchema,
    }).success).toBe(false);

    for (const propertyPaths of [
      { missing: ["nested", "missing"] },
      { enabled: ["__proto__"] },
    ]) {
      expect(pluginDefinitionSchema.safeParse({
        ...basePlugin,
        configuration: {
          schema: settingSchema,
          target: { type: "pi-settings", key: "example", propertyPaths },
        },
      }).success).toBe(false);
    }

    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: {
          ...settingSchema,
          properties: {
            ...settingSchema.properties,
            nested: {
              type: "boolean",
              title: "Nested",
              description: "An overlapping example feature.",
              default: false,
            },
          },
        },
        target: {
          type: "pi-settings",
          key: "example",
          propertyPaths: { enabled: ["feature"], nested: ["feature", "nested"] },
        },
      },
    }).success).toBe(false);
  });

  it("accepts only supported semantic string formats", () => {
    const formatted = {
      type: "object" as const,
      properties: {
        model: {
          type: "string" as const,
          format: "model-ref" as const,
          title: "Model",
          description: "Choose a model.",
          default: "",
        },
      },
      required: [],
      additionalProperties: false as const,
    };
    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: formatted,
        target: { type: "pi-settings", key: "example" },
      },
    }).success).toBe(true);
    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: {
          ...formatted,
          properties: { model: { ...formatted.properties.model, format: "plugin-widget" } },
        },
        target: { type: "pi-settings", key: "example" },
      },
    }).success).toBe(false);

    const splitModelRef = {
      ...formatted,
      properties: {
        modelProvider: {
          ...formatted.properties.model,
          modelIdProperty: "modelId",
        },
        modelId: {
          type: "string" as const,
          title: "Model ID",
          description: "Stored model ID.",
          default: "",
        },
      },
    };
    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: splitModelRef,
        target: { type: "pi-settings", key: "example" },
      },
    }).success).toBe(true);
    expect(pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: {
          ...splitModelRef,
          properties: {
            ...splitModelRef.properties,
            modelProvider: {
              ...splitModelRef.properties.modelProvider,
              modelIdProperty: "missing",
            },
          },
        },
        target: { type: "pi-settings", key: "example" },
      },
    }).success).toBe(false);

    const pairedEffort = (effortEnum: string[]) => pluginDefinitionSchema.safeParse({
      ...basePlugin,
      configuration: {
        schema: {
          ...formatted,
          properties: {
            model: { ...formatted.properties.model, thinkingProperty: "effort" },
            effort: {
              type: "string",
              title: "Effort",
              description: "Choose an effort.",
              default: effortEnum[0],
              enum: effortEnum,
            },
          },
        },
        target: { type: "pi-settings", key: "example" },
      },
    }).success;
    expect(pairedEffort(["inherit", "low", "high"])).toBe(true);
    expect(pairedEffort(["fast", "slow"])).toBe(false);
  });

  it("identifies settings targets so two plugins never share one, ignoring case in file paths", () => {
    const withTarget = (id: string, target: NonNullable<PluginDefinition["configuration"]>["target"]): PluginDefinition => ({
      ...basePlugin,
      id,
      configuration: { schema: settingSchema, ...(target ? { target } : {}) },
    });
    expect(configurationTargetId(withTarget("first", { type: "pi-settings", key: "shared" })))
      .toBe(configurationTargetId(withTarget("second", { type: "pi-settings", key: "shared" })));
    expect(configurationTargetId(withTarget("first", { type: "custom-json", path: "extensions/example/Config.json" })))
      .toBe(configurationTargetId(withTarget("second", { type: "custom-json", path: "extensions/example/config.json" })));
    expect(configurationTargetId(withTarget("form-only", undefined))).toBeUndefined();
  });
});
