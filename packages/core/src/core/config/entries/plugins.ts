import { productConfigSchema, type ProductConfig, type ProductConfigUpdate } from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

const storedSchema = productConfigSchema.shape.plugins;

export const pluginsConfig = defineConfig({
  key: "core.plugins",
  toolAccess: "read",
  appUpdate: ({ plugins }, read) => plugins && { value: mergePluginSettings(storedSchema.parse(read()), plugins) },
  title: "Plugin preferences",
  description: "Plugin activation overrides and schema-owned settings",
  keywords: ["plugin", "extension", "integration", "enable", "disable"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: storedSchema.parse({ overrides: {} }),
  reads: {
    get: {
      description: "Read plugin activation overrides and stored settings",
      inputSchema: z.object({}).strict(),
      outputSchema: storedSchema,
      run: ({ value }) => value,
    },
  },
  // Plugin mutation remains owned by PluginManager so manifest schema validation and package
  // materialization cannot be bypassed through the generic config dispatcher.
  mutations: {},
});

/** Merge a plugin's own fields without replacing sibling fields or sibling plugins. */
export function mergePluginSettings(current: ProductConfig["plugins"], patch: NonNullable<ProductConfigUpdate["plugins"]>) {
  const configurations = { ...current.configurations };
  for (const [id, fields] of Object.entries(patch.configurations ?? {})) {
    configurations[id] = { ...configurations[id], ...fields };
  }
  return { overrides: { ...current.overrides, ...patch.overrides }, configurations };
}
