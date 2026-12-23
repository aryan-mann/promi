import type { IncomingMessage, ServerResponse } from "node:http";
import type { TailscaleSharingStatus } from "@promi/protocol";
import type { TailscaleServeController } from "./tailscale-serve.mjs";
export function unsupportedSharing(message: string): TailscaleSharingStatus;
export function createSharingRequest(options: {
  controller?: TailscaleServeController;
  origin: () => string;
  authorized: (request: IncomingMessage) => boolean;
  generation?: () => string | null | undefined;
  reason: string;
}): (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;
