import { z } from "zod";

/** Redacted human-consent state; arguments, provider credentials and private policy input never cross this boundary. */
export const conversationPermissionSchema = z.object({
  id: z.string().min(1).max(256),
  tool: z.string().min(1).max(256),
  summary: z.string().min(1).max(500),
  expiresAt: z.number().int().nonnegative(),
  status: z.enum(["pending", "allow", "deny", "expired", "cancelled"]),
}).strict();
export const conversationPermissionsSchema = z.array(conversationPermissionSchema).max(1000);
export const conversationPermissionDecisionSchema = z.object({
  id: z.string().min(1).max(256), decision: z.enum(["allow", "deny"]),
}).strict();
export type ConversationPermission = z.infer<typeof conversationPermissionSchema>;
