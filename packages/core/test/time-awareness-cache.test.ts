import { expect, it } from "vitest";
import { getCurrentSystemPrompt, normalizeContext, resolveTranscript, type Context } from "@earendil-works/pi-ai";
import { renderTimingContext } from "../src/core/prompts/time-awareness.js";

const t0 = Date.parse("2026-12-06T21:42:00Z");
const t1 = Date.parse("2026-12-06T21:44:00Z");
const t2 = Date.parse("2026-12-06T21:49:00Z");

it("preserves byte-identical leading system prompt and full prior transcript prefix through pi-ai resolveTranscript", () => {
  const systemMsg = { role: "system" as const, content: "You are Promi.", timestamp: t0 - 1_000 };
  const zones = new Map([[t0, "Europe/London"], [t1, "Europe/London"], [t2, "Europe/London"]]);
  const u1 = { role: "user" as const, content: [{ type: "text" as const, text: "Look at this" }, { type: "image" as const, data: "AQID", mimeType: "image/png" }], timestamp: t0 };
  const a1 = { role: "assistant" as const, content: [{ type: "text" as const, text: "Looks great" }], api: "anthropic-messages", provider: "anthropic", model: "claude-opus-4-6", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" as const, timestamp: t0 + 500, durationMs: 2_000 };
  const u2 = { role: "user" as const, content: "Follow-up", timestamp: t1 };
  const a2 = { ...a1, content: [{ type: "text" as const, text: "Reply 2" }], timestamp: t1 + 500, durationMs: 1_500 };
  const u3 = { role: "user" as const, content: "Third turn", timestamp: t2 };

  const resolve = (messages: Parameters<typeof renderTimingContext>[0]) => {
    const timed = renderTimingContext(messages, zones);
    const ctx: Context = { messages: [systemMsg, ...timed] };
    const resolved = resolveTranscript(normalizeContext(ctx), false);
    return {
      systemPrompt: getCurrentSystemPrompt(ctx.messages),
      resolved,
    };
  };

  const r1 = resolve([u1]);
  const r2 = resolve([u1, a1, u2]);
  const r3 = resolve([u1, a1, u2, a2, u3]);

  // Leading system prompt never changes across turns.
  expect(r1.systemPrompt).toBe("You are Promi.");
  expect(r2.systemPrompt).toBe("You are Promi.");
  expect(r3.systemPrompt).toBe("You are Promi.");
  expect(getCurrentSystemPrompt(r1.resolved.messages)).toBe("You are Promi.");
  expect(getCurrentSystemPrompt(r2.resolved.messages)).toBe("You are Promi.");
  expect(getCurrentSystemPrompt(r3.resolved.messages)).toBe("You are Promi.");

  // Entire prior resolved transcript prefix stays byte-for-byte identical across turns!
  expect(JSON.stringify(r2.resolved.messages.slice(0, r1.resolved.messages.length))).toBe(JSON.stringify(r1.resolved.messages));
  expect(JSON.stringify(r3.resolved.messages.slice(0, r2.resolved.messages.length))).toBe(JSON.stringify(r2.resolved.messages));

  // Image block is preserved alongside the prepended timing block.
  const firstUser = r1.resolved.messages.find(m => m.role === "user");
  expect(firstUser?.role).toBe("user");
  if (firstUser?.role === "user" && Array.isArray(firstUser.content)) {
    expect(firstUser.content[0]).toEqual({ type: "text", text: "<promi-timing>9:42pm</promi-timing>" });
    expect(firstUser.content[2]).toEqual({ type: "image", data: "AQID", mimeType: "image/png" });
  }
});
