import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError } from "zod";
import { AppError } from "./errors.js";
import { performanceMetrics, validPerformanceTraceId } from "../lifecycle/performance.js";
import {
  HTML_PREVIEW_CONTENT_SECURITY_POLICY,
  HTML_PREVIEW_PERMISSIONS_POLICY,
  type HtmlPreviewCapabilities,
} from "../filesystem/html-preview.js";
import type { LocalImageDescriptor } from "../filesystem/local-images.js";
import type { VaultAttemptLimiter } from "../vault/http.js";
import type { WebSocketListenerOptions } from "./listener-options.js";

/** Everything an app HTTP route needs from the listener that received the request. */
export interface HttpRouteContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL | undefined;
  readonly options: WebSocketListenerOptions;
  readonly htmlPreviews: HtmlPreviewCapabilities;
  readonly designPath: string;
  readonly vaultAttemptLimiter: VaultAttemptLimiter;
  /** Uploads currently being received, shared by every request to one listener. */
  readonly uploadSlots: { active: number };
}

/**
 * A group of routes tried in order. `false` means no route matched; a promise means a matched
 * route is still running and the request must not fall through to later groups.
 */
export type HttpRoute = (context: HttpRouteContext) => boolean | Promise<true>;

export class BodyTooLargeError extends Error {}

/** A request body as bytes, refusing more than `maxBytes` before buffering it all. */
export async function readRawBody(request: IncomingMessage, maxBytes: number, allowEmpty = false): Promise<Buffer> {
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    request.resume();
    throw new BodyTooLargeError("Request body is too large");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.byteLength;
    if (size > maxBytes) throw new BodyTooLargeError("Request body is too large");
    chunks.push(buffer);
  }
  if (!allowEmpty && chunks.length === 0) throw new AppError("invalid_request", "The request was empty");
  return Buffer.concat(chunks);
}

export async function readJsonBody(
  request: IncomingMessage,
  maxBytes = 64 * 1024,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.byteLength;
    if (size > maxBytes) throw new Error("Request body is too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) throw new Error("Request body is required");
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export function json(response: ServerResponse, status: number, body: unknown): void {
  const serializeAt = performance.now();
  const content = JSON.stringify(body);
  performanceMetrics.record("http.serialize", performance.now() - serializeAt, "ok",
    validPerformanceTraceId(response.getHeader("X-Promi-Trace")));
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(content)),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Length, Server-Timing, X-Promi-Trace",
  });
  response.end(content);
}

export function htmlPreview(response: ServerResponse, html: string, policy = HTML_PREVIEW_CONTENT_SECURITY_POLICY): void {
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(html)),
    "Cache-Control": "no-store",
    "Content-Security-Policy": policy,
    "Permissions-Policy": HTML_PREVIEW_PERMISSIONS_POLICY,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(html);
}

export function image(response: ServerResponse, image: LocalImageDescriptor): void {
  response.writeHead(200, {
    "Content-Type": image.contentType,
    "Content-Length": String(image.size),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
  });
  const stream = createReadStream(image.path);
  stream.on("error", () => response.destroy());
  stream.pipe(response);
}

export function download(
  response: ServerResponse,
  file: { name: string; path: string; size: number },
): void {
  response.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(file.size),
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeDownloadName(file.name)}`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
  });
  const stream = createReadStream(file.path);
  stream.on("error", () => response.destroy());
  stream.pipe(response);
}

export function productMutationStatus(error: unknown): number {
  if (error instanceof ZodError || error instanceof SyntaxError) return 400;
  if (error instanceof AppError && error.code === "not_found") return 404;
  return 409;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function encodeDownloadName(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
