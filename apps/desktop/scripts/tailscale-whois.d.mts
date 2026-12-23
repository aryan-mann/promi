export const TAILSCALE_COMMAND_TIMEOUT_MS: number;
export const TAILSCALE_WHOIS_TTL_MS: number;
export interface TailscaleCommandResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}
/** Rejects when the binary cannot start or does not finish within `timeoutMs`. */
export function runTailscaleCommand(binary: string, args: string[], options?: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  inheritOutput?: boolean;
  timeoutMs?: number;
}): Promise<TailscaleCommandResult>;
/** Positive identities are cached for `ttlMs`; missing identities and failures are never cached. */
export function createTailscaleWhoisCache<T>(options: {
  lookup: (address: string) => Promise<T | undefined>;
  ttlMs?: number;
  now?: () => number;
}): (address: string) => Promise<T | undefined>;
