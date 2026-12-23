import type { IncomingMessage, ServerResponse } from "node:http";
export function guardPrivateCredentials(request: IncomingMessage, response: ServerResponse, expectedOrigin: string, trustedProxyOrigin?: string): boolean;
