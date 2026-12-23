import { z } from "zod";

// Plain-Node host mirror; parity is covered by transport tests.
export const tailscaleSharingStatusSchema = z.object({
  supported: z.boolean(), revision: z.string().min(1).max(128), enabled: z.boolean(),
  allowedLogin: z.string().max(254), origin: z.string().url().max(2048).nullable(),
  state: z.enum(["off", "on", "error"]), message: z.string().max(1024).nullable(),
}).strict();
export const tailscaleSharingUpdateSchema = z.object({
  revision: z.string().min(1).max(128), enabled: z.boolean(), allowedLogin: z.string().max(254),
}).strict();
