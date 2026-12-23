import type { IncomingMessage, ServerResponse } from "node:http";
export function guardComputerRequests(request: IncomingMessage, response: ServerResponse, expectedOrigin: string, trustedProxyOrigin?: string): boolean;
