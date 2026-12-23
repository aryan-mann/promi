/** Host-only standalone HUMANPRIVATE entry. No app/service/model/interaction broker is opened. */
import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { AppPaths } from "@promi/config";
import { z } from "zod";
import { acquireNativeVaultConversionStage } from "./stage-owner.js";
import { assertHumanPrivatePaths } from "./human-private-paths.js";
export { humanPrivatePaths } from "./human-private-paths.js";
import { humanPrivatePage } from "./human-private-page.js";

const BASE = "/__humanprivate";
const SESSION = "promi-humanprivate-session";
const CSRF = "promi-humanprivate-csrf";
const failure = () => new Error("Private conversion unavailable; use human host setup or inspect the stopped private stage.");
const password = z.string().min(1).max(1024).refine(x => Buffer.byteLength(x) <= 1024);
const login = z.object({ password }).strict();
const empty = z.object({}).strict();
const consent = "CONVERT ONCE: preserve entries; empty bindings; remove hardware; new identity and Vault ID; leave locked; reselect native sources later";
const submission = z.object({
  action: z.enum(["convert", "finish-sealed-recovery"]), review: z.string(), consent: z.literal(consent),
  sourcePassword: password.optional(), destinationPassword: z.string().min(12).max(1024).refine(x => Buffer.byteLength(x) <= 1024).optional(),
}).strict();
function cookie(request: IncomingMessage, name: string): string | undefined {
  const matches = request.headers.cookie?.split(";").map(x => x.trim()).filter(x => x.startsWith(name + "="));
  return matches?.length === 1 ? matches[0]!.slice(name.length + 1) : undefined;
}
function cookieHeader(name: string, value: string): string {
  return `${name}=${value}; Path=${BASE}; HttpOnly; SameSite=Strict`;
}
async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"] !== "application/json") throw failure();
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > 8192) { bytes.fill(0); throw failure(); }
      chunks.push(bytes);
    }
    const bytes = Buffer.concat(chunks);
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    finally { bytes.fill(0); }
  } finally { for (const bytes of chunks) bytes.fill(0); }
}
function canonical(path: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync(path) !== path) throw failure();
  return path;
}
function contains(a: string, b: string): boolean {
  const rel = relative(a, b);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/** Trusted launch input, not HTTP/model arguments. protectedRoots MUST include the actual
 * source, control and production profiles. No inferred/default production paths or env secrets.
 * This is a host-machine/same-UID boundary, not isolation from a malicious same-UID process. */
export function openHumanPrivateStage(input: {
  paths: AppPaths; requestedRoot: string; protectedRoots: readonly string[]; origin: string; recover: boolean;
}) {
  assertHumanPrivatePaths(input.paths, input.requestedRoot);
  const origin = new URL(input.origin);
  if (origin.origin !== input.origin || origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port
    || input.protectedRoots.length < 2 || typeof input.recover !== "boolean") throw failure();
  const root = canonical(input.requestedRoot);
  canonical(input.paths.home);
  for (const protectedRoot of input.protectedRoots) {
    const other = canonical(protectedRoot);
    if (contains(root, other) || contains(other, root)) throw failure();
  }
  // The actual factory/Owner pins the verifier incarnation and holds the new gate.
  // No verifier DATA, stamp, alternate path or expected proof is accepted here.
  const owner = acquireNativeVaultConversionStage(input.paths, input.recover, input.requestedRoot);
  const csrf = randomBytes(32).toString("base64url");
  // Metadata is minted from the converter's EXACT held byte snapshots, not a second
  // path read, decoded/re-encoded hash, or surrogate review proof.
  let review: { id: string; profile: string; source: string; snapshot: Record<string, string | null>; consent: string; actions: Array<"convert" | "finish-sealed-recovery"> };
  try {
    const fixed = { ...owner.reviewSnapshot(), consent, actions: owner.availableActions() };
    review = { ...fixed, id: createHash("sha256").update(JSON.stringify(fixed)).update(randomBytes(32)).digest("hex") };
  } catch { owner.close(); throw failure(); }
  let used = false, closed = false;
  let active: Promise<unknown> | undefined;
  let closing: Promise<void> | undefined;
  let notifyClosed!: () => void;
  const whenClosed = new Promise<void>(done => { notifyClosed = done; });
  const abort = new AbortController();
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true; abort.abort(); owner.cancel();
    clearTimeout(expiry);
    closing = (async () => {
      try {
        try { await active; } catch { /* Private, generic outcome only. */ }
        owner.close();
      } finally { notifyClosed(); }
    })();
    return closing;
  };
  const expiry = setTimeout(() => { void close().catch(() => undefined); }, 15 * 60_000);
  expiry.unref();
  const reply = (response: ServerResponse, status: number, value?: unknown, headers: Record<string, string | string[]> = {}) => {
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(status, { "Cache-Control": "no-store, max-age=0", Pragma: "no-cache", Vary: "Cookie, Origin",
      "Content-Type": "application/json; charset=utf-8", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'", ...headers });
    response.end(value === undefined ? "" : JSON.stringify(value));
  };
  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url;
    const local = ["127.0.0.1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "");
    // Node discards duplicate Host/Content-Type fields before populating headers.
    // Enforce singleton framing on raw names BEFORE page, auth or body work.
    const counts = new Map<string, number>();
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index]!.toLowerCase();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    if (!local || counts.get("host") !== 1 || request.headers.host !== origin.host || closed) { reply(response, 403, { error: "private_stage_unavailable" }); return; }
    if ((counts.get("origin") ?? 0) > 1 || (counts.get("x-promi-private-csrf") ?? 0) > 1) {
      reply(response, 403, { error: "private_entry_required" }); return;
    }
    if ((counts.get("content-type") ?? 0) > 1) { reply(response, 400, { error: "invalid_private_request" }); return; }
    // Cookie lines may contain distinct names; cookie() rejects duplicate authority names.
    // No query/fragment, alternate encoding, old login route, proxy, connection or app surface.
    if (request.method === "GET" && path === BASE + "/") {
      const nonce = randomBytes(24).toString("base64url");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, max-age=0",
        Pragma: "no-cache", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin", "Set-Cookie": cookieHeader(CSRF, csrf),
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'` });
      response.end(humanPrivatePage(nonce, csrf)); return;
    }
    if (request.method === "GET" && path === BASE + "/review") {
      try {
        owner.assertCurrent();
        if (!owner.hostAuthorized(cookie(request, SESSION))) { reply(response, 401, { error: "login_required" }); return; }
        reply(response, 200, review);
      }
      catch { reply(response, 409, { error: "private_stage_changed" }); await close(); }
      return;
    }
    if (request.method !== "POST" || ![BASE + "/login", BASE + "/convert", BASE + "/cancel"].includes(path ?? "")) {
      reply(response, 404, { error: "not_found" }); return;
    }
    if (request.headers.origin !== input.origin || request.headers["x-promi-private-csrf"] !== csrf || cookie(request, CSRF) !== csrf) {
      reply(response, 403, { error: "private_entry_required" }); return;
    }
    try {
      owner.assertCurrent();
      if (path !== BASE + "/login" && !owner.hostAuthorized(cookie(request, SESSION))) {
        reply(response, 401, { error: "login_required" }); return;
      }
    } catch { reply(response, 409, { error: "private_stage_changed" }); await close(); return; }
    if (active && path !== BASE + "/cancel") { reply(response, 409, { error: "stage_busy" }); return; }
    try {
      if (path === BASE + "/cancel") {
        empty.parse(await body(request)); await close(); reply(response, 200, { state: "closed" }); return;
      }
      if (path === BASE + "/login") {
        const value = login.parse(await body(request));
        if (closed || active) { reply(response, 409, { error: "stage_busy" }); return; }
        owner.assertCurrent();
        const token = owner.authenticateHost(value.password);
        value.password = "";
        if (!token) { reply(response, 401, { error: "login_failed" }); return; }
        reply(response, 204, undefined, { "Set-Cookie": cookieHeader(SESSION, token) }); return;
      }
      const value = submission.parse(await body(request));
      if (closed || used || active || value.review !== review.id) { reply(response, 409, { error: "review_expired" }); return; }
      if (value.action === "convert" ? (!value.sourcePassword || !value.destinationPassword) :
        (!input.recover || value.sourcePassword !== undefined || value.destinationPassword !== undefined)) throw failure();
      owner.assertCurrent();
      if (!review.actions.includes(value.action) || !owner.availableActions().includes(value.action)) throw failure();
      // Consume before any await/KDF; one real conversion attempt, never a retry queue.
      used = true;
      const disconnected = () => { if (!response.writableEnded) void close().catch(() => undefined); };
      response.once("close", disconnected);
      request.once("aborted", disconnected);
      active = value.action === "convert"
        ? owner.convert(value.sourcePassword!, value.destinationPassword!, { signal: abort.signal })
        : Promise.resolve().then(() => owner.finishRecovery({ signal: abort.signal }));
      delete value.sourcePassword; delete value.destinationPassword;
      try {
        await active;
        if (!closed) reply(response, 200, { state: "locked", next: "Open the normal app separately and explicitly reselect native credential sources." });
      } catch { reply(response, 409, { error: "conversion_failed_inspect_private_state" }); }
      finally {
        response.off("close", disconnected); request.off("aborted", disconnected);
        // Drop the completed promise before close, avoiding self-await.
        active = undefined; await close();
      }
    } catch {
      reply(response, 400, { error: "invalid_private_request" });
      try { owner.assertCurrent(); } catch { await close(); }
    }
  }
  return Object.freeze({ handle, close, whenClosed });
}

