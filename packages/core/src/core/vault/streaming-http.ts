import { canonicalPrivateCredentialEndpoint } from "@promi/protocol";
import { reflected } from "./secret-reflection.js";
import { NativeSseReflection } from "./sse-reflection.js";
import type { CredentialVault, VaultBoundUse } from "./store.js";

const MAX_REQUEST = 16 * 1024 * 1024;
const MAX_FRAME = 1024 * 1024;
const MAX_HELD_FRAMES = 64;
const MAX_HELD_BYTES = 2 * MAX_FRAME;
// Treat CRLF as one line ending (including when the wire splits it across reads).
const SSE_BOUNDARY = /(?:\r\n|\r(?!\n)|(?<!\r)\n){2}/u;
const forbidden = new Set([
  "authorization", "proxy-authorization", "cookie", "set-cookie", "host", "connection",
  "transfer-encoding", "content-length", "keep-alive", "proxy-connection", "te", "trailer", "upgrade",
]);
// Fixed protocol-only metadata; never a host/plugin-configurable pass-through list.
const responseHeaders = [
  ["mcp-session-id", 1024], ["mcp-protocol-version", 64],
  ["x-request-id", 256], ["request-id", 256],
] as const;
const safeFailure = () => new Error("CREDENTIAL_HTTP_UNAVAILABLE");

/** Host-derived, immutable operation policy. Never accept this object from a plugin or wire. */
export interface StreamingCredentialPolicy {
  endpoint: string;
  method: string;
  consumer: string;
  reference: string;
  header: string;
  prefix: string;
  /** One exact query (starting with "?") the destination is called with. */
  query?: string;
  /** Source/registration lifetime, distinct from each Request's cancellation. */
  signal: AbortSignal;
  assertCurrent: () => void;
  /** Total lifetime, including unread/abandoned bodies. Defaults to 60 seconds; at most 5 minutes. */
  lifetimeMs?: number;
}

/** Core-owned transport. The constructor dependency is ONLY for isolated trusted tests. */
export class VaultStreamingHttp {
  constructor(private readonly network: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  /**
   * One exact canonical HTTPS destination/method; only the fixed beta=true protocol query is allowed.
   * Authorization is a valid host injection slot, NEVER a caller-provided credential.
   * Success metadata is a fixed reflection-checked MCP/request-ID allowlist; HTTP 4xx/5xx
   * retain status only (empty body/headers). Redirects and authority failures throw fixed errors.
   */
  createFetch(vault: CredentialVault, policy: StreamingCredentialPolicy): typeof fetch {
    const pinned = { ...policy };
    const base = canonicalPrivateCredentialEndpoint(pinned.endpoint);
    if (!base || base !== pinned.endpoint) throw safeFailure();
    if (pinned.query !== undefined && (base.includes("?") || !/^\?[A-Za-z0-9._~=&-]{1,300}$/u.test(pinned.query))) throw safeFailure();
    const endpoint = base + (pinned.query ?? "");
    const header = pinned.header.toLowerCase();
    const method = pinned.method.toUpperCase();
    const lifetime = pinned.lifetimeMs ?? 60_000;
    if (!/^[A-Z]+$/u.test(method)
      || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/u.test(header)
      || (forbidden.has(header) && header !== "authorization") || header === "content-type"
      || /[\r\n\u0000]/u.test(pinned.prefix) || pinned.prefix.length > 1024
      || !Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 300_000) throw safeFailure();

    return async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      let use: VaultBoundUse | undefined;
      let upstream: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let requestReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let output: ReadableStreamDefaultController<Uint8Array> | undefined;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let finished = false;
      let nativeReflection: NativeSseReflection | undefined;
      const held: string[] = [];
      let heldBytes = 0;
      let releasable = false;
      const listeners: { signal: AbortSignal; listener: () => void }[] = [];
      const cleanup = () => {
        if (finished) return;
        finished = true;
        nativeReflection = undefined;
        held.length = 0;
        heldBytes = 0;
        if (timer) clearTimeout(timer);
        for (const item of listeners) item.signal.removeEventListener("abort", item.listener);
        listeners.length = 0;
        controller.abort();
        void reader?.cancel().catch(() => undefined);
        if (upstream?.body && !upstream.body.locked) void upstream.body.cancel().catch(() => undefined);
        void requestReader?.cancel().catch(() => undefined);
        use?.dispose();
      };
      const abort = () => {
        if (finished) return;
        output?.error(safeFailure());
        cleanup();
      };
      const watch = (signal: AbortSignal) => {
        if (signal.aborted) { abort(); throw safeFailure(); }
        if (listeners.some(item => item.signal === signal)) return;
        signal.addEventListener("abort", abort, { once: true });
        listeners.push({ signal, listener: abort });
      };
      const assert = () => {
        if (finished || controller.signal.aborted) throw safeFailure();
        pinned.assertCurrent();
        use?.assertCurrent();
      };
      try {
        watch(pinned.signal);
        // Retain/watch the actual caller signal, not just Request's weakly linked derived signal.
        // Explicit init.signal (including null) overrides the input Request signal per Fetch.
        const actualSignal = init?.signal === undefined
          ? (input instanceof Request ? input.signal : undefined) : init.signal;
        if (actualSignal) watch(actualSignal);
        const request = new Request(input, init);
        watch(request.signal);
        timer = setTimeout(abort, lifetime);
        timer.unref();
        assert();
        if (request.url !== endpoint || request.method !== method) throw safeFailure();
        const headers = new Headers(request.headers);
        for (const name of headers.keys()) if (forbidden.has(name) || name === header) throw safeFailure();
        if (request.referrer && request.referrer !== "about:client") throw safeFailure();
        let body: Uint8Array<ArrayBuffer> | undefined;
        if (request.body) {
          requestReader = request.body.getReader();
          const parts: Uint8Array[] = [];
          let length = 0;
          for (;;) {
            assert();
            const part = await requestReader.read();
            assert();
            if (part.done) break;
            length += part.value.byteLength;
            if (length > MAX_REQUEST) throw safeFailure();
            parts.push(part.value);
          }
          body = new Uint8Array(length);
          let offset = 0;
          for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
          requestReader.releaseLock();
          requestReader = undefined;
        }
        use = await vault.acquireBoundUse(pinned.consumer, pinned.reference, { signal: controller.signal });
        watch(use.signal);
        assert();
        const response = await use.withSecret(async value => {
          if (!value || value.length > 8192 || /[\r\n\u0000]/u.test(value)) throw safeFailure();
          headers.set(header, pinned.prefix + value);
          try {
            assert();
            upstream = await this.network(endpoint, {
              method, headers, body, signal: controller.signal, redirect: "manual",
              credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
            });
            if (finished) {
              void upstream.body?.cancel().catch(() => undefined);
              throw safeFailure();
            }
            return upstream;
          } finally { headers.delete(header); }
        });
        assert();
        // Never expose redirect Location, response URL, statusText, cookies or upstream error text.
        if (response.status < 200 || (response.status >= 300 && response.status < 400) || response.redirected) {
          throw safeFailure();
        }
        if (response.status >= 400) {
          // Preserve genuine protocol errors (e.g. MCP 404/405), not server diagnostics/challenges.
          cleanup();
          return new Response(null, { status: response.status });
        }
        const safeHeaders = new Headers();
        const rawContentType = response.headers.get("content-type");
        await use.withSecret(value => {
          if (rawContentType !== null) {
            if (rawContentType.length > 256 || reflected(rawContentType, value)) throw safeFailure();
            // A quoted MIME parameter may itself carry an ordinary JSON-escaped string.
            // Parsing the whole `application/json; parameter="..."` as JSON cannot find it.
            for (const quoted of rawContentType.matchAll(/"(?:[^"\\]|\\.)*"/gu)) {
              if (reflected(quoted[0], value)) throw safeFailure();
            }
          }
          for (const [name, limit] of responseHeaders) {
            const content = response.headers.get(name);
            if (content === null) continue;
            if (!content || content.length > limit || /[^\u0021-\u007e]/u.test(content) || reflected(content, value)) throw safeFailure();
            safeHeaders.set(name, content);
          }
        });
        assert();
        if (!response.body || method === "HEAD" || response.status === 202 || response.status === 204 || response.status === 205) {
          cleanup();
          return new Response(null, { status: response.status, headers: safeHeaders });
        }
        reader = response.body.getReader();
        const contentType = rawContentType?.split(";", 1)[0]?.trim().toLowerCase();
        const sse = contentType === "text/event-stream";
        if (!sse && contentType !== "application/json") throw safeFailure();
        const decoder = new TextDecoder("utf-8", { fatal: true });
        const encoder = new TextEncoder();
        let pending = "";
        let ended = false;
        let frameBytes = 0;
        const checkFrame = async (frame: string) => {
          assert();
          await use!.assertFresh();
          await use!.withSecret(value => {
            if (reflected(frame, value)) throw safeFailure();
            if (sse) {
              const data = frame.split(/\r\n|\r|\n/u).filter(line => line.startsWith("data:"))
                .map(line => line.slice(5).replace(/^ /u, "")).join("\n");
              if (reflected(data, value)) throw safeFailure();
              nativeReflection ??= new NativeSseReflection(value, new URL(endpoint).hostname === "api.mistral.ai");
              nativeReflection.accept(data);
            } else { JSON.parse(frame); }
          });
          assert();
        };
        const stream = new ReadableStream<Uint8Array>({
          start: c => { output = c; },
          pull: async c => {
            try {
              // At most one emitted frame per pull. Read ahead ONLY while a native content
              // suffix is ambiguous; hold all intervening frames to preserve tool/event order.
              // Queue caps fail closed and the existing total-lifetime timer also bounds stalls.
              for (;;) {
                assert();
                if (releasable && held.length) {
                  await use!.assertFresh();
                  assert();
                  const frame = held.shift()!;
                  heldBytes -= Buffer.byteLength(frame);
                  c.enqueue(encoder.encode(frame));
                  if (!held.length) {
                    releasable = false;
                    if (ended && !pending) { c.close(); cleanup(); }
                  }
                  return;
                }
                let match = sse ? SSE_BOUNDARY.exec(pending) : null;
                // A trailing CR may be the first byte of CRLF in the next read.
                // Do not publish it as a complete bare-CR boundary prematurely.
                if (match && !ended && pending.endsWith("\r") && match.index + match[0].length === pending.length) match = null;
                if (match || ended) {
                  const length = match ? match.index + match[0].length : pending.length;
                  const frame = pending.slice(0, length);
                  pending = pending.slice(length);
                  frameBytes = Buffer.byteLength(pending);
                  if (Buffer.byteLength(frame) > MAX_FRAME) throw safeFailure();
                  if (frame) {
                    await checkFrame(frame);
                    held.push(frame);
                    heldBytes += Buffer.byteLength(frame);
                    if (held.length > MAX_HELD_FRAMES || heldBytes > MAX_HELD_BYTES) throw safeFailure();
                  }
                  releasable = !nativeReflection?.ambiguous || (ended && !pending);
                  if (releasable && held.length) continue;
                  if (ended && !pending) {
                    await use!.assertFresh();
                    assert();
                    c.close(); cleanup();
                    return;
                  }
                  // An ambiguous complete frame needs a later content event, not a second
                  // downstream pull (that pull is still waiting for its first safe frame).
                  continue;
                }
                const part = await reader!.read();
                assert();
                if (part.done) {
                  pending += decoder.decode();
                  ended = true;
                } else {
                  if (part.value.byteLength > MAX_FRAME) throw safeFailure();
                  pending += decoder.decode(part.value, { stream: true });
                  frameBytes += part.value.byteLength;
                  // The pending buffer may hold a frame plus one bounded network chunk.
                  if (frameBytes > MAX_FRAME && (!sse || !SSE_BOUNDARY.test(pending))) throw safeFailure();
                  if (Buffer.byteLength(pending) > 2 * MAX_FRAME) throw safeFailure();
                }
              }
            } catch { if (!finished) c.error(safeFailure()); cleanup(); }
          },
          cancel: () => { cleanup(); },
        }, { highWaterMark: 0 });
        safeHeaders.set("content-type", sse ? "text/event-stream" : "application/json");
        return new Response(stream, { status: response.status, headers: safeHeaders });
      } catch {
        cleanup();
        throw safeFailure();
      }
    };
  }
}
