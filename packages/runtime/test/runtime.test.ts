import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { openPromiRuntime } from "../src/node";
import { Permissions, type PermissionPolicy, type PermissionReceipt } from "../src/permissions";
import type { PromiRuntime } from "../src/runtime";

const agent = { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 12 };
const allow: PermissionPolicy = () => ({ kind: "allow", revision: "test-policy-1" });

function model(responses: FauxResponseStep[]) {
  const provider = fauxProvider({ tokensPerSecond: Infinity });
  provider.setResponses(responses);
  const models = createModels();
  models.setProvider(provider.provider);
  return models;
}
async function pending(runtime: PromiRuntime, chat: string): Promise<PermissionReceipt> {
  const conversation = await runtime.conversation(chat);
  const watch = await runtime.engine.watchDoc(Permissions, conversation.id, context);
  if (!watch) throw new Error("Missing permission document");
  try {
    const existing = watch.value.items.find((item) => item.status === "pending");
    if (existing) return existing;
    return await new Promise((resolve, reject) => {
      watch.start(async (call) => {
        if (call.kind !== "value") return;
        const item = call.value.items.find((item) => item.status === "pending");
        if (item) resolve(item);
      });
      void watch.closed.then((end) => reject(new Error(`Permission watch ended: ${end.kind}`)));
    });
  } finally { await watch.stop(); }
}

describe("native Durable profile", () => {
  it("executes a native tool, streams committed state, rejects conflicting retries and reopens history", async () => {
    const root = await mkdtemp(join(tmpdir(), "promi-durable-slice-"));
    const paths = { databaseFile: join(root, "runtime.sqlite"), lockDirectory: join(root, "core.lock") };
    let calls = 0;
    const tools = defineExtension({ name: "test.tools", tools: [defineTool({
      name: "echo", description: "Echo test text", replay: "safe", parameters: obj({ text: str() }),
      async execute(args, api) { calls++; api.output("working"); return { output: [{ type: "text", text: args.text }] }; },
    })] });
    const opened = await openPromiRuntime(paths, {
      models: model([fauxAssistantMessage(fauxToolCall("echo", { text: "hello" }), { stopReason: "toolUse" }), fauxAssistantMessage("Finished")]),
      extensions: [tools], policy: allow,
      settings: { progress: { partialIntervalMs: 0 }, retry: { maxRetries: 0 } },
    });
    try {
      await opened.runtime.create("chat-one", agent);
      const watch = await opened.runtime.watch("chat-one");
      const values: typeof watch.value[] = [];
      watch.start(async (call) => { if (call.kind === "value") values.push(call.value); });
      const submission = await opened.runtime.submit("chat-one", { type: "input", content: "Hello", requestId: "intent-1" });
      expect((await submission.wait(context)).status).toBe("done");
      await (await opened.runtime.conversation("chat-one")).waitForIdle(context);
      expect(calls).toBe(1);
      expect(values.some((value) => value.docs["pi.live"]?.run !== undefined)).toBe(true);
      const retry = await opened.runtime.submit("chat-one", { requestId: "intent-1", content: "Hello", type: "input" });
      expect(retry.id).toBe(submission.id);
      await expect(opened.runtime.submit("chat-one", { type: "input", content: "Changed", requestId: "intent-1" })).rejects.toThrow("another intent");
      expect((await opened.runtime.history("chat-one")).items.some((entry) => entry.kind === "pi.tool-result")).toBe(true);
      await watch.stop();
      await expect(openPromiRuntime(paths, { models: model([]), extensions: [tools], policy: allow })).rejects.toThrow("already open");
      await opened.close();
      const reopened = await openPromiRuntime(paths, { models: model([]), extensions: [tools], policy: allow });
      try {
        const history = (await reopened.runtime.history("chat-one")).items;
        expect(history.some((entry) => entry.model?.some((message) => message.role === "assistant" && message.content.some((block) => block.type === "text" && block.text === "Finished")))).toBe(true);
        expect((await stat(paths.databaseFile)).mode & 0o777).toBe(0o600);
        expect(calls).toBe(1);
      } finally { await reopened.close(); }
    } finally { await opened.close(); await rm(root, { recursive: true, force: true }); }
  });

  it("preserves pending human consent across close/reopen and refuses wrong-conversation decisions", async () => {
    const root = await mkdtemp(join(tmpdir(), "promi-durable-permission-"));
    const paths = { databaseFile: join(root, "runtime.sqlite"), lockDirectory: join(root, "core.lock") };
    const effectFile = join(root, "effect.txt");
    let effects = 0;
    const tool = defineTool({ name: "save", description: "Save test data", replay: "unsafe", parameters: obj({}),
      async execute() { effects++; const { writeFile } = await import("node:fs/promises"); await writeFile(effectFile, "approved"); return { output: [{ type: "text", text: "saved" }] }; },
    });
    const extensions = [defineExtension({ name: "test.save", tools: [tool] })];
    const policy: PermissionPolicy = () => ({ kind: "ask", revision: "policy-v1", summary: "Save a test file", ttlMs: 60_000 });
    const first = await openPromiRuntime(paths, { models: model([fauxAssistantMessage(fauxToolCall("save", {}), { stopReason: "toolUse" }), fauxAssistantMessage("Saved")]), extensions, policy });
    try {
      await first.runtime.create("chat-one", agent);
      await first.runtime.create("chat-two", agent);
      const request = await first.runtime.submit("chat-one", { type: "input", content: "Save", requestId: "save-intent" });
      const receipt = await pending(first.runtime, "chat-one");
      expect(effects).toBe(0);
      await expect(first.runtime.decide("chat-two", receipt.id, "allow")).rejects.toThrow("Unknown permission");
      await first.close();
      const recovered = await openPromiRuntime(paths, { models: model([fauxAssistantMessage("Saved")]), extensions, policy });
      try {
        expect((await recovered.runtime.pendingPermissions("chat-one"))[0]?.id).toBe(receipt.id);
        await recovered.runtime.decide("chat-one", receipt.id, "allow");
        recovered.runtime.resume();
        const submission = await recovered.runtime.engine.submission(request.id, context);
        expect((await submission!.wait(context)).status).toBe("done");
        await (await recovered.runtime.conversation("chat-one")).waitForIdle(context);
        expect(effects).toBe(1);
        expect(await readFile(effectFile, "utf8")).toBe("approved");
        await recovered.runtime.decide("chat-one", receipt.id, "allow");
        await expect(recovered.runtime.decide("chat-one", receipt.id, "deny")).rejects.toThrow("conflicts");
        expect(effects).toBe(1);
      } finally { await recovered.close(); }
    } finally { await first.close(); await rm(root, { recursive: true, force: true }); }
  });

  it("denies tool execution on explicit refusal and on Stop while approval is pending", async () => {
    const root = await mkdtemp(join(tmpdir(), "promi-durable-deny-"));
    let effects = 0;
    const tools = defineExtension({ name: "test.effect", tools: [defineTool({
      name: "effect", description: "Test effect", parameters: obj({}), replay: "unsafe",
      async execute() { effects++; return {}; },
    })] });
    const opened = await openPromiRuntime({ databaseFile: join(root, "runtime.sqlite"), lockDirectory: join(root, "core.lock") }, {
      models: model([fauxAssistantMessage(fauxToolCall("effect", {}), { stopReason: "toolUse" }), fauxAssistantMessage("Denied"), fauxAssistantMessage(fauxToolCall("effect", {}), { stopReason: "toolUse" })]),
      extensions: [tools], policy: () => ({ kind: "ask", revision: "v1", summary: "Test effect", ttlMs: 60_000 }),
    });
    try {
      await opened.runtime.create("chat-one", agent);
      const denied = await opened.runtime.submit("chat-one", { type: "input", content: "Do it", requestId: "denied" });
      await opened.runtime.decide("chat-one", (await pending(opened.runtime, "chat-one")).id, "deny");
      expect((await denied.wait(context)).status).toBe("done");
      const stopped = await opened.runtime.submit("chat-one", { type: "input", content: "Do it again", requestId: "stopped" });
      await pending(opened.runtime, "chat-one");
      await opened.runtime.stop("chat-one");
      expect((await stopped.wait(context)).status).toBe("unanswered");
      expect(effects).toBe(0);
    } finally { await opened.close(); await rm(root, { recursive: true, force: true }); }
  });
});
