import type { IncomingMessage, ServerResponse } from "node:http";
import {
  computerCallSchema, computerOpenSchema, computerStopSchema, computerTargetRequestSchema,
  type ComputerCommand, type ComputerCommandResult, type ComputerOpen, type ComputerOpened,
  type ComputerProvider, type ComputerSessionState, type ComputerTarget,
} from "@promi/protocol";
import { AppError } from "../../transport/errors.js";

export interface ComputerHttpService {
  listComputerProviders(): { providers: ComputerProvider[] };
  listComputerSessions(chatId: string): { sessions: ComputerSessionState[] };
  computerTargets(chatId: string, plugin: string, provider: string, signal: AbortSignal): Promise<{ targets: ComputerTarget[] }>;
  openComputer(chatId: string, request: ComputerOpen, signal: AbortSignal): Promise<ComputerOpened>;
  callComputer(chatId: string, id: string, token: string, command: ComputerCommand, signal: AbortSignal): Promise<ComputerCommandResult>;
  stopComputer(chatId: string, id: string): void;
}
export function isComputerHttpPath(path: string): boolean {
  return path === "/app/plugins/computer-providers" || /^\/app\/sessions\/[^/]+\/computers(?:\/|$)/u.test(path);
}
/** Called only after the listener's authentication, origin and lifecycle admission. */
export async function handleComputerHttp(request: IncomingMessage, response: ServerResponse, url: URL, service?: ComputerHttpService): Promise<void> {
  const json = (status: number, body: unknown) => {
    if (response.destroyed) return;
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    response.end(JSON.stringify(body));
  };
  const abandoned = new AbortController();
  const onClose = () => { if (!response.writableEnded) abandoned.abort(); };
  response.once("close", onClose);
  try {
    if (!service || url.searchParams.get("computerProtocol") !== "1") { json(400, { error: "computer_protocol_unavailable" }); return; }
    if (url.pathname === "/app/plugins/computer-providers" && request.method === "GET") { json(200, service.listComputerProviders()); return; }
    const match = /^\/app\/sessions\/([^/]+)\/computers(?:\/(.*))?$/u.exec(url.pathname);
    if (!match?.[1]) { json(404, { error: "not_found" }); return; }
    const chatId = decodeURIComponent(match[1]), operation = match[2];
    if (!operation && request.method === "GET") { json(200, service.listComputerSessions(chatId)); return; }
    if (request.method !== "POST" || request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
      json(400, { error: "same_origin_json_required" }); return;
    }
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += part.length;
      if (bytes > 150_000) { json(413, { error: "request_too_large" }); return; }
      chunks.push(part);
    }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { json(400, { error: "invalid_json" }); return; }
    if (operation === "targets") {
      const input = computerTargetRequestSchema.parse(body);
      json(200, await service.computerTargets(chatId, input.plugin, input.provider, abandoned.signal));
    } else if (operation === "open") {
      json(200, await service.openComputer(chatId, computerOpenSchema.parse(body), abandoned.signal));
    } else if (operation === "stop") {
      service.stopComputer(chatId, computerStopSchema.parse(body).sessionId);
      json(200, { closed: true });
    } else {
      const call = /^([a-f0-9-]{36})\/call$/u.exec(operation ?? "");
      if (!call?.[1]) { json(404, { error: "not_found" }); return; }
      const input = computerCallSchema.parse(body);
      json(200, await service.callComputer(chatId, call[1], input.accessToken, input.command, abandoned.signal));
    }
  } catch (error) {
    if (!abandoned.signal.aborted) json(error instanceof AppError && error.code === "busy" ? 409 : 400, { error: "computer_request_refused" });
  } finally { response.off("close", onClose); }
}
