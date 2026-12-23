import {
  SandboxRuntimeConfigSchema,
  type SandboxRuntimeConfig,
} from "@anthropic-ai/sandbox-runtime";
import { z } from "zod";

import { credentialRouteSchema } from "../config/entries/credential-routes.js";

// Sandbox Runtime currently exports a Zod 3 schema while Promi's protocol uses Zod 4. Parse at
// that version boundary and return the upstream schema's exact output without normalization or
// substitution in Promi.
const sandboxRuntimeConfigWireSchema = z.unknown().transform<SandboxRuntimeConfig>((value, context) => {
  const parsed = SandboxRuntimeConfigSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  context.addIssue({
    code: "custom",
    message: parsed.error.issues.map((issue) => issue.message).join("; ").slice(0, 1_000),
  });
  return z.NEVER;
});

export const bashWorkerMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("run"),
      invocationId: z.string().min(1).max(256),
      spawn: z
        .object({
          command: z.string(),
          cwd: z.string().min(1),
          env: z.record(z.string(), z.string()),
        })
        .strict(),
      timeout: z.number().positive().optional(),
      restrictNetwork: z.literal(true).optional(),
      sandbox: sandboxRuntimeConfigWireSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data"),
      invocationId: z.string().min(1).max(256),
      dataBase64: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("exit"),
      invocationId: z.string().min(1).max(256),
      exitCode: z.number().int().nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      invocationId: z.string().min(1).max(256),
      phase: z.enum(["validate", "initialize", "wrap", "execute", "reset"]),
      message: z.string().max(4_000),
    })
    .strict(),
]);

/** Secret-bearing payload sent only through the worker's inherited private pipe, never IPC. */
export const bashWorkerCredentialsSchema = z.object({
  githubToken: z.string().min(1).max(64 * 1024).optional(),
  routes: z.array(credentialRouteSchema.extend({
    value: z.string().min(1).max(64 * 1024),
  })).max(100),
}).strict();
export type BashWorkerCredentials = z.infer<typeof bashWorkerCredentialsSchema>;

export type BashWorkerMessage = z.infer<typeof bashWorkerMessageSchema>;
export type BashWorkerRunMessage = Extract<BashWorkerMessage, { type: "run" }>;
export type BashWorkerEvent = Exclude<BashWorkerMessage, { type: "run" }>;
