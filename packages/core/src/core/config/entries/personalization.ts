import { userInfoFileSchema } from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

export const personalizationSchema = userInfoFileSchema.pick({ content: true });
export type Personalization = z.infer<typeof personalizationSchema>;

/**
 * What Promi knows about the user: Markdown notes included in every chat's prompt and edited in
 * Settings → About you. Main Chat reads and replaces it through the settings tool (see
 * system/product-tools/config-owner.ts); other chats only see it in their prompt, so it is internal here.
 */
export const personalizationConfig = defineConfig({
  key: "core.personalization",
  toolAccess: "internal",
  title: "About you",
  description: "The user's own Markdown notes and standing preferences, included in every chat and shown in Settings → About you. replace writes the complete file: keep unrelated handwritten text and frontmatter exactly, and add only facts or preferences the user stated or confirmed. Confirmed findings from the user's own accounts go under a \"From your accounts\" section with their sources.",
  keywords: ["personalization", "preferences", "profile", "user info", "about me", "standing instructions"],
  schemaVersion: 1,
  storedSchema: personalizationSchema,
  defaultValue: { content: "" },
  reads: {
    get: { description: "Read the notes", inputSchema: z.object({}).strict(), outputSchema: personalizationSchema, run: ({ value }) => value },
  },
  mutations: {},
});
