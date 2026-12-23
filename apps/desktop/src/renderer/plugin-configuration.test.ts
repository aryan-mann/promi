import { pluginConfigurationSchema } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  modelEffortSelection,
  modelRefConfigurationUpdate,
  modelRefSelection,
  visiblePluginConfigurationEntries,
} from "./plugin-configuration.js";

const schema = pluginConfigurationSchema.parse({
  type: "object",
  properties: {
    modelProvider: {
      type: "string",
      format: "model-ref",
      modelIdProperty: "modelId",
      title: "Model",
      description: "Choose a model.",
      default: "",
    },
    modelId: {
      type: "string",
      title: "Model ID",
      description: "Stored model ID.",
      default: "",
    },
    effort: {
      type: "string",
      title: "Effort",
      description: "Choose an effort.",
      default: "low",
      enum: ["low", "high"],
    },
  },
  required: [],
  additionalProperties: false,
});

describe("model-ref plugin settings with a paired effort", () => {
  const paired = pluginConfigurationSchema.parse({
    type: "object",
    properties: {
      model: {
        type: "string",
        format: "model-ref",
        thinkingProperty: "thinking",
        title: "Model",
        description: "Choose a model and effort.",
        default: "",
      },
      thinking: {
        type: "string",
        title: "Effort",
        description: "Choose an effort.",
        default: "inherit",
        enum: ["inherit", "low", "high"],
      },
    },
    required: [],
    additionalProperties: false,
  });

  it("shows the effort inside the model picker instead of as its own field", () => {
    expect(visiblePluginConfigurationEntries(paired).map(([settingId]) => settingId)).toEqual(["model"]);
    const property = paired.properties.model;
    if (property?.type !== "string") throw new Error("Expected a string model setting");
    expect(modelEffortSelection(property, paired, {})).toEqual({
      settingId: "thinking",
      value: "inherit",
      allowed: ["inherit", "low", "high"],
    });
    expect(modelEffortSelection(property, paired, { thinking: "high" })?.value).toBe("high");
    const unpaired = schema.properties.modelProvider;
    if (unpaired?.type !== "string") throw new Error("Expected a string model setting");
    expect(modelEffortSelection(unpaired, schema, {})).toBeUndefined();
  });
});

describe("split model-ref plugin settings", () => {
  it("renders one logical field while preserving split stored values", () => {
    expect(visiblePluginConfigurationEntries(schema).map(([settingId]) => settingId)).toEqual([
      "modelProvider",
      "effort",
    ]);
    const property = schema.properties.modelProvider;
    if (property?.type !== "string") throw new Error("Expected a string model setting");

    expect(modelRefSelection("modelProvider", property, schema, {
      modelProvider: "openai-codex",
      modelId: "gpt-5.6-luna",
    })).toEqual({ value: "openai-codex/gpt-5.6-luna", defaultValue: "" });
    expect(modelRefConfigurationUpdate(
      "modelProvider",
      property,
      "anthropic/claude-opus-4-1",
    )).toEqual({
      modelProvider: "anthropic",
      modelId: "claude-opus-4-1",
    });
  });
});
