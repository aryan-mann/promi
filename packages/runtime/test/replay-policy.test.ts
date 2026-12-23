import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { openPromiRuntime } from "../src/node";
import type { PermissionPolicy } from "../src/permissions";

it("reauthorizes a safe tool at recovered execution intent instead of trusting its old beforeTool verdict", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-durable-replay-policy-"));
  const paths = { databaseFile: join(root, "runtime.sqlite"), lockDirectory: join(root, "core.lock") };
  const started = Promise.withResolvers<void>();
  let attempts = 0;
  let revoked = false;
  const tool = defineTool({
    name: "read_checkpoint", description: "A cancellable harmless test read", replay: "safe", parameters: obj({}),
    async execute(_args, _api, ctx) {
      attempts++;
      started.resolve();
      await new Promise<void>((_resolve, reject) => {
        ctx.abortSignal?.throwIfAborted();
        ctx.abortSignal?.addEventListener("abort", () => reject(new Error("Host closed")), { once: true });
      });
      return {};
    },
  });
  const extensions = [defineExtension({ name: "test.replay", tools: [tool] })];
  const policy: PermissionPolicy = () => revoked ? { kind: "deny", revision: "revoked" } : { kind: "allow", revision: "before-revocation" };
  function models(toolCall: boolean) {
    const faux = fauxProvider({ tokensPerSecond: Infinity });
    faux.setResponses(toolCall ? [fauxAssistantMessage(fauxToolCall("read_checkpoint", {}), { stopReason: "toolUse" })] : [fauxAssistantMessage("The tool was denied after recovery")]);
    const models = createModels(); models.setProvider(faux.provider); return models;
  }
  const first = await openPromiRuntime(paths, { models: models(true), extensions, policy });
  try {
    await first.runtime.create("chat", { model: { provider: "faux", modelId: "faux-1" } });
    const input = await first.runtime.submit("chat", { type: "input", content: "Read", requestId: "read" });
    await started.promise;
    expect(attempts).toBe(1);
    await first.close();
    revoked = true;
    const reopened = await openPromiRuntime(paths, { models: models(false), extensions, policy });
    try {
      reopened.runtime.resume();
      const submission = await reopened.runtime.engine.submission(input.id, context);
      expect((await submission!.wait(context)).status).toBe("done");
      await (await reopened.runtime.conversation("chat")).waitForIdle(context);
      expect(attempts).toBe(1);
      const results = (await reopened.runtime.history("chat")).items.flatMap((entry) => entry.model ?? []).filter((message) => message.role === "toolResult");
      expect(results).toHaveLength(1);
      expect(results[0]?.isError).toBe(true);
      expect(results[0]?.content).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringContaining("denied by current policy") }));
    } finally { await reopened.close(); }
  } finally { await first.close(); await rm(root, { recursive: true, force: true }); }
});
