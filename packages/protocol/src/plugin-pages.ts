import { z } from "zod";
import { pluginPageChannelDeclarationSchema, pluginPageChannelNonceSchema } from "./plugin-page-channels.js";
import { canvasTextFileContentSchema } from "./core.js";

/** Supported page capabilities, never arbitrary iframe/CSP strings. Network and app-origin access stay denied. */
export const pluginPageCapabilitySchema = z.enum(["scripts", "file.read", "file.save", "downloads", "tools.call", "channels"]);
export type PluginPageCapability = z.infer<typeof pluginPageCapabilitySchema>;
/** A tool name a page may call; the same shape Pi accepts for registered tools. */
export const pluginPageToolNameSchema = z.string().min(1).max(128).regex(/^[A-Za-z_][A-Za-z0-9_.:-]*$/);
export const pluginPagePermissionsSchema = z.object({
  capabilities: z.array(pluginPageCapabilitySchema).max(6).refine((items) => new Set(items).size === items.length, "Duplicate capability")
    .refine((items) => !items.includes("file.save") || items.includes("file.read"), "file.save requires file.read")
    .refine((items) => !items.includes("tools.call") || items.includes("scripts"), "tools.call requires scripts"),
  /** Optional limit for `tools.call`. Omitted means every tool this chat can use. */
  tools: z.array(pluginPageToolNameSchema).min(1).max(64).refine((items) => new Set(items).size === items.length, "Duplicate tool").optional(),
  channels: z.array(pluginPageChannelDeclarationSchema).min(1).max(16).refine((items) => new Set(items.map(item => item.name)).size === items.length, "Duplicate channel name").optional(),
  reason: z.string().min(1).max(500),
}).strict().refine((value) => value.tools === undefined || value.capabilities.includes("tools.call"), "tools requires the tools.call capability")
  .refine((value) => value.capabilities.includes("channels") === (value.channels !== undefined)
    && (!value.channels || value.capabilities.includes("scripts")), "Channel access requires scripts and a channel allowlist");
export type PluginPagePermissions = z.infer<typeof pluginPagePermissionsSchema>;
export const pluginPagePermissionSchema = z.object({
  plugin: z.string().min(1).max(128),
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(60),
  source: z.string().min(1).max(4096),
  fingerprint: z.string().regex(/^[a-f\d]{64}$/),
  permissions: pluginPagePermissionsSchema,
  remembered: z.boolean(),
  revocation: z.number().int().nonnegative(),
}).strict();
export type PluginPagePermission = z.infer<typeof pluginPagePermissionSchema>;
export const pluginPageApprovalSchema = pluginPagePermissionSchema.omit({ remembered: true, revocation: true }).extend({ approvedAt: z.string().datetime() });
export type PluginPageApproval = z.infer<typeof pluginPageApprovalSchema>;
export const pluginPageApprovalsSchema = z.object({ approvals: z.array(pluginPageApprovalSchema).max(256) }).strict();
export const pluginPageOpenSchema = z.object({
  fingerprint: pluginPagePermissionSchema.shape.fingerprint,
  /** Omitted only when using an existing remembered approval. */
  decision: z.enum(["once", "remember"]).optional(),
  /** File viewers use the human-selected path. Panels resolve their own fixed binding. */
  path: z.string().min(1).max(4096).optional(),
}).strict();
export type PluginPageOpen = z.infer<typeof pluginPageOpenSchema>;
export const pluginPageOpenedSchema = z.object({
  path: z.string().regex(/^\/app\/sessions\/[^/]+\/plugin-pages\/[A-Za-z0-9_-]{43}$/),
  accessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  revocation: z.number().int().nonnegative(),
  channelNonce: pluginPageChannelNonceSchema.optional(),
  capabilities: z.array(pluginPageCapabilitySchema).max(6),
  fingerprint: pluginPagePermissionSchema.shape.fingerprint,
}).strict();
export type PluginPageOpened = z.infer<typeof pluginPageOpenedSchema>;
export const pluginPageAccessSchema = z.object({ accessToken: pluginPageOpenedSchema.shape.accessToken }).strict();
export const pluginPageSaveSchema = pluginPageAccessSchema.extend({
  content: z.string().max(1024 * 1024),
  revision: z.string().regex(/^[a-f\d]{64}$/),
});

/** Most calls one `window.tools.call()` may batch; they run in order. */
export const PLUGIN_PAGE_MAX_TOOL_CALLS = 16;
/** Most UTF-8 text returned for one call; longer text is cut and marked truncated. */
export const PLUGIN_PAGE_MAX_TOOL_TEXT = 256 * 1024;
export const pluginPageToolCallSchema = z.object({
  name: pluginPageToolNameSchema,
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict();
export type PluginPageToolCall = z.infer<typeof pluginPageToolCallSchema>;
export const pluginPageToolCallsSchema = pluginPageAccessSchema.extend({
  calls: z.array(pluginPageToolCallSchema).min(1).max(PLUGIN_PAGE_MAX_TOOL_CALLS),
});
export const pluginPageToolResultSchema = z.object({
  name: pluginPageToolNameSchema,
  isError: z.boolean(),
  /** The tool's text content joined with newlines; images are omitted. */
  text: z.string(),
  truncated: z.boolean(),
  structuredContent: z.unknown().optional(),
}).strict();
export type PluginPageToolResult = z.infer<typeof pluginPageToolResultSchema>;
export const pluginPageToolResultsSchema = z.object({ results: z.array(pluginPageToolResultSchema).max(PLUGIN_PAGE_MAX_TOOL_CALLS) }).strict();
export type PluginPageToolResults = z.infer<typeof pluginPageToolResultsSchema>;

export const pluginPageFileSchema = z.union([canvasTextFileContentSchema, z.object({ absent: z.literal(true), path: z.string(), name: z.string() }).strict()]);
export type PluginPageFile = z.infer<typeof pluginPageFileSchema>;
