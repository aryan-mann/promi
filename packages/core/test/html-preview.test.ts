import { MAX_HTML_PREVIEW_BYTES } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  HTML_PREVIEW_CONTENT_SECURITY_POLICY,
  HtmlPreviewCapabilities,
} from "../src/core/filesystem/html-preview.js";

describe("HTML preview capabilities", () => {
  it("serves one session-bound document exactly once", () => {
    const previews = new HtmlPreviewCapabilities();
    const capability = previews.create("chat-1", "<script>ready()</script>");
    const token = capability.path.split("/").at(-1);
    if (!token) throw new Error("Missing preview token");

    expect(previews.consume("chat-2", token)).toBeUndefined();
    expect(previews.consume("chat-1", token)).toBeUndefined();

    const second = previews.create("chat-1", "<p>safe</p>");
    const secondToken = second.path.split("/").at(-1);
    if (!secondToken) throw new Error("Missing preview token");
    expect(previews.consume("chat-1", secondToken)).toBe("<p>safe</p>");
    expect(previews.consume("chat-1", secondToken)).toBeUndefined();
  });

  it("expires capabilities and bounds retained documents", () => {
    let now = 1_000;
    const previews = new HtmlPreviewCapabilities({
      ttlMs: 50,
      maxCapabilities: 1,
      now: () => now,
    });
    const expired = previews.create("chat-1", "expired");
    const expiredToken = expired.path.split("/").at(-1);
    if (!expiredToken) throw new Error("Missing preview token");
    now += 51;
    expect(previews.consume("chat-1", expiredToken)).toBeUndefined();

    const evicted = previews.create("chat-1", "first");
    const retained = previews.create("chat-1", "second");
    const evictedToken = evicted.path.split("/").at(-1);
    const retainedToken = retained.path.split("/").at(-1);
    if (!evictedToken || !retainedToken) throw new Error("Missing preview token");
    expect(previews.consume("chat-1", evictedToken)).toBeUndefined();
    expect(previews.consume("chat-1", retainedToken)).toBe("second");
  });

  it("accepts multi-megabyte pages, bounds their total size and names the limit when one is too big", () => {
    const previews = new HtmlPreviewCapabilities({ maxTotalBytes: 6 * 1024 * 1024 });
    const page = (fill: string) => `<script>const data = "${fill.repeat(3 * 1024 * 1024)}";</script>`;
    const first = previews.create("chat-1", page("a")).path.split("/").at(-1);
    const second = previews.create("chat-1", page("b")).path.split("/").at(-1);
    if (!first || !second) throw new Error("Missing preview token");
    // Two 3 MB pages exceed the 6 MB budget, so the older one was dropped to make room.
    expect(previews.consume("chat-1", first)).toBeUndefined();
    expect(previews.consume("chat-1", second)).toBe(page("b"));

    expect(() => previews.create("chat-1", "x".repeat(MAX_HTML_PREVIEW_BYTES + 1024 * 1024)))
      .toThrow("HTML preview is 21.0 MB, over the 20.0 MB limit");
  });

  it("allows inline behavior while denying external code and network access", () => {
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).toContain("script-src 'unsafe-inline'");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).toContain("connect-src 'none'");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).toContain("worker-src 'none'");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).toContain("frame-src 'none'");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("script-src 'self'");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("script-src data:");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("script-src blob:");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("https:");
    expect(HTML_PREVIEW_CONTENT_SECURITY_POLICY).not.toContain("http:");
  });
});
