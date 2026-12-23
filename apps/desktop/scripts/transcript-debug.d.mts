import type { IncomingMessage, ServerResponse } from "node:http";
import type { CoreConnection } from "@promi/protocol";

export function createTranscriptDebugMiddleware(options: {
  enabled: boolean;
  getConnection(): Pick<CoreConnection, "httpOrigin" | "token"> | undefined;
  getOrigin(): string;
}): (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
