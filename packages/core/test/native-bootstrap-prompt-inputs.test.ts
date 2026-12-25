import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { context } from "@promi/runtime/native";
import { fauxAssistantMessage, fauxProvider, type FauxResponseStep } from "@promi/runtime/testing";
import { afterEach, expect, it, vi } from "vitest";
import { openPluginlessNativeApplication } from "../src/core/lifecycle/bootstrap.js";

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  try { for (const dispose of disposals.splice(0).reverse()) await dispose(); }
  finally { vi.unstubAllEnvs(); }
});

/** The system prompt the provider actually received: base content plus its named sections. */
function promptProbe(seen: string[], answer: string): FauxResponseStep {
  return input => {
    const sections = new Map<string, string>(), base: string[] = [];
    for (const message of input.messages) {
      if (message.role !== "system") continue;
      base.push(typeof message.content === "string" ? message.content : message.content.map(block => block.text).join("\n"));
      for (const [key, value] of Object.entries(message.sections ?? {})) { if (value === null) sections.delete(key); else sections.set(key, value); }
    }
    seen.push([...base, ...sections.values()].join("\n"));
    return fauxAssistantMessage(answer);
  };
}

it("tells project threads and forks who they work for, and lists roots in a stable order", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "promi-prompt-inputs-")));
  disposals.push(() => rm(home, { recursive: true, force: true }));
  vi.stubEnv("HOME", home);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("PROMI_MAIN_CHAT_GREETING", "0");
  const paths = createAppPaths({ home, env: { PROMI_PROFILE_HOME: join(home, "profile"), PROMI_SHARED_AGENTS_DIR: join(home, "agents"), PROMI_RUNTIME_REGISTRY_DIR: join(home, "registry") } });
  const model = fauxProvider({ tokensPerSecond: Infinity, models: [{ id: "prompt-test" }] });
  const app = await openPluginlessNativeApplication({ paths, scriptedProviders: [model.provider] });
  disposals.push(app.close);
  await app.service.updateModelProvider(model.provider.id, { enabled: true });
  await app.modelSettings.selectModel(model.provider.id, "prompt-test");
  const ref = { provider: model.provider.id, id: "prompt-test" };
  const seen: string[] = [];
  const ask = async (id: string, text: string) => {
    await app.service.configureChat(id, ref);
    model.setResponses([promptProbe(seen, `Answer to ${text}`)]);
    await app.service.submitSessionMessage(id, { text, images: [] });
    await (await app.runtime.conversation(id)).waitForIdle(context.withAbortSignal(AbortSignal.timeout(5_000), context.BACKGROUND_CONTEXT));
    return seen.at(-1)!;
  };

  const project = await app.service.createProject({ name: "Launch", instructions: "" });
  const thread = await app.service.createProjectThread(project.id, { name: "research", title: "Research", goal: "", autostart: false });
  const threadPrompt = await ask(thread.chatId, "Start research");
  expect(threadPrompt).toContain(`Project "Launch" ("${project.id}")`);
  expect(threadPrompt).toContain(`coordinator "${project.coordinatorChatId}"`);
  expect(threadPrompt).toContain(`Thread "research" works in`);
  expect(threadPrompt).toContain(paths.reviewsDatabaseFile);
  expect(threadPrompt).toContain("## Inline displays");
  expect(threadPrompt).not.toContain('<promi:ui version="1"');
  const roots = [...threadPrompt.matchAll(/^- "([^"]+)" \((?:read|read-write)\)$/gmu)].map(match => match[1]!);
  expect(roots.length).toBeGreaterThan(1);
  expect(roots).toEqual([...roots].sort());
  // Byte-stable across turns while durable inputs are unchanged.
  expect(await ask(thread.chatId, "Continue research")).toBe(threadPrompt);

  const lease = await app.service.createSession({ name: "Original" });
  disposals.push(() => lease.release());
  await ask(lease.runtime.sessionId, "Original question");
  const fork = await app.service.forkChat(lease.runtime.sessionId, "");
  expect(await ask(fork.id, "Forked question")).toContain(`Fork of "${lease.runtime.sessionId}"`);
});
