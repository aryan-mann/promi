import { privateCredentialReferencesSchema } from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

/**
 * Only references live here. Grants/UUIDs remain encrypted in CredentialVault.
 * The private host selection flow, never the generic config dispatcher, owns mutations.
 */
export const privateCredentialsConfig = defineConfig({
  key: "core.private_credentials",
  toolAccess: "internal",
  title: "Private credential selections",
  description: "Non-secret Vault references for host-owned model and MCP credential slots; references do not authorize use.",
  keywords: ["vault", "credential", "model", "mcp"],
  schemaVersion: 1,
  storedSchema: privateCredentialReferencesSchema,
  defaultValue: { references: {} },
  reads: {
    get: {
      description: "Read selected references, never credential values or grants",
      inputSchema: z.object({}).strict(),
      outputSchema: privateCredentialReferencesSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {},
});
