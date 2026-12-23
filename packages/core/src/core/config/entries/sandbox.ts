import { productConfigSchema, productConfigUpdateSchema } from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

const storedSchema = productConfigSchema.shape.sandbox;
const publicSchema = storedSchema.extend({
  githubTokenAvailable: z.boolean(),
});
const updateSchema = productConfigUpdateSchema.shape.sandbox.unwrap().refine(
  (input) => input.enabled !== undefined || input.passGithubToken !== undefined,
  "At least one sandbox setting is required",
);

/**
 * Stored in config.json under `core.sandbox`. Only the host can change it; the settings tool
 * exposes policy and judge operations separately through `core.security`.
 */
export const sandboxConfig = defineConfig({
  key: "core.sandbox",
  toolAccess: "internal",
  appUpdate: ({ sandbox }, current) => sandbox && {
    operation: "update",
    // Mixed app patches can reapply the current policy with {} (revision + refresh).
    input: sandbox.enabled === undefined && sandbox.passGithubToken === undefined ? current() : sandbox,
  },
  title: "Sandbox",
  description: "Filesystem isolation and protected credentials for Bash commands; guide: promi://configs/sandbox.md",
  keywords: ["bash", "security", "github", "token", "credential", "filesystem"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: storedSchema.parse({ passGithubToken: false }),
  reads: {
    get: {
      description: "Read sandbox settings and GitHub credential availability",
      inputSchema: z.object({}).strict(),
      outputSchema: publicSchema,
      run: ({ value, runtime }) => ({
        ...storedSchema.parse(value),
        githubTokenAvailable: runtime.environmentAvailable("GH_TOKEN"),
      }),
    },
  },
  mutations: {
    update: {
      description: "Enable or disable sandboxing and protected GitHub authentication",
      inputSchema: updateSchema,
      prepare: ({ value }, input) => {
        const current = storedSchema.parse(value);
        const update = updateSchema.parse(input);
        const next = storedSchema.parse({ ...current, ...update });
        const changes = [
          ...(update.enabled === undefined
            ? []
            : [
                update.enabled
                  ? "Future Bash commands will be limited to trusted folders and protected host capabilities."
                  : "Bash commands will run with your account’s filesystem and network access, real home directory, and inherited environment (including credentials). Trusted folder limits and protected credential routing will not apply to Bash.",
              ]),
          ...(update.passGithubToken === undefined
            ? []
            : [
                update.passGithubToken
                  ? "GitHub authentication will be injected automatically into approved HTTPS requests without exposing the real credential to commands."
                  : "Future Bash commands will no longer receive protected GitHub authentication.",
              ]),
        ];
        return {
          value: next,
          confirmation: {
            title: update.enabled === undefined
              ? update.passGithubToken
                ? "Proxy GitHub authentication?"
                : "Stop proxying GitHub authentication?"
              : update.passGithubToken === undefined
                ? update.enabled
                  ? "Turn on Bash protection?"
                  : "Run Bash without protection?"
                : "Change Bash security settings?",
            message: changes.join("\n\n"),
            severity: "security",
          },
          effects: ["abort-bash", "refresh-credentials"],
        };
      },
    },
  },
});
