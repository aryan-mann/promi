import type { IncomingMessage, ServerResponse } from "node:http";
import {
  vaultLockPolicySchema, vaultSetupSchema, vaultUnlockSchema, vaultCreateSchema, vaultReplaceSchema,
  vaultRevisionSchema, vaultUpdateMetadataSchema, vaultHardwarePrepareSchema, vaultHardwareFinishSchema,
} from "@promi/protocol";
import { z } from "zod";
import { CredentialVault, VaultError } from "./store.js";

const uuid = z.string().uuid();
const inputSubmission = z.object({ value: z.string().min(1).max(32768), expectedRevision: z.number().int().nonnegative() }).strict();
const MAX_BODY_BYTES = 192 * 1024;

function loopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/** The front door enforces remote TLS/exact origin; this listener is loopback-only. */
export function vaultLocalOriginAllowed(request: IncomingMessage): boolean {
  if (!loopback(request.socket.remoteAddress)) return false;
  const origin = request.headers.origin;
  if (!origin || origin === "null" || origin === "file://") return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
  } catch { return false; }
}

/** An unauthenticated local preflight grants no access; the actual request still needs a bearer. */
export function vaultPreflight(request: IncomingMessage, response: ServerResponse): void {
  if (!vaultLocalOriginAllowed(request)) { response.writeHead(403); response.end(); return; }
  response.writeHead(204, {
    ...(request.headers.origin ? { "Access-Control-Allow-Origin": request.headers.origin } : {}),
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Promi-Generation",
    "Cache-Control": "no-store", Vary: "Origin",
  });
  response.end();
}

function json(request: IncomingMessage, response: ServerResponse, status: number, value?: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  const text = value === undefined ? "" : JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "Content-Length": String(Buffer.byteLength(text)), Vary: "Origin",
    ...(request.headers.origin ? { "Access-Control-Allow-Origin": request.headers.origin } : {}),
  });
  response.end(text);
}

async function privateBody(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") throw new Error("invalid_body");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new Error("invalid_body");
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("invalid_body"); }
  finally { for (const chunk of chunks) chunk.fill(0); }
}

/** Per-process KDF admission, not a substitute for the encrypted format's password KDF. */
export class VaultAttemptLimiter {
  private attempts: number[] = [];
  admit(now = Date.now()): boolean {
    this.attempts = this.attempts.filter((at) => now - at < 5 * 60_000);
    if (this.attempts.length >= 10) return false;
    this.attempts.push(now);
    return true;
  }
}

export async function handleVaultRequest(
  request: IncomingMessage, response: ServerResponse, url: URL,
  options: { vault: CredentialVault; limiter: VaultAttemptLimiter; submitInput?: (id: string, input: z.infer<typeof inputSubmission>) => Promise<unknown> },
): Promise<void> {
  if (!vaultLocalOriginAllowed(request) || !request.headers.authorization?.startsWith("Bearer ")) {
    json(request, response, 403, { error: "private_entry_required" }); return;
  }
  const { vault } = options;
  const path = url.pathname.slice("/app/vault".length);
  const method = request.method;
  try {
    if (method === "GET" && path === "") { json(request, response, 200, await vault.status()); return; }
    if (method === "GET" && path === "/keys") { json(request, response, 200, await vault.list()); return; }
    if (method === "GET" && path === "/hardware/capsule") { json(request, response, 200, await vault.hardwareCapsule()); return; }
    if (method === "POST" && ["/setup", "/unlock", "/hardware/prepare"].includes(path) && !options.limiter.admit()) {
      json(request, response, 429, { error: "try_later" }); return;
    }
    const body = await privateBody(request);
    if (method === "POST" && path === "/setup") {
      const input = vaultSetupSchema.parse(body); json(request, response, 200, await vault.setup(input.password)); return;
    }
    if (method === "POST" && path === "/unlock") {
      const input = vaultUnlockSchema.parse(body);
      const state = input.method === "password" ? await vault.unlockWithPassword(input.password, input.epoch) : await vault.unlockWithIdentity(input.identity, input.epoch);
      json(request, response, 200, state); return;
    }
    if (method === "POST" && path === "/auto-lock") {
      const input = vaultLockPolicySchema.parse(body);
      json(request, response, 200, await vault.setAutoLock(input.autoLock, input.expectedRevision, input.epoch)); return;
    }
    if (method === "POST" && path === "/lock") {
      z.object({}).strict().parse(body); json(request, response, 200, await vault.lock()); return;
    }
    if (method === "POST" && path === "/keys") { json(request, response, 200, await vault.create(vaultCreateSchema.parse(body))); return; }
    if (method === "POST" && path === "/hardware/prepare") {
      const input = vaultHardwarePrepareSchema.parse(body);
      json(request, response, 200, await vault.prepareHardwareEnrollment(input.password, input.expectedEpoch)); return;
    }
    if (method === "POST" && path === "/hardware/finish") {
      json(request, response, 200, await vault.finishHardwareEnrollment(vaultHardwareFinishSchema.parse(body))); return;
    }
    const metadataKey = /^\/keys\/([^/]+)\/metadata$/.exec(path)?.[1];
    if (metadataKey && method === "PUT") { json(request, response, 200, await vault.updateMetadata(uuid.parse(metadataKey), vaultUpdateMetadataSchema.parse(body))); return; }
    const usesKey = /^\/keys\/([^/]+)\/uses$/.exec(path)?.[1];
    if (usesKey && method === "DELETE") { await vault.revokeUses(uuid.parse(usesKey), vaultRevisionSchema.parse(body).expectedRevision); json(request, response, 204); return; }
    const key = /^\/keys\/([^/]+)$/.exec(path)?.[1];
    if (key && method === "PUT") { json(request, response, 200, await vault.replace(uuid.parse(key), vaultReplaceSchema.parse(body))); return; }
    if (key && method === "DELETE") { await vault.remove(uuid.parse(key), vaultRevisionSchema.parse(body)); json(request, response, 204); return; }
    const interaction = /^\/requests\/([^/]+)$/.exec(path)?.[1];
    if (interaction && method === "POST" && options.submitInput) {
      json(request, response, 200, await options.submitInput(uuid.parse(interaction), inputSubmission.parse(body))); return;
    }
    json(request, response, 404, { error: "not_found" });
  } catch (error) {
    // Never echo Zod input, crypto diagnostics, file paths, upstream errors or request bodies.
    if (error instanceof z.ZodError || (error instanceof Error && error.message === "invalid_body")) {
      json(request, response, 400, { error: "invalid_request" }); return;
    }
    const status: Record<string, number> = {
      LOCKED: 423, STALE_EPOCH: 409, STALE_REVISION: 409, ALREADY_CONFIGURED: 409, ALREADY_EXISTS: 409,
      NOT_FOUND: 404, NOT_CONFIGURED: 409, UNBOUND: 409, ENROLLMENT_EXPIRED: 409, ABORTED: 409,
      INVALID_INPUT: 400, INVALID_PASSWORD: 400, INVALID_IDENTITY: 400, LIMIT_EXCEEDED: 400,
      CORRUPT: 503, UNSUPPORTED_VERSION: 503, UNSAFE_PATH: 503, CRYPTO: 503, IO: 503, CLOSED: 503, USE_FAILED: 503,
    };
    json(request, response, error instanceof VaultError ? status[error.code] ?? 400 : 503, { error: "vault_request_failed" });
  }
}
