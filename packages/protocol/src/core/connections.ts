import { z } from "zod";

export const mcpSignInRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("submit"), id: z.uuid(), redirectUrl: z.string().min(1).max(16_384) }).strict(),
  z.object({ action: z.literal("cancel"), id: z.uuid() }).strict(),
]);
export type McpSignInRequest = z.infer<typeof mcpSignInRequestSchema>;
export const mcpSignInCardRequestSchema = z.object({ cardId: z.uuid(), request: mcpSignInRequestSchema }).strict();
export const mcpSignInResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending"), id: z.uuid(), authorizationUrl: z.url({ protocol: /^https?$/ }).max(16_384) }).strict(),
  z.object({ status: z.literal("finished") }).strict(),
]);
export type McpSignInResult = z.infer<typeof mcpSignInResultSchema>;
/** Turn a plugin's MCP server on or off. */
export const mcpServerEnabledRequestSchema = z.object({
  enabled: z.boolean(), revision: z.uuid().optional(), background: z.boolean().optional(),
}).strict();
export const mcpEnabledResultSchema = z.object({ enabled: z.boolean() }).strict();
export const mcpReconnectRequestSchema = z.object({ revision: z.uuid() }).strict();
export const mcpReconnectResultSchema = z.object({ accepted: z.literal(true) }).strict();
export type McpServerEnabledRequest = z.infer<typeof mcpServerEnabledRequestSchema>;
