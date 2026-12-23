import { productConfigSchema } from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

const storedSchema = z.object({
  value: productConfigSchema.shape.timezone,
}).strict();
const outputSchema = storedSchema;
const setInputSchema = z.object({
  value: productConfigSchema.shape.timezone.unwrap(),
}).strict();

export const timezoneConfig = defineConfig({
  key: "core.timezone",
  toolAccess: "update",
  appUpdate: ({ timezone, initializeTimezone }) => {
    if (timezone !== undefined) return { operation: "set", input: { value: timezone } };
    if (initializeTimezone !== undefined) return { operation: "initialize", input: { value: initializeTimezone } };
  },
  title: "Timezone",
  description: "The timezone used for schedules and date-sensitive settings",
  keywords: ["time", "schedule", "automation", "iana"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: {},
  reads: {
    get: {
      description: "Read the configured timezone",
      inputSchema: z.object({}).strict(),
      outputSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {
    set: {
      description: "Set the timezone",
      inputSchema: setInputSchema,
      prepare: ({ value }, input) => {
        const current = storedSchema.parse(value);
        const update = setInputSchema.parse(input);
        return {
          value: { value: update.value },
          confirmation: {
            title: "Change timezone?",
            message: `Use ${update.value} for schedules and date-sensitive settings?`,
            severity: "normal",
          },
          effects: current.value === update.value ? [] : ["reload-extensions"],
        };
      },
    },
    initialize: {
      description: "Set the timezone only when none has been configured",
      inputSchema: setInputSchema,
      prepare: ({ value }, input) => {
        const current = storedSchema.parse(value);
        const update = setInputSchema.parse(input);
        return { value: current.value ? current : { value: update.value } };
      },
    },
  },
});
