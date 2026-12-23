import { productConfigSchema, modelSelectorSettingsSchema, modelSelectorSettingsUpdateSchema } from "@promi/protocol";
import { z } from "zod";
import { defineConfig } from "../registry.js";

export const modelSelectorConfig = defineConfig({
  key: "core.model_selector",
  toolAccess: "update",
  appUpdate: ({ modelSelector }) => modelSelector && { operation: "set", input: modelSelector },
  title: "Model Selector",
  description: "Optional composer slider over your ordered model-and-effort pairs. First rank is full/right. Never changes a chat's selection when configured. Guide: promi://configs/model-selector.md",
  keywords: ["model", "selector", "slider", "rank", "preset", "effort"],
  schemaVersion: 1,
  storedSchema: modelSelectorSettingsSchema,
  defaultValue: productConfigSchema.shape.modelSelector.parse(undefined),
  reads: {
    get: {
      description: "Read the toggle and ordered model-and-effort pairs",
      inputSchema: z.object({}).strict(),
      outputSchema: modelSelectorSettingsSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {
    set: {
      description: "Change the toggle or replace the user-authored ordered pairs; retain unavailable pairs for repair, without selecting a model or changing any chat",
      inputSchema: modelSelectorSettingsUpdateSchema,
      prepare: ({ value, revision }, input) => {
        const { expectedRevision, ...update } = modelSelectorSettingsUpdateSchema.parse(input);
        if (expectedRevision !== undefined && expectedRevision !== revision) {
          throw new Error("Model Selector changed in another window. Review the latest list and try again.");
        }
        const next = modelSelectorSettingsSchema.parse({
          ...modelSelectorSettingsSchema.parse(value), ...update,
        });
        return {
          value: next,
          confirmation: {
            title: "Change Model Selector?",
            message: `${next.enabled ? "Enable" : "Disable"} the composer slider with ${next.pairs.length} ranked pairs. Rank 1 is at the right. Existing chat selections stay unchanged.`,
            severity: "normal",
          },
        };
      },
    },
  },
});
