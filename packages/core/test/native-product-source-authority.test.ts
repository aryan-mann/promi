import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import { AssistantEntry, context, defineDoc, defineExtension, defineTool, hook, ToolTask, type TaskId } from "@promi/runtime/native";
import { afterEach, expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";

// Kernel/source-boundary tests, NOT full ProductOwnership/service integration.
// Actual SQLite, SessionStore, mandatory permissions, Models and native ToolTask.
// The committed assistant entry is a low-level native task fixture; no model runs.
const ctx = context.BACKGROUND_CONTEXT;
const closes: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-product-source-"));
  closes.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  closes.push(() => config.close());
  const store = SessionStore.load(paths.databaseFile);
  closes.push(() => store.close());
  store.upsert({ id: "source", kind: "chat", sessionFile: "", title: "Source", createdAt: 1, updatedAt: 1 });
  const models = new NativeModels(new NativeModelAuth(config, new PrivateCredentialSlots(config)), {
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  closes.push(() => models.close());
  const authority = new NativePrivateAuthority(models);
  closes.push(() => authority.close());
  const entered = gate(), release = gate();
  let factories = 0;
  const tool = defineTool({ name: "source_fixture", description: "Source boundary fixture", replay: "unsafe",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async (_args, api) => {
      // Actual authenticated native API, original real Models identity retained.
      const original = api.models;
      const first = authority.retainSource(api.taskId, "compiled-product-source", signal => {
        factories++;
        const registration = opened.runtime.captureProductRegistration(tool.name);
        const stamp = store.productRoleEpoch("source");
        const check = () => { signal.throwIfAborted(); registration.assertCurrent();
          if (!store.get("source") || store.productRoleEpoch("source") !== stamp) throw new Error("Product role changed"); };
        return { signal: registration.signal, assertCurrent: check, assertFresh: async () => { check(); }, dispose() {} };
      });
      // A second resolver/factory must borrow the original, not renew authority.
      const again = authority.retainSource(api.taskId, "compiled-product-source", () => { throw new Error("Must not recapture"); });
      expect(again).toBe(first); expect(api.models).toBe(original);
      await first.assertFresh();
      return { output: [{ type: "text", text: "SOURCE_ACCEPTED" }] };
    },
  });
  const extension = defineExtension({ name: "promi.product-tools", tools: [tool], hooks: [hook(ToolTask, {
    afterTool: async (_call, result) => { entered.resolve(); await release.promise; return result; },
  })] });
  const opened = await openPromiRuntime({ databaseFile: join(root, "kernel", "session.sqlite"), lockDirectory: join(root, "lock") }, {
    models: models.models, extensions: [extension], policy: () => ({ kind: "allow", revision: "source-fixture" }),
    beginModelOperation: authority.beginModelOperation, modelOperationLifetimeMs: 10,
  });
  closes.push(() => opened.close());
  const conversation = await opened.runtime.create("source", { cwd: root });
  const start = () => opened.runtime.engine.commit(async tx => {
    const entry = await tx.appendEntry(AssistantEntry, conversation.id, { model: [{ role: "assistant", content: [{ type: "toolCall", id: "source-call", name: tool.name, arguments: {} }],
      api: "openai-responses", provider: "openai", model: "fixture", stopReason: "toolUse", timestamp: 0,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }] });
    return tx.createTask(ToolTask, { kind: "model", assistant: entry.id, callId: "source-call" }, { conversationId: conversation.id, ownership: { kind: "conversation" } });
  }, ctx);
  const run = async () => { const id = await start(); opened.runtime.resume(); await entered.promise; return id; };
  const accepted = async () => JSON.stringify((await conversation.entries({ order: "ascending" }, 100, undefined, ctx)).items).includes("SOURCE_ACCEPTED");
  const finish = async (id: TaskId) => { release.resolve(); await opened.runtime.engine.waitForTask(id, ctx); await opened.runtime.engine.waitForIdle(ctx); };
  return { opened, authority, store, extension, run, finish, accepted, factories: () => factories };
}

it("retains real compiled source after execute through awaited afterTool, without starting model use", async () => {
  const f = await fixture(); const id = await f.run();
  try {
    await new Promise(r => setTimeout(r, 40));
    expect((await f.opened.runtime.engine.getTask(id, ctx))?.modelOperation?.used).toBe(false);
    f.store.patch("source", { title: "Unrelated title" });
    f.store.upsert({ id: "unrelated", kind: "chat", sessionFile: "", title: "Other", createdAt: 2, updatedAt: 2 });
  } finally { await f.finish(id); }
  expect(await f.accepted()).toBe(true); expect(f.factories()).toBe(1);
}, 120_000);

it("compiled registration A -> absent -> SAME object denies posthook result and poisons retry", async () => {
  const f = await fixture(); const id = await f.run();
  try { f.opened.runtime.uninstall(f.extension); f.opened.runtime.install(f.extension); }
  finally { await f.finish(id); }
  expect(await f.accepted()).toBe(false);
  expect(() => f.authority.retainSource(id, "compiled-product-source", () => { throw new Error("Must not renew"); })).toThrow();
  expect(f.factories()).toBe(1);
}, 120_000);

it("actual SQLite source role A -> B -> A cannot rebaseline after afterTool wait", async () => {
  const f = await fixture(); const id = await f.run();
  try { f.store.patch("source", { temporary: true }); f.store.patch("source", { temporary: false }); }
  finally { await f.finish(id); }
  expect(f.store.get("source")?.temporary).toBe(false);
  expect(await f.accepted()).toBe(false);
}, 120_000);

it("native writer rejects a real role revocation AFTER the callback last line", async () => {
  const f = await fixture();
  const conversation = await f.opened.runtime.conversation("source");
  let armed = false;
  const counter = defineDoc<{ value: number }>({ kind: "fixture.source-writer", version: 1,
    scope: "conversation", history: "latest", fork: "initial", initial: () => ({ value: 0 }),
    checkpointWhen: () => { if (armed) f.store.patch("source", { temporary: true }); return true; },
  });
  await conversation.commit(async tx => { await tx.doc(counter, conversation.id); }, ctx);
  const stamp = f.store.productRoleEpoch("source");
  const check = () => { if (f.store.productRoleEpoch("source") !== stamp) throw new Error("Source changed"); };
  armed = true;
  await expect(conversation.commit(async tx => {
    (await tx.doc(counter, conversation.id)).value = 1;
    check(); // passes; serialization/checkpoint preparation still has not run
  }, ctx, { beforeCommit: check })).rejects.toThrow("Source changed");
  expect((await f.opened.runtime.engine.snapshot(counter, conversation.id, ctx))?.value).toBe(0);
}, 120_000);
