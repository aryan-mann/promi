import {
  compactionModelSettingsSchema,
  compactionModelSettingsUpdateSchema,
  DEFAULT_COMPACTION_MODEL_SETTINGS,
  type CompactionThinking,
} from "@promi/protocol";
import { z } from "zod";

import { assertEnabledModel } from "./models.js";
import { defineConfig } from "../registry.js";

const storedSchema = compactionModelSettingsSchema;
const updateSchema = compactionModelSettingsUpdateSchema;

/**
 * The model that writes chat summaries when a long conversation is compacted. An empty model keeps
 * Pi's default, which summarizes with each chat's own model.
 */
export const compactionConfig = defineConfig({
  key: "core.compaction",
  toolAccess: "update",
  appUpdate: ({ compaction }) => compaction && { operation: "set", input: compaction },
  title: "Compaction model",
  description:
    "Model and effort that write chat summaries when a long conversation is compacted; empty uses each chat's own model. Guide: promi://configs/compaction.md",
  keywords: ["compaction", "compact", "summary", "summaries", "context", "model", "thinking", "effort"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: { ...DEFAULT_COMPACTION_MODEL_SETTINGS },
  validateChange: ({ value, runtime }, next) => {
    const { model } = storedSchema.parse(next);
    if (model && model !== storedSchema.parse(value).model) assertEnabledModel(model, runtime);
  },
  reads: {
    get: {
      description: "Read the compaction model and effort",
      inputSchema: z.object({}).strict(),
      outputSchema: storedSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {
    set: {
      description:
        "Choose an enabled provider/model for compaction summaries, or \"\" to use each chat's own model, and optionally its effort (\"inherit\" uses the chat's effort)",
      inputSchema: updateSchema,
      prepare: ({ value }, input) => {
        const next = storedSchema.parse({ ...storedSchema.parse(value), ...updateSchema.parse(input) });
        return {
          value: next,
          confirmation: {
            title: "Change the compaction model?",
            message: next.model
              ? `Write chat summaries with ${next.model} (${thinkingLabel(next.thinking)}). If it can't be used, chats fall back to their own model.`
              : "Write chat summaries with each chat's own model.",
            severity: "normal",
          },
        };
      },
    },
  },
});

function thinkingLabel(thinking: CompactionThinking): string {
  return thinking === "inherit" ? "the chat's effort" : `${thinking} effort`;
}
