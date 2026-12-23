import type { IncomingMessage, ServerResponse } from "node:http";
import type { ServerOptions } from "node:https";
import type { Duplex } from "node:stream";
import type { CoreConnection, LifecycleStatus, SupervisorStatus } from "@promi/protocol";
import type { LifecycleSupervisor } from "./lifecycle-supervisor.mjs";
import type { PwaIdentityHost } from "./pwa-identity.mjs";

type Middleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
export function json(response: ServerResponse, status: number, value: unknown): void;
export function unsupportedLifecycle(reason: string): LifecycleStatus;
export function unsupportedSupervisor(reason: string): SupervisorStatus;
export function pageForGeneration(html: string, generation: string): string;
export function applicationWaitingPage(status?: LifecycleStatus): string;
export function lifecycleRequest(request: IncomingMessage, response: ServerResponse, options: {
  supervisor?: LifecycleSupervisor;
  origin: () => string;
  authorized: (request: IncomingMessage) => boolean;
  reason?: string;
}): Promise<boolean>;
export function createProductionBrowser(options: {
  supervisor?: LifecycleSupervisor;
  getConnection: () => CoreConnection | undefined;
  rendererOutput: string;
  origin: () => string;
  tls?: ServerOptions;
  authorize: (request: IncomingMessage) => Promise<boolean>;
  passwordMiddleware: Middleware;
  passwordAuthorized: (request: IncomingMessage) => boolean;
  guardWebSocket?: (request: IncomingMessage, socket: Duplex, disconnect: () => void) => void;
  debugMiddleware?: Middleware;
  unsupportedReason: string;
  pwaIdentity?: PwaIdentityHost;
  hostRequest?: (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;
  /** Only a dedicated owner-gated loopback Serve ingress may supply this exact HTTPS origin. */
  trustedProxyOrigin?: string;
}): {
  listen(options: { host: string; port: number }): Promise<number>;
  closeConnections(): void;
  disconnectAll(): void;
  close(): Promise<void>;
};
