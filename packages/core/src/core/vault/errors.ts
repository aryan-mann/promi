export type VaultErrorCode =
  | "INVALID_INPUT" | "NOT_CONFIGURED" | "ALREADY_CONFIGURED" | "LOCKED"
  | "STALE_EPOCH" | "STALE_REVISION" | "NOT_FOUND" | "ALREADY_EXISTS" | "UNBOUND"
  | "LIMIT_EXCEEDED" | "INVALID_PASSWORD" | "INVALID_IDENTITY" | "CORRUPT"
  | "UNSUPPORTED_VERSION" | "UNSAFE_PATH" | "IO" | "CRYPTO"
  | "ENROLLMENT_EXPIRED" | "CLOSED" | "USE_FAILED" | "ABORTED";

/** Deliberately carries no cause, input, path, or upstream diagnostic. */
export class VaultError extends Error {
  constructor(readonly code: VaultErrorCode) {
    super(code);
    this.name = "VaultError";
  }
}

export function safeError(error: unknown, fallback: VaultErrorCode): VaultError {
  return error instanceof VaultError ? error : new VaultError(fallback);
}
