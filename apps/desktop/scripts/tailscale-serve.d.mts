export function serveOrigin(dns: string, port: number): string;
export function inspectServeRoute(config: unknown, origin: string, allowMissingRoot?: boolean): string | null;
export interface TailscaleServeStatus {
  httpsPort?: number;
  supported: true;
  /** Opaque CAS token (36 characters). */
  revision: string;
  enabled: boolean;
  /** Normalized lowercase ASCII email, at most 254 characters; empty before setup. */
  allowedLogin: string;
  /** HTTPS DNS origin, at most 267 characters. */
  origin: string | null;
  state: "off" | "on" | "error";
  /** Fixed actionable diagnostic, never CLI output. */
  message: string | null;
}
export interface ServeRequest {
  headers: Record<string, string | string[] | undefined>;
}
export interface TailscaleServeController {
  /** Explicit daemon verification; may revoke, never re-enable a failed listener.
   * A CLI failure or timeout keeps the current decision and reports a notice; only verified mismatches revoke. */
  status(): Promise<TailscaleServeStatus>;
  /** Serialized CAS. Stale input rejects with code=revision_conflict; operational errors return state=error. */
  update(input: { httpsPort?: number; revision: string; enabled: boolean; allowedLogin: string }): Promise<TailscaleServeStatus>;
  /** Identity boundary ONLY. The host MUST independently require password/session authentication.
   * Use ONLY on a dedicated loopback listener reachable via Serve, not on the ordinary browser listener.
   * Tailscale-User-Login header names are case-insensitive; values are trimmed ASCII email,
   * lowercase compared, with internal whitespace/control/non-ASCII rejected. Duplicate/array headers deny.
   */
  authorize(request: ServeRequest): boolean;
  /** Revoke sockets and close ingress, removing a verified desktop route or retaining the browser route. */
  close(): Promise<void>;
}
export function createTailscaleServe(options: {
  desktop?: boolean;
  /** Host-owned private profile directory (0700), not model-visible state/. Single controller/writer per directory. */
  directory: string;
  binary?: string;
  /** stdout text, not parsed JSON. Reject on command failure. Tests MUST inject this to avoid real commands. */
  run?: (args: string[]) => Promise<string>;
  /** Bind ONLY 127.0.0.1. Honor saved port exactly (fail rather than falling back).
   * The callback must gate EVERY request and WebSocket upgrade with authorize AND the mandatory
   * host password gate. Do not trust identity headers on any other listener. Track upgraded sockets.
   */
  startIngress(input: { origin: string; port?: number; authorize: (request: ServeRequest) => boolean }): Promise<{
    port: number;
    close(): Promise<void>;
    closeConnections(): void;
  }>;
  /** Optional additional host socket revocation; ingress.closeConnections is always also called. */
  closeConnections?: () => void;
}): Promise<TailscaleServeController>;
