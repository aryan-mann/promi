/** HTTP header that carries a caller's opaque identity token to a temporary tool server. */
export const TEMPORARY_TOOL_TOKEN_HEADER = "X-Promi-Token";
export const READY_TIMEOUT_MS = 30_000;
export const STOP_GRACE_MS = 5_000;
/** A call with no result and no progress for this long is abandoned. */
export const CALL_IDLE_TIMEOUT_MS = 30 * 60_000;
export const CALL_MAX_TOTAL_MS = 24 * 60 * 60_000;
export const LOG_TAIL_BYTES = 4_096;
export const MAX_GRANT_CONFIG_BYTES = 32 * 1_024;
/** Stop servers with no calls for this long; they restart transparently on next use. */
export const DEFAULT_IDLE_STOP_MS = 120 * 60_000;
export const DEFAULT_IDLE_CHECK_MS = 60_000;
