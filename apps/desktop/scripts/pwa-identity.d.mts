import type { IncomingMessage, ServerResponse } from "node:http";

export interface PwaIdentityHost {
  request(request: IncomingMessage, response: ServerResponse): Promise<boolean>;
  page(html: string): Promise<string>;
  manifest(base?: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export function createPwaIdentity(options: {
  directory: string;
  origin: () => string;
  rendererOutput: () => string;
  authorized: (request: IncomingMessage) => boolean;
  generation?: () => string | undefined;
  defaultName?: string;
}): PwaIdentityHost;
