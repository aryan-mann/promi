import { describe, expect, it } from "vitest";
import type { CompactionModelSettings } from "@promi/protocol";
import { context, createRegistry, Harness, MemoryStorage, type Conversation, type EntryRecord } from "@promi/runtime/native";
import { createModels, fauxAssistantMessage, fauxProvider } from "@promi/runtime/testing";
import { createNativeCompactionModel, serializeCompactionSource } from "../src/core/chats/compaction-model.js";

const ctx = context.BACKGROUND_CONTEXT;

async function fixture(settings: CompactionModelSettings, allowed = true) {
  const warnings: string[] = [];
  const registry = createRegistry();
  registry.install(createNativeCompactionModel({ settings: () => settings, allowed: () => allowed, warn: message => warnings.push(message) }));
  const provider = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: "chat-model", reasoning: true }, { id: "summary-model", reasoning: true }] });
  const models = createModels(); models.setProvider(provider.provider);
  const harness = await Harness.open(new MemoryStorage(), { registry, models, settings: { retry: { maxRetries: 0 }, compaction: { keepRecentTokens: 1 } } }, ctx);
  const conversation = await harness.root(ctx, { agent: { model: { provider: provider.provider.id, modelId: "chat-model" }, thinkingLevel: "high", maxTurns: 4 } });
  for (const answer of ["First answer", "Second answer"]) {
    provider.setResponses([fauxAssistantMessage(answer)]);
    expect((await (await conversation.submit({ type: "input", content: `Question before ${answer}` }, ctx)).wait(ctx)).status).toBe("done");
    await conversation.waitForIdle(ctx);
  }
  const summaries: { model: string; reasoning: string | undefined }[] = [];
  return { harness, provider, conversation, warnings, summaries,
    summarizeWith(first?: "error") {
      let calls = 0;
      provider.setResponses([0, 1].map(() => (_context, options, _state, model) => {
        summaries.push({ model: model.id, reasoning: options?.reasoning });
        return calls++ === 0 && first === "error"
          ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider unavailable" })
          : fauxAssistantMessage(`Summary written by ${model.id}`);
      }));
    },
  };
}

async function compactedSummary(conversation: Conversation, harness: Harness) {
  const task = await conversation.compact(undefined, ctx);
  await harness.waitForTask(task, ctx);
  await conversation.waitForIdle(ctx);
  const entries: readonly EntryRecord[] = (await conversation.entries({ order: "descending" }, 50, undefined, ctx)).items;
  const compaction = entries.find(entry => entry.kind === "pi.compaction");
  const message = compaction?.model?.find(m => m.role === "user");
  return message && typeof message.content !== "string" ? message.content.map(block => block.type === "text" ? block.text : "").join("") : message?.content;
}

describe("core.compaction model", () => {
  it("writes the summary with the configured model and effort", async () => {
    const f = await fixture({ model: "faux/summary-model", thinking: "low" });
    try {
      f.summarizeWith();
      expect(await compactedSummary(f.conversation, f.harness)).toContain("Summary written by summary-model");
      expect(f.summaries).toEqual([{ model: "summary-model", reasoning: "low" }]);
      expect(f.warnings).toEqual([]);
    } finally { await f.harness.close(ctx); }
  });

  it("applies the configured effort to the chat's own model when no model is chosen", async () => {
    const f = await fixture({ model: "", thinking: "minimal" });
    try {
      f.summarizeWith();
      expect(await compactedSummary(f.conversation, f.harness)).toContain("Summary written by chat-model");
      expect(f.summaries).toEqual([{ model: "chat-model", reasoning: "minimal" }]);
    } finally { await f.harness.close(ctx); }
  });

  it("falls back to the chat's own model with a warning when the configured model fails", async () => {
    const f = await fixture({ model: "faux/summary-model", thinking: "inherit" });
    try {
      f.summarizeWith("error");
      expect(await compactedSummary(f.conversation, f.harness)).toContain("Summary written by chat-model");
      expect(f.summaries.map(s => s.model)).toEqual(["summary-model", "chat-model"]);
      expect(f.summaries[0]!.reasoning).toBe("high"); // inherit uses the chat's effort
      expect(f.warnings).toEqual(["Compaction used the chat's own model: the compaction model returned no summary."]);
    } finally { await f.harness.close(ctx); }
  });

  it("does not call a model that Settings no longer allows", async () => {
    const f = await fixture({ model: "faux/summary-model", thinking: "inherit" }, false);
    try {
      f.summarizeWith();
      expect(await compactedSummary(f.conversation, f.harness)).toContain("Summary written by chat-model");
      expect(f.summaries.map(s => s.model)).toEqual(["chat-model"]);
      expect(f.warnings).toHaveLength(1);
    } finally { await f.harness.close(ctx); }
  });

  it("serializes the summarized conversation without thinking and with bounded tool output", () => {
    const text = serializeCompactionSource([
      { role: "user", content: "Find the bug", timestamp: 1 },
      { role: "assistant", content: [{ type: "thinking", thinking: "secret plan" }, { type: "text", text: "Looking" }, { type: "toolCall", id: "1", name: "read", arguments: { path: "/a.ts" } }],
        api: "faux", provider: "faux", model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: 2 },
      { role: "toolResult", toolCallId: "1", toolName: "read", content: [{ type: "text", text: "x".repeat(2_010) }], isError: false, timestamp: 3 },
    ]);
    expect(text).toContain("[User]: Find the bug");
    expect(text).toContain("[Assistant]: Looking");
    expect(text).toContain('[Assistant tool calls]: read(path="/a.ts")');
    expect(text).toContain("[... 10 more characters truncated]");
    expect(text).not.toContain("secret plan");
  });
});
