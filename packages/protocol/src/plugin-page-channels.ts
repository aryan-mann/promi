import { z } from "zod";

export const PLUGIN_PAGE_CHANNEL_NAMESPACE = "/plugin-page-channels";
export const PLUGIN_PAGE_CHANNEL_MAX_BYTES = 16 * 1024;
export const PLUGIN_PAGE_CHANNEL_TIMEOUT_MS = 30_000;
export const PLUGIN_PAGE_CHANNEL_MAX_OPEN = 8;

export const pluginPageChannelNameSchema = z.string().max(64).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u);
export const pluginPageChannelDirectionSchema = z.enum(["receive", "duplex"]);
export type PluginPageChannelDirection = z.infer<typeof pluginPageChannelDirectionSchema>;
export const pluginPageChannelDeclarationSchema = z.object({
  name: pluginPageChannelNameSchema,
  direction: pluginPageChannelDirectionSchema,
}).strict();
export type PluginPageChannelDeclaration = z.infer<typeof pluginPageChannelDeclarationSchema>;

// Check shape depth/work before the recursive JSON schema; a hostile frame can send cycles over a port.
function boundedJson(value: unknown): unknown {
  const queue = [{ value, depth: 0 }];
  for (let i = 0; i < queue.length; i += 1) {
    const cell = queue[i];
    if (!cell || cell.depth > 8 || typeof cell.value === "string" && cell.value.length > 4096) return undefined;
    if (cell.value !== null && typeof cell.value === "object") {
      if (Array.isArray(cell.value) && queue.length + cell.value.length > 256) return undefined;
      const children = Object.values(cell.value);
      if (queue.length + children.length > 256) return undefined;
      for (const child of children) queue.push({ value: child, depth: cell.depth + 1 });
    }
  }
  return value;
}
export const pluginPageChannelArgsSchema = z.preprocess(boundedJson,
  z.json().refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 4096, "Channel arguments are too large"));
export const pluginPageChannelIdSchema = z.object({ channelId: z.uuid() }).strict();
export const pluginPageChannelOpenSchema = pluginPageChannelIdSchema.extend({
  sessionId: z.string().min(1).max(256),
  accessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  name: pluginPageChannelNameSchema,
  args: pluginPageChannelArgsSchema,
});
export const pluginPageChannelBytesSchema = z.union([z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)])
  .refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= PLUGIN_PAGE_CHANNEL_MAX_BYTES, "Invalid channel frame length")
  .transform(bytes => bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
export const pluginPageChannelFrameSchema = pluginPageChannelIdSchema.extend({ bytes: pluginPageChannelBytesSchema });
export const pluginPageChannelResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(128) }).strict(),
]);
export const pluginPageChannelOpenResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), direction: pluginPageChannelDirectionSchema }).strict(),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(128) }).strict(),
]);
export type PluginPageChannelOpen = z.infer<typeof pluginPageChannelOpenSchema>;
export type PluginPageChannelResult = z.infer<typeof pluginPageChannelResultSchema>;

export const pluginPageChannelNonceSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const pluginPageChannelPortOpenSchema = z.object({
  documentNonce: pluginPageChannelNonceSchema,
  type: z.literal("promi:channels.open"), name: pluginPageChannelNameSchema, args: pluginPageChannelArgsSchema,
}).strict();
export const pluginPageChannelPortMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("data"), bytes: pluginPageChannelBytesSchema }).strict(),
  z.object({ type: z.literal("consumed") }).strict(),
  z.object({ type: z.literal("close") }).strict(),
]);
