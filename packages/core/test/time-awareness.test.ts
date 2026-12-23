import { expect, it } from "vitest";
import { configure, context, createRegistry, defineExtension, Harness, MemoryStorage } from "@promi/runtime/native";
import { createModels, fauxAssistantMessage, fauxProvider, type FauxResponseStep } from "@promi/runtime/testing";
import type { NativePluginHost } from "@promi/runtime/plugins";
import timeAwareness from "../../built-in-plugins/time-awareness/com.promi/tools/extension.ts";
import { renderTimingContext, timeAwarenessRequestHook } from "../src/core/prompts/time-awareness.js";

function userTimingPrefix(message: ReturnType<typeof renderTimingContext>[number] | undefined) {
  if (!message || message.role !== "user" || typeof message.content === "string") return undefined;
  const first = message.content[0];
  return first?.type === "text" && first.text.startsWith("<promi-timing>") ? first.text : undefined;
}

const ctx = context.BACKGROUND_CONTEXT;
const london = Date.parse("2026-12-06T21:42:00Z");
const nextDay = Date.parse("2026-12-07T13:42:00Z");

it("prepends immutable timing blocks to user turns for travel, day rollover, and elapsed time without altering source messages", () => {
  const raw = [
    { role: "user", content: "Hi!", timestamp: london } as const,
    { role: "user", content: "Next", timestamp: nextDay } as const,
  ] as const;
  const zones = new Map([[london, "Europe/London"], [nextDay, "America/New_York"]]);

  const timed = renderTimingContext(raw, zones);
  expect(timed).toHaveLength(raw.length);
  expect(timed.some(message => message.role === "system")).toBe(false);
  expect(raw[0].content).toBe("Hi!");
  expect(raw[1].content).toBe("Next");
  expect(userTimingPrefix(timed[0])).toBe("<promi-timing>9:42pm</promi-timing>");
  expect(userTimingPrefix(timed[1])).toBe("<promi-timing>New day: 2026-12-07, Time zone changed to America/New_York, 16h 0m since last message, 8:42am</promi-timing>");
});

it("uses assistant completion, not request start, and does not invent a zero or a legacy completion", () => {
  const user = { role: "user", content: "<4s since last message> I typed this", timestamp: london } as const;
  const reply = { ...fauxAssistantMessage("Welcome"), timestamp: london + 12 };
  const next = { role: "user", content: "Next", timestamp: london + 9_000 } as const;
  const zones = new Map([[london, "Europe/London"], [next.timestamp, "Europe/London"]]);
  const raw = [user, { ...reply, durationMs: 2_500 }, next];

  const styled = renderTimingContext(raw, zones);
  expect(userTimingPrefix(styled[0])).toBe("<promi-timing>9:42pm</promi-timing>");
  expect(styled[1]).toBe(raw[1]);
  expect(userTimingPrefix(styled[2])).toBe("<promi-timing>6s since last message, 9:42pm</promi-timing>");
  expect(userTimingPrefix(renderTimingContext([user, reply, next], zones)[2])).not.toContain("since last message");
  expect(userTimingPrefix(renderTimingContext([user, { ...reply, durationMs: 10_000 }, next], zones)[2])).not.toContain("0s since last message");
});

it("keeps all prior turns byte-for-byte identical across subsequent turns for full prompt-cache stability", () => {
  const t1 = london;
  const t2 = london + 120_000;
  const t3 = london + 300_000;
  const zones = new Map([[t1, "Europe/London"], [t2, "Europe/London"], [t3, "Europe/London"]]);
  const u1 = { role: "user", content: "First", timestamp: t1 } as const;
  const a1 = { ...fauxAssistantMessage("Reply 1"), timestamp: t1 + 1_000, durationMs: 3_000 };
  const u2 = { role: "user", content: "Second", timestamp: t2 } as const;
  const a2 = { ...fauxAssistantMessage("Reply 2"), timestamp: t2 + 1_000, durationMs: 2_000 };
  const u3 = { role: "user", content: "Third", timestamp: t3 } as const;

  const turn1 = renderTimingContext([u1], zones);
  const turn2 = renderTimingContext([u1, a1, u2], zones);
  const turn3 = renderTimingContext([u1, a1, u2, a2, u3], zones);

  expect(JSON.stringify(turn2.slice(0, turn1.length))).toBe(JSON.stringify(turn1));
  expect(JSON.stringify(turn3.slice(0, turn2.length))).toBe(JSON.stringify(turn2));
});

it("adds both timing text and guidance only when selected, leaving committed messages pristine", async () => {
  const registry = createRegistry();
  const plugin = await timeAwareness({ source: { plugin: "time-awareness" }, info: { sectionPrefix: "plugin_test_" } } as NativePluginHost);
  registry.install(defineExtension({ ...plugin, hooks: [timeAwarenessRequestHook(() => {})] }));
  const models = createModels(); const faux = fauxProvider({ tokensPerSecond: Infinity }); models.setProvider(faux.provider);
  let tick = 0;
  const harness = await Harness.open(new MemoryStorage(), { registry, models, now: () => london + tick++, settings: { retry: { maxRetries: 0 } } }, ctx);
  try {
    const chat = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [plugin] } });
    const capture: { messages: string; systemCount: number; userTiming?: string; timeSection?: string }[] = [];
    const response: FauxResponseStep = input => {
      let timeSection: string | undefined;
      for (const message of input.messages) {
        if (message.role === "system" && message.sections && "plugin_test_time_awareness" in message.sections) {
          timeSection = message.sections.plugin_test_time_awareness ?? undefined;
        }
      }
      const lastUser = [...input.messages].reverse().find(m => m.role === "user");
      capture.push({
        messages: JSON.stringify(input.messages.filter(message => message.role !== "system")),
        systemCount: input.messages.filter(message => message.role === "system").length,
        userTiming: userTimingPrefix(lastUser),
        ...(timeSection ? { timeSection } : {}),
      });
      return fauxAssistantMessage("Hello there");
    };
    const send = async (text: string) => {
      faux.setResponses([response]);
      expect((await (await chat.submit({ type: "input", content: text, entry: { kind: "promi.user-clock", data: { messageTimezone: "Europe/London" } } }, ctx)).wait(ctx)).status).toBe("done");
      await chat.waitForIdle(ctx);
    };
    await send("Hi!");
    expect(capture[0]?.timeSection).toContain("Time Awareness");
    expect(capture[0]?.userTiming).toBe("<promi-timing>9:42pm</promi-timing>");
    expect(capture[0]?.messages).toContain('"text":"Hi!"');
    const entries = await chat.entries({}, 20, undefined, ctx);
    const user = entries.items.find(entry => entry.kind === "promi.user-clock");
    expect(user?.model?.[0]).toMatchObject({ role: "user", content: "Hi!" });
    await chat.commit(tx => configure(tx, chat.id, { extensions: [] }), ctx);
    await send("Still there?");
    const after = await chat.context(ctx);
    expect(after.messages.filter(message => message.role === "user").at(-1)).toMatchObject({ content: "Still there?" });
    expect(capture[1]?.userTiming).toBeUndefined();
    expect(capture[1]?.timeSection).toBeUndefined();
  } finally { await harness.close(ctx); }
});
