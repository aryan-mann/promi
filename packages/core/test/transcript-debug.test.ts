import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";

import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_DEBUG_TRANSCRIPT_BYTES,
  readDebugTranscript,
  renderDebugTranscript,
  TRANSCRIPT_DEBUG_CSP,
} from "../src/core/chats/transcript-debug.js";

const chat = { id: "debug-chat", title: "Transcript test" };

describe("saved transcript debug projection", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("preserves interleaved content, physical chronology, branches, and call/result identity", () => {
    const source = [
      { type: "session", id: "session", version: 3 },
      {
        type: "message",
        id: "a",
        parentId: null,
        timestamp: "2026-01-01T00:00:02Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Before the lookup" },
            { type: "thinking", thinking: "Check the source" },
            { type: "toolCall", id: "call-1", name: "read", arguments: { path: "/example" } },
            { type: "text", text: "After the request" },
          ],
          stopReason: "toolUse",
        },
      },
      {
        type: "message",
        id: "b",
        parentId: "a",
        timestamp: "2026-01-01T00:00:01Z",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: [{ type: "text", text: "Lookup result" }],
        },
      },
      { type: "compaction", id: "c", parentId: "b", summary: "Keep this summary" },
      {
        type: "message",
        id: "d",
        parentId: "a",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Another branch" }],
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n");
    const html = renderDebugTranscript(chat, source);
    // Readable content remains interleaved rather than moving all work above all text.
    const first = html.slice(
      html.indexOf('id="entry-2"'),
      html.indexOf('class="raw"', html.indexOf('id="entry-2"')),
    );
    const ordered = [
      "Before the lookup",
      "Check the source",
      "Tool call: read",
      "After the request",
    ];
    expect(ordered.map((value) => first.indexOf(value))).toEqual(
      [...ordered.map((value) => first.indexOf(value))].sort((a, b) => a - b),
    );
    for (const value of ordered) expect(first).toContain(value);
    expect(html.indexOf('id="entry-2"')).toBeLessThan(html.indexOf('id="entry-3"'));
    expect(html).toContain('<a href="#entry-2">Call at line 2</a>');
    expect(html).toContain('<a href="#entry-3">Result at line 3</a>');
    expect(html).toContain("Keep this summary");
    expect(html).toContain("Another branch");
    expect(html).toContain("parent: a");
    expect(html).toContain("5 saved entries");
  });

  it("escapes transcript-controlled HTML in every view and preserves malformed lines", () => {
    const attack = '</pre><script>alert("secret")</script><img src="https://example.com">';
    const source =
      JSON.stringify({
        type: "message",
        id: attack,
        message: {
          role: attack,
          content: [{ type: "text", text: attack }],
        },
      }) +
      "\n" +
      attack;
    const html = renderDebugTranscript({ ...chat, title: attack }, source);
    expect(html).not.toContain(attack);
    expect(html).toContain("&lt;/pre&gt;&lt;script&gt;");
    expect(html).toContain("Invalid or incomplete JSON");
    expect(html).toContain('id="entry-2"');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(() => new Script(scripts[0]![1]!)).not.toThrow();
    const digest = createHash("sha256").update(scripts[0]![1]!).digest("base64");
    expect(TRANSCRIPT_DEBUG_CSP).toContain(`script-src 'sha256-${digest}'`);
    expect(TRANSCRIPT_DEBUG_CSP).toContain("default-src 'none'");
    expect(TRANSCRIPT_DEBUG_CSP).toContain("frame-ancestors 'none'");
    expect(TRANSCRIPT_DEBUG_CSP).not.toContain("unsafe-inline");
  });

  it("reads without changing source bytes and rejects oversized files rather than hiding entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "promi-debug-unit-"));
    roots.push(root);
    const sessionFile = join(root, "session.jsonl");
    const source = '{"type":"custom","data":"Saved diagnostic"}\n{"incomplete":';
    await writeFile(sessionFile, source);
    const html = await readDebugTranscript({ ...chat, sessionFile });
    expect(html).toContain("Saved diagnostic");
    expect(html).toContain("Invalid or incomplete JSON");
    expect(await readFile(sessionFile, "utf8")).toBe(source);
    await truncate(sessionFile, MAX_DEBUG_TRANSCRIPT_BYTES + 1);
    await expect(readDebugTranscript({ ...chat, sessionFile })).rejects.toThrow("32 MiB limit");
    expect(await readDebugTranscript({ ...chat, sessionFile: "" })).toContain(
      "No saved entries yet",
    );
  });
});
