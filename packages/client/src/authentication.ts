import { passwordRequiredResponseSchema } from "@promi/protocol";

export class PasswordRequiredError extends Error {
  constructor() {
    super("password_required");
    this.name = "PasswordRequiredError";
  }
}

const listeners = new Set<() => void>();

export function onPasswordRequired(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Observe a response without consuming its body or replaying the request. */
export async function checkPasswordResponse(response: Response): Promise<void> {
  if (response.status !== 401) return;
  const body: unknown = await response.clone().json().catch(() => undefined);
  if (!passwordRequiredResponseSchema.safeParse(body).success) return;
  for (const listener of listeners) listener();
  throw new PasswordRequiredError();
}
