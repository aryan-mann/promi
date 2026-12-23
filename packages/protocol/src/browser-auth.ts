import { z } from "zod";

/** Only the browser host's expired login, never an upstream provider's 401. */
export const passwordRequiredResponseSchema = z.object({ error: z.literal("password_required") });
