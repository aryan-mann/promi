import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection, respondToInteraction, updateSecurityPolicies } from "@promi/client";
import { createAppPaths } from "@promi/config";
import { context } from "@promi/runtime/native";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@promi/runtime/testing";
import { expect, it, vi } from "vitest";
import { openPluginlessNativeApplication } from "../src/core/lifecycle/bootstrap.js";

it("settles human approvals across direct, gateway and Code mode calls in a scratch profile", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "promi-approval-paths-")));
  const paths = createAppPaths({ home, env: { PROMI_PROFILE_HOME: join(home, "profile"), PROMI_SHARED_AGENTS_DIR: join(home, "agents"), PROMI_RUNTIME_REGISTRY_DIR: join(home, "registry") } });
  const modelId = "approval-fixture";
  const model = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: modelId }] });
  vi.stubEnv("HOME", home);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("PROMI_MAIN_CHAT_GREETING", "0");
  try {
    const app = await openPluginlessNativeApplication({ paths, scriptedProviders: [model.provider] });
    try {
      const { webSocketUrl } = app.connection;
      if (!webSocketUrl) throw new Error("Scratch listener did not start");
      const connection = { ...app.connection, webSocketUrl };
      const ref = { provider: model.provider.id, id: modelId };
      await app.service.updateModelProvider(ref.provider, { enabled: true });
      const settings = await fetchCoreStateSection(connection, "settings");
      if (settings.section !== "settings") throw new Error("Missing scratch settings");
      const security = settings.state.security.policies;
      await updateSecurityPolicies(connection, { ...security, activePolicyIds: [...security.activePolicyIds, "scratch-approval"], policies: [...security.policies, {
        id: "scratch-approval", name: "Ask before scratch writes", rules: [{ id: "ask-write", tools: ["write"], effect: "ask", when: true }],
      }] });
      const client = await ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
      try {
        const chat = await ChatSession.create(client, { name: "Scratch approvals", model: ref });
        const pending = async () => {
          const envelope = await fetchCoreStateSection(connection, "activity");
          if (envelope.section !== "activity") throw new Error("Missing scratch activity");
          return envelope.state.interactions.find(i => i.sessionId === chat.id && i.kind === "confirm" && i.message?.startsWith("write\n"));
        };
        for (const wrapper of ["write", "call_tools", "codemode"] as const) {
          for (const action of ["allow", "deny", "dismiss", ...(wrapper === "codemode" ? ["timeout"] : []), ...(wrapper === "call_tools" ? ["stop"] : [])]) {
            const id = `${wrapper}-${action}`, path = join(paths.workspaceDir, `${id}.txt`);
            const args = { path, content: "approved scratch bytes" };
            const input: Parameters<typeof fauxToolCall>[1] = wrapper === "write" ? args : wrapper === "call_tools" ? { tool: { name: "write" }, parameters: args } : {
              code: `${action === "timeout" ? '// @options: {"timeout_ms": 1500}\n' : ""}text(await tools.write(${JSON.stringify(args)}));`,
            };
            model.setResponses([
              fauxAssistantMessage(fauxToolCall(wrapper, input, { id }), { stopReason: "toolUse" }),
              fauxAssistantMessage(`SETTLED ${id}`),
            ]);
            await chat.submit(`Exercise ${id}`);
            await expect.poll(async () => (await pending())?.id, { timeout: 3_000, interval: 25 }).toBeTruthy();
            const receipt = await pending();
            if (!receipt) throw new Error(`Missing approval for ${id}`);
            if (action === "stop") await chat.abort();
            else if (action === "dismiss") await respondToInteraction(connection, { kind: "cancel", interactionId: receipt.id });
            else if (action !== "timeout") await respondToInteraction(connection, { kind: "confirm", confirmed: action === "allow", interactionId: receipt.id });
            const conversation = await app.runtime.conversation(chat.id);
            await conversation.waitForIdle(context.withAbortSignal(AbortSignal.timeout(4_000), context.BACKGROUND_CONTEXT));
            expect(await pending(), id).toBeUndefined();
            const trajectory = (await app.service.getSessionTrajectory(chat.id)).items;
            const outcome = trajectory.find(item => item.role === "tool" && item.toolCallId === id);
            if (!outcome || outcome.role !== "tool") throw new Error(`Missing tool outcome for ${id}`);
            const output = JSON.stringify(outcome.content);
            expect(outcome.isError, id).toBe(action !== "allow");
            const messages: Record<string, string> = {
              deny: "Permission was denied. The tool did not run.",
              dismiss: "The approval request was cancelled. The tool did not run.",
              timeout: "Script timed out:",
              stop: "Tool call_tools was aborted",
            };
            const expected = messages[action];
            if (expected) expect(output.split(expected), id).toHaveLength(2);
            if (action === "timeout") expect(output).toContain("write (cancelled)");
            if (action === "stop") expect(JSON.stringify(trajectory)).not.toContain(`SETTLED ${id}`);
            await expect(respondToInteraction(connection, { kind: "confirm", confirmed: true, interactionId: receipt.id }), id).rejects.toThrow();
            if (action === "allow") expect(await readFile(path, "utf8"), id).toBe(args.content);
            else await expect(access(path), id).rejects.toMatchObject({ code: "ENOENT" });
          }
        }
      } finally { await client.dispose(); }
    } finally { await app.close(); }
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);
