import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpAuthHintCache, mcpDefinitionDigest } from "../src/core/system/mcp/auth-hints.js";

describe("McpAuthHintCache", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const makeFile = () => {
    const dir = mkdtempSync(join(tmpdir(), "promi-mcp-hints-"));
    dirs.push(dir);
    return join(dir, "cache", "mcp-auth-hints.json");
  };

  it("persists needs-auth hints across restarts and invalidates when definition, url, or TTL changes", () => {
    const file = makeFile();
    const defA = { url: "https://example.com/mcp", headers: { "X-Test": "1" } };
    const digestA = mcpDefinitionDigest(defA);
    const now = 1_700_000_000_000;

    const first = new McpAuthHintCache(file, 10_000);
    expect(first.hasNeedsAuth("linear", digestA, "https://example.com/mcp", now)).toBe(false);
    first.recordNeedsAuth("linear", digestA, "https://example.com/mcp", now);
    expect(first.hasNeedsAuth("linear", digestA, "https://example.com/mcp", now + 5_000)).toBe(true);

    // Reloaded from disk in a fresh process.
    const reloaded = new McpAuthHintCache(file, 10_000);
    expect(reloaded.hasNeedsAuth("linear", digestA, "https://example.com/mcp", now + 5_000)).toBe(true);
    // Changed URL or definition invalidates the hint.
    expect(reloaded.hasNeedsAuth("linear", digestA, "https://other.example.com/mcp", now + 5_000)).toBe(false);
    expect(reloaded.hasNeedsAuth("linear", mcpDefinitionDigest({ url: "https://example.com/mcp" }), "https://example.com/mcp", now + 5_000)).toBe(false);
    // Expired TTL invalidates the hint.
    expect(reloaded.hasNeedsAuth("linear", digestA, "https://example.com/mcp", now + 10_001)).toBe(false);

    // Clearing persists removal across restarts.
    reloaded.clear("linear");
    const afterClear = new McpAuthHintCache(file, 10_000);
    expect(afterClear.hasNeedsAuth("linear", digestA, "https://example.com/mcp", now + 1_000)).toBe(false);
  });
});
