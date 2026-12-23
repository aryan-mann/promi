// UNRUN: isolated artifacts; parent runs against the pinned native cohort after adoption.
import { describe, expect, it } from "vitest";
import { configure, context, createRegistry, defineExtension, defineTool, Harness, MemoryStorage, schema, type ConversationId } from "@promi/runtime/native";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@promi/runtime/testing";
import { createNativePrompts, type NativePromptSnapshot } from "../src/core/prompts/prompts.js";

const ctx = context.BACKGROUND_CONTEXT;
function snapshot(): NativePromptSnapshot {
  return {
    principal: { kind: "chat", chatId: "main-product-id", main: true, temporary: false, automation: false },
    environment: "web", sandbox: "protected", roots: [{ path: "/scratch/workspace", access: "read-write" }],
    userInformation: "# Confirmed user\nPrefers concise answers.\n",
    skills: [{ name: "start-of-chat", description: "Read first in each new chat", filePath: "/scratch/skills/start-of-chat/SKILL.md" }],
    resources: [{ source: "disabled", enabled: false, allowed: true, guidance: "DISABLED-GUIDANCE", skills: [{ name: "disabled-skill", description: "DISABLED-SKILL", filePath: "/disabled" }] },
      { source: "allowed", enabled: true, allowed: true, guidance: "ENABLED-RESOURCE" },
      { source: "wrong-source", enabled: true, allowed: false, guidance: "OTHER-SOURCE-SECRET" }],
    reviewDatabaseFile: "/scratch/profile/state/reviews.sqlite", messageUiGuide: "Approved component: promi:ui with promi:submit",
    authenticationEntry: "Settings → Models",
  };
}
/** Replay the actual faux provider's positional native system sections, not a source assertion. */
function contextProbe(received: { prompt: string; offered: string[] }[], response: ReturnType<typeof fauxAssistantMessage>): FauxResponseStep {
  return input => {
    const sections = new Map<string, string>(); const base: string[] = []; const tools = new Set<string>();
    for (const message of input.messages) {
      if (message.role !== "system") continue;
      base.push(typeof message.content === "string" ? message.content : message.content.map(x => x.text).join("\n"));
      for (const [key, value] of Object.entries(message.sections ?? {})) {
        if (value === null) sections.delete(key); else sections.set(key, value);
      }
      for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
    }
    received.push({ prompt: [...base, ...sections.values()].join("\n"), offered: [...tools] });
    return response;
  };
}

async function fixture() {
  let data = snapshot(), reads = 0;
  const byConversation = new Map<ConversationId, NativePromptSnapshot>();
  const composition = createNativePrompts({ read(input) { reads++; return byConversation.get(input.conversationId) ?? data; } });
  const registry = createRegistry();
  for (const extension of composition.extensions) registry.install(extension);
  const provider = fauxProvider({ tokensPerSecond: Infinity }); const models = createModels(); models.setProvider(provider.provider);
  const harness = await Harness.open(new MemoryStorage(), { registry, models, settings: { retry: { maxRetries: 0 } } }, ctx);
  const conversation = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 8 } });
  async function run(steps: FauxResponseStep[]) {
    provider.setResponses(steps);
    expect((await (await conversation.submit({ type: "input", content: "Exercise prompt composition" }, ctx)).wait(ctx)).status).toBe("done");
    await conversation.waitForIdle(ctx);
  }
  return { registry, provider, harness, conversation, byConversation, run, reads: () => reads,
    setData(next: NativePromptSnapshot) { data = next; },
    async close() { await harness.close(ctx); await composition.close(); },
  };
}

describe("native prompts / real Harness + faux provider (UNRUN)", () => {
  it("composes stable metadata, omits disabled resources, changes only after supplied product metadata changes, and keeps history reads passive", async () => {
    const f = await fixture(), seen: { prompt: string; offered: string[] }[] = [];
    try {
      await f.run([contextProbe(seen, fauxAssistantMessage("First"))]);
      const first = seen[0]!.prompt;
      expect(first).toContain("Main Chat"); expect(first).toContain("start-of-chat");
      expect(first).toContain("ENABLED-RESOURCE"); expect(first).not.toContain("DISABLED-GUIDANCE");
      expect(first).not.toContain("DISABLED-SKILL"); expect(first).not.toContain("OTHER-SOURCE-SECRET");
      expect(first).toContain("/scratch/profile/state/reviews.sqlite"); expect(first).toContain("exactly matches");
      expect(first).toContain("Do not save or research new user information automatically");
      expect(first).toContain("host-only entry"); expect(first).toContain("Do not ask for secrets");
      await f.run([contextProbe(seen, fauxAssistantMessage("Second"))]);
      expect(seen[1]!.prompt).toBe(first);
      const readCount = f.reads();
      await f.conversation.entries({}, 100, undefined, ctx); await f.conversation.context(ctx);
      expect(f.reads()).toBe(readCount); // Storage context reads do not render prompts or activate code.
      const changed = snapshot(); changed.userInformation = "# Updated by human"; changed.resources = [];
      f.setData(changed);
      await f.run([contextProbe(seen, fauxAssistantMessage("Third"))]);
      expect(seen[2]!.prompt).toContain("# Updated by human"); expect(seen[2]!.prompt).not.toContain("ENABLED-RESOURCE");
    } finally { await f.close(); }
  });

  it("finds hidden tools through the fixed gateway and runs them through QuickJS nested execution, with models disabled", async () => {
    const f = await fixture(), seen: { prompt: string; offered: string[] }[] = []; let calls = 0;
    f.registry.install(defineExtension({ name: "test.echo", tools: [defineTool({ name: "echo_native", deferred: true,
      description: "Echo native verification text", parameters: schema.obj({ text: schema.str() }), replay: "safe",
      async execute(args) { calls++; return { output: [{ type: "text", text: args.text }] }; },
    })] }));
    try {
      await f.run([
        contextProbe(seen, fauxAssistantMessage(fauxToolCall("search_tools", { query: "echo native verification" }), { stopReason: "toolUse" })),
        contextProbe(seen, fauxAssistantMessage(fauxToolCall("codemode", { code: "text(await tools.echo_native({text:'NESTED-OK'})); text(typeof models);" }), { stopReason: "toolUse" })),
        contextProbe(seen, fauxAssistantMessage("Finished")),
      ]);
      // The provider tool list never changes: hidden tools stay hidden and run through code mode.
      expect(seen[0]!.offered).toContain("search_tools"); expect(seen[0]!.offered).not.toContain("echo_native");
      expect(seen[1]!.offered).toEqual(seen[0]!.offered); expect(calls).toBe(1);
      expect(seen[0]!.prompt).toContain("models:false");
      const entries = await f.conversation.entries({}, 100, undefined, ctx);
      const output = entries.items.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult").flatMap(m => m.content).filter(c => c.type === "text").map(c => c.text).join("\n");
      expect(output).toContain("NESTED-OK"); expect(output).toContain("undefined");
    } finally { await f.close(); }
  });

  it("gives a genuine task-owned child restricted prompts despite mapping to Main Chat", async () => {
    const f = await fixture(), seen: { prompt: string; offered: string[] }[] = [];
    f.registry.install(defineExtension({ name: "test.delegate", tools: [defineTool({ name: "delegate_test", parameters: schema.obj({}), description: "Native test child", replay: "unsafe",
      async execute(_args, api, context) {
        const child = await api.commit(async tx => {
          const record = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
          await configure(tx, record.id, { tools: [], modelTools: [], instructions: "Only inspect assigned inputs." });
          return record.id;
        }, context);
        // Host-owned principal lookup. Provenance maps to Main Chat, authority deliberately does not.
        f.byConversation.set(child, { ...snapshot(), principal: { kind: "child", childId: "worker-1", parentChatId: "main-product-id", role: "worker", assignment: "Inspect only", roots: [{ path: "/scratch/worker", access: "read" }] }, resources: [], messageUiGuide: undefined });
        const handle = (await api.conversation(child, context))!;
        const result = await (await handle.submit({ type: "input", content: "Inspect" }, context)).wait(context);
        return { output: [{ type: "text", text: result.status }] };
      },
    })] }));
    try {
      await f.run([
        contextProbe(seen, fauxAssistantMessage(fauxToolCall("delegate_test", {}), { stopReason: "toolUse" })),
        contextProbe(seen, fauxAssistantMessage("Child done")),
        contextProbe(seen, fauxAssistantMessage("Parent done")),
      ]);
      const child = seen[1]!;
      expect(child.prompt).toContain("Delegated worker"); expect(child.prompt).toContain("inherit none");
      expect(child.prompt).toContain("/scratch/worker"); expect(child.prompt).not.toContain("/scratch/workspace");
      expect(child.prompt).not.toContain("## Skills"); expect(child.prompt).not.toContain("## Local Review Discussions");
      expect(child.prompt).not.toContain("This is Main Chat"); expect(child.prompt).not.toContain("Main Chat can create freely");
      expect(child.prompt).not.toContain("# Confirmed user"); // A copied parent snapshot confers no profile grant.
      expect(child.offered).toEqual([]);
    } finally { await f.close(); }
  });

  it("retains project/subthread human acceptance gates and suppresses organizational startup in automated/temporary contexts", async () => {
    const f = await fixture(), seen: { prompt: string; offered: string[] }[] = [];
    try {
      const project = snapshot(); project.principal = { kind: "chat", chatId: "thread", main: false, temporary: false, automation: false,
        project: { projectId: "p", projectName: "Test", directory: "/scratch/project", coordinatorChatId: "coordinator", role: "thread", threadName: "Feature", threadDirectory: "/scratch/project/threads/feature" } };
      f.setData(project); await f.run([contextProbe(seen, fauxAssistantMessage("Project"))]);
      expect(seen[0]!.prompt).toContain("Read promi://connections.md directly");
      expect(seen[0]!.prompt).toContain("use that exact endpoint");
      expect(seen[0]!.prompt).toContain("human user is clearly satisfied"); expect(seen[0]!.prompt).toContain("to=project");
      const nested = snapshot(); nested.principal = { kind: "chat", chatId: "sub", main: false, temporary: false, automation: false, parent: { chatId: "sub", parentChatId: "ordinary", relation: "subthread" } };
      f.setData(nested); await f.run([contextProbe(seen, fauxAssistantMessage("Sub"))]); expect(seen[1]!.prompt).toContain("to=parent");
      const automated = snapshot(); automated.principal = { kind: "chat", chatId: "run", main: false, temporary: false, automation: true };
      f.setData(automated); await f.run([contextProbe(seen, fauxAssistantMessage("Run"))]);
      expect(seen[2]!.prompt).not.toContain("## MCP setup");
      expect(seen[2]!.prompt).toContain("non-interactive automation"); expect(seen[2]!.prompt).not.toContain("## Skills");
      const temporary = snapshot(); temporary.principal = { kind: "chat", chatId: "temp", main: false, temporary: true, automation: false };
      f.setData(temporary); await f.run([contextProbe(seen, fauxAssistantMessage("Temp"))]);
      expect(seen[3]!.prompt).toContain("Do not title, describe, archive"); expect(seen[3]!.prompt).not.toContain("## Skills");
    } finally { await f.close(); }
  });
});
