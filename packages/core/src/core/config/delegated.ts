import { createHash } from "node:crypto";
import { z } from "zod";
import type { ConfigReadOperation } from "./registry.js";

/** Delegates expose their public snapshot, never the underlying owner's private state. */
export function snapshotReads(outputSchema: z.ZodType): { get: ConfigReadOperation } {
  return { get: {
    description: "Read the current value", inputSchema: z.object({}).strict(), outputSchema,
    run: ({ value }) => value,
  } };
}

/** Stable bounded revision for targeted resources whose owner has no monotonic revision column. */
export function configValueRevision(value: unknown): number {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest()
    .readUIntBE(0, 6);
}
