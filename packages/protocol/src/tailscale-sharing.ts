import { z } from "zod";

/** Host-owned access settings, independent of any agent runtime. */
export const tailscaleSharingStatusSchema = z.object({
  supported: z.boolean(),
  revision: z.string().min(1).max(128),
  enabled: z.boolean(),
  allowedLogin: z.string().max(254),
  origin: z.string().url().max(2048).nullable(),
  state: z.enum(["off", "on", "error"]),
  message: z.string().max(1024).nullable(),
}).strict();
export const tailscaleSharingUpdateSchema = z.object({
  revision: z.string().min(1).max(128),
  enabled: z.boolean(),
  allowedLogin: z.string().max(254),
}).strict();
export type TailscaleSharingStatus = z.infer<typeof tailscaleSharingStatusSchema>;
export type TailscaleSharingUpdate = z.infer<typeof tailscaleSharingUpdateSchema>;

/** Desktop settings are local-only. The password never appears in status. */
export const desktopSharingStatusSchema = tailscaleSharingStatusSchema.extend({
  httpsPort: z.number().int().min(1).max(65535),
});
export const desktopSharingCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({
    action: z.literal("enable"), revision: z.uuid(), httpsPort: z.number().int().min(1).max(65535),
    password: z.string().max(256).refine(value => value.trim().length >= 12),
  }).strict(),
  z.object({ action: z.literal("disable"), revision: z.uuid() }).strict(),
]);
export type DesktopSharingStatus = z.infer<typeof desktopSharingStatusSchema>;
export type DesktopSharingCommand = z.infer<typeof desktopSharingCommandSchema>;
