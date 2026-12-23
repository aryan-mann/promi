import { randomBytes } from "node:crypto";

import { MAX_HTML_PREVIEW_BYTES } from "@promi/protocol";

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_MAX_CAPABILITIES = 32;
/** Unconsumed previews held at once; the oldest go first so a few large pages cannot pile up. */
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;

export const HTML_PREVIEW_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "media-src data:",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export const HTML_PREVIEW_PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "camera=()",
  "clipboard-read=()",
  "clipboard-write=()",
  "display-capture=()",
  "encrypted-media=()",
  "fullscreen=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "payment=()",
  "picture-in-picture=()",
  "publickey-credentials-get=()",
  "screen-wake-lock=()",
  "serial=()",
  "usb=()",
].join(", ");

interface HtmlPreviewEntry {
  readonly sessionId: string;
  readonly html: string;
  readonly expiresAt: number;
  readonly bytes: number;
}

interface HtmlPreviewCapabilitiesOptions {
  readonly ttlMs?: number;
  readonly maxCapabilities?: number;
  readonly maxTotalBytes?: number;
  readonly now?: () => number;
}

/** Short-lived, single-use authority to render one bounded HTML document. */
export class HtmlPreviewCapabilities {
  private readonly entries = new Map<string, HtmlPreviewEntry>();
  private readonly ttlMs: number;
  private readonly maxCapabilities: number;
  private readonly maxTotalBytes: number;
  private totalBytes = 0;
  private readonly now: () => number;

  constructor(options: HtmlPreviewCapabilitiesOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxCapabilities = options.maxCapabilities ?? DEFAULT_MAX_CAPABILITIES;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    this.now = options.now ?? Date.now;
  }

  create(sessionId: string, html: string): { path: string } {
    const bytes = Buffer.byteLength(html);
    if (bytes > MAX_HTML_PREVIEW_BYTES) {
      throw new Error(`HTML preview is ${megabytes(bytes)}, over the ${megabytes(MAX_HTML_PREVIEW_BYTES)} limit`);
    }
    this.prune();
    while (this.entries.size >= this.maxCapabilities || this.totalBytes + bytes > this.maxTotalBytes) {
      const oldest = this.entries.keys().next().value;
      if (typeof oldest !== "string") break;
      this.remove(oldest);
    }
    let token = randomBytes(32).toString("base64url");
    while (this.entries.has(token)) token = randomBytes(32).toString("base64url");
    this.entries.set(token, {
      sessionId,
      html,
      expiresAt: this.now() + this.ttlMs,
      bytes,
    });
    this.totalBytes += bytes;
    return {
      path: `/app/sessions/${encodeURIComponent(sessionId)}/html-previews/${token}`,
    };
  }

  consume(sessionId: string, token: string): string | undefined {
    const entry = this.entries.get(token);
    if (!entry) return undefined;
    this.remove(token);
    if (entry.expiresAt <= this.now() || entry.sessionId !== sessionId) return undefined;
    return entry.html;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  private remove(token: string): void {
    const entry = this.entries.get(token);
    if (!entry) return;
    this.entries.delete(token);
    this.totalBytes -= entry.bytes;
  }

  private prune(): void {
    const now = this.now();
    for (const [token, entry] of this.entries) {
      if (entry.expiresAt <= now) this.remove(token);
    }
  }
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
