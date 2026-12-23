import { z } from "zod";

// Plain-Node host mirror of protocol/pwa-identity.ts; parity is tested at the wire boundary.
export const pwaIdentitySchema = z.object({
  name: z.string().trim().min(1).max(64).regex(/^[^\u0000-\u001f\u007f]+$/),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toLowerCase()),
  iconColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toLowerCase()).nullable(),
  loginBackgroundUrl: z.string().trim().max(2048).refine((value) => {
    if (/^\/__promi\/pwa\/login-image\/[a-f0-9]{64}$/.test(value)) return true;
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  }, "Use an HTTP or HTTPS image URL without embedded credentials.").nullable().default(null),
}).strict();
/** Public login presentation only; saving still requires authentication. */
export const pwaLoginAppearanceSchema = pwaIdentitySchema.pick({ loginBackgroundUrl: true });

export const pwaIdentityStateSchema = z.object({
  identity: pwaIdentitySchema,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  configured: z.boolean(),
}).strict();
export const pwaIdentityUpdateSchema = z.object({
  identity: pwaIdentitySchema,
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
