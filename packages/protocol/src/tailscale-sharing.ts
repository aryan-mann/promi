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
  passkeys: z.array(z.object({
    tag: z.string().regex(/^[a-f0-9]{16}$/), site: z.string().max(253), current: z.boolean(),
    created: z.number().int().positive().nullable(),
  }).strict()).max(16),
  passkeysUnreadable: z.boolean(),
  enrolling: z.boolean(),
  passwordEnabled: z.boolean(),
  httpsPort: z.number().int().min(1).max(65535),
});
export const desktopSharingCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({
    action: z.literal("enable"), revision: z.uuid(), httpsPort: z.number().int().min(1).max(65535),
    password: z.string().max(256).refine(value => value.trim().length >= 12).optional(),
  }).strict(),
  z.object({ action: z.literal("passkeyStatus"), revision: z.uuid() }).strict(),
  z.object({ action: z.literal("createPasskey"), revision: z.uuid() }).strict(),
  z.object({ action: z.literal("removePasskey"), revision: z.uuid(), tag: z.string().regex(/^[a-f0-9]{16}$/) }).strict(),
  z.object({ action: z.literal("cancelEnrollment"), revision: z.uuid() }).strict(),
  z.object({ action: z.literal("pair"), revision: z.uuid() }).strict(),
  z.object({ action: z.literal("resetPasskeys"), revision: z.uuid() }).strict(),
  z.object({ action: z.literal("disable"), revision: z.uuid() }).strict(),
]);
export type DesktopSharingStatus = z.infer<typeof desktopSharingStatusSchema>;
export type DesktopSharingCommand = z.infer<typeof desktopSharingCommandSchema>;
