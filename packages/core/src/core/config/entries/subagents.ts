import { z } from "zod";

import { subagentsSettingsUpdateSchema, subagentsSettingsSchema, type SubagentsSettings } from "@promi/protocol";

import { assertEnabledModel } from "./models.js";
import { defineConfig } from "../registry.js";

export {
  SUBAGENT_CHILD_TOOLS, subagentThinkingSchema, subagentTypeSchema, subagentsSettingsSchema,
  type SubagentType, type SubagentsSettings,
} from "@promi/protocol";
const putSchema = z.object({ type: subagentsSettingsUpdateSchema.options[0].shape.put }).strict();
const removeSchema = z.object({ name: subagentsSettingsUpdateSchema.options[1].shape.remove }).strict();
const readTools = ["read", "ls", "grep_files", "find_files", "file_info"] as const;
export const DEFAULT_SUBAGENT_TYPES: SubagentsSettings = {
  types: [
    {
      name: "scout", enabled: true,
      description: "Investigate files read-only (search, read, summarize) without filling this chat's context. Give it one folder or let it use this chat's.",
      instructions: "You are a read-only Scout. Investigate only the delegated task with your read and search tools. Return concise findings with exact paths and line references. You cannot write files or run commands; do not claim to.",
      model: "inherit", thinking: "medium", tools: [...readTools],
      folders: "read", workspace: "optional", exclusiveWorkspace: false,
    },
    {
      name: "worker", enabled: true,
      description: "Complete a bounded file task in its own writable folder (created if missing), without Bash or network tools. Name the folder with workspace.",
      instructions: "You are a focused Worker. Complete only the delegated task inside your working folder and any extra folders you were given. You have no shell, dialogs or child agents. Return a concise result and the paths you changed.",
      model: "inherit", thinking: "medium", tools: [...readTools, "write", "edit"],
      folders: "read-write", workspace: "required", exclusiveWorkspace: true,
    },
  ],
};

/** Subagent types: presets the model picks by name, so a launch only says what to do and where. */
export const subagentsConfig = defineConfig({
  key: "core.subagents",
  toolAccess: "update",
  appUpdate: ({ subagents }) => {
    if (!subagents) return;
    return "put" in subagents
      ? { operation: "put", input: { type: subagents.put } }
      : { operation: "remove", input: { name: subagents.remove } };
  },
  title: "Subagent types",
  description:
    "Presets for background subagents: instructions, model and effort, tools and folder access. Chats start them with the subagents tool by name.",
  keywords: ["subagent", "subagents", "agent", "agents", "scout", "worker", "delegate", "child", "type", "preset"],
  schemaVersion: 2,
  storedSchema: subagentsSettingsSchema,
  defaultValue: structuredClone(DEFAULT_SUBAGENT_TYPES),
  validateChange: ({ value, runtime }, next) => {
    const before = new Map(subagentsSettingsSchema.parse(value).types.map(type => [type.name, type.model]));
    for (const type of subagentsSettingsSchema.parse(next).types) {
      if (type.model !== "inherit" && before.get(type.name) !== type.model) assertEnabledModel(type.model, runtime);
    }
  },
  reads: {
    get: {
      description: "Read every subagent type",
      inputSchema: z.object({}).strict(),
      outputSchema: subagentsSettingsSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {
    put: {
      description: "Add a subagent type, or replace the one with the same name. Send the complete type.",
      inputSchema: putSchema,
      prepare: ({ value }, input) => {
        const current = subagentsSettingsSchema.parse(value);
        const { type } = putSchema.parse(input);
        const exists = current.types.some(old => old.name === type.name);
        const next = subagentsSettingsSchema.parse({ types: exists ? current.types.map(old => old.name === type.name ? type : old) : [...current.types, type] });
        return {
          value: next,
          confirmation: {
            title: exists ? `Change the ${type.name} subagent?` : `Add a ${type.name} subagent?`,
            message: `${type.folders === "read-write" ? "Can read and write" : "Can only read"} its folders, with ${type.tools.join(", ")}. It never gets more folder access than the chat that starts it.`,
            severity: type.folders === "read-write" ? "security" : "normal",
          },
        };
      },
    },
    remove: {
      description: "Delete a subagent type by name. Running subagents of that type finish normally.",
      inputSchema: removeSchema,
      prepare: ({ value }, input) => {
        const current = subagentsSettingsSchema.parse(value);
        const { name } = removeSchema.parse(input);
        if (!current.types.some(type => type.name === name)) throw new Error(`No subagent type named ${name}`);
        return {
          value: { types: current.types.filter(type => type.name !== name) },
          confirmation: { title: `Delete the ${name} subagent?`, message: "Chats can no longer start it. Its past results stay readable.", severity: "normal" },
        };
      },
    },
  },
});
