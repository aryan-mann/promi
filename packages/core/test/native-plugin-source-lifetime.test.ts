// UNRUN. Real SQLite/ToolTask + production NativeModels/Vault/private composite.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import { AssistantEntry, context, createRegistry, defineExtension, hook, ToolTask, type TaskId } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { PluginSetupStateStore } from "../src/core/system/plugins/setup-state.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";

const ctx = context.BACKGROUND_CONTEXT;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
const endpoint = "https://private.example.test/request", slot = "model:plugin-source-fixture";
class ObservedVault extends CredentialVault {
  captures = 0;
  override acquireBoundUse(...args: Parameters<CredentialVault["acquireBoundUse"]>) { this.captures++; return super.acquireBoundUse(...args); }
}
function files() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "promi-plugin-source-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins"), plugin = join(discovery, "demo"), log = join(root, "imported");
  mkdirSync(join(plugin, "com.promi"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "demo", description: "Native lifetime fixture",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" } } },
  }));
  writeFileSync(join(plugin, "com.promi/main.mjs"), `
import {writeFileSync} from 'node:fs';
import {defineExtension,defineTool,schema} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
writeFileSync(${JSON.stringify(log)},'IMPORTED');
export default host => {
 let previous;
 return defineExtension({name:'plugin.demo',tools:[defineTool({name:'source_private',description:'Private lifetime fixture',replay:'safe',
 parameters:schema.obj({mode:schema.str()}),async execute(args,api,ctx) {
   api.models.getModelsOfType('chat'); // The native task Models object, never a replacement.
   const entry=args.mode==='stale'?previous:api; previous=api;
   const text=await host.call(entry,'private',null,ctx);
   return {output:[{type:'text',text:String(text)}]};
 }})]});
};`);
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  const setupPath = join(root, "setup.json"), setup = new PluginSetupStateStore(setupPath);
  return { root, paths, config, setup, setupPath, log, plugin };
}
async function fixture(options: { after?: () => Promise<void>; before?: () => Promise<void>; service?: () => Promise<void> } = {}) {
  const f = files();
  let sends = 0, services = 0;
  const secret = randomBytes(32).toString("hex");
  const slots = new PrivateCredentialSlots(f.config, new VaultStreamingHttp(async (_input, init) => {
    sends++; expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`);
    return new Response(JSON.stringify({ text: "PRIVATE_PLUGIN_RESULT" }), { headers: { "content-type": "application/json" } });
  }));
  const native = new NativeModels(new NativeModelAuth(f.config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => native.close());
  const vault = new ObservedVault({ path: f.paths.vaultFile }); cleanup.push(() => vault.close());
  await vault.setup(randomBytes(32).toString("hex")); slots.attach(vault);
  slots.define({ slot, title: "Plugin fixture", source: "fixture/source", supported: true,
    targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["POST"] }] });
  const entry = await vault.create({ key: "fixture.key", value: secret, expectedRevision: (await vault.status()).revision });
  const state = await slots.metadata(slot);
  if (state.configRevision === null) throw new Error("Missing fixture config");
  await slots.select(slot, { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
    targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
    selection: { reference: "{{fixture.key}}", entryId: entry.id, revision: (await vault.status()).revision } });
  const authority = new NativePrivateAuthority(native); cleanup.push(() => authority.close());
  const afterEntered = gate(), afterRelease = gate();
  const opened = await openPromiRuntime({ databaseFile: join(f.root, "native.sqlite"), lockDirectory: join(f.root, "native.lock") }, {
    models: native.models, beginModelOperation: authority.beginModelOperation,
    policy: async (call, _conversation, context, _phase, taskId) => {
      if (call.name !== "source_private") return { kind: "allow", revision: "fixture" };
      const decision = await manager.toolAuthority(call, taskId, context);
      return { kind: decision.allowed ? "allow" : "deny", revision: decision.revision };
    },
    extensions: [],
  });
  cleanup.push(() => opened.close());
  const { registry, secure } = opened.runtime.pluginBindings();
  const invocations: Array<() => void> = [];
  const manager = new NativePluginManager(f.paths, f.config, { registry, secure, setupState: f.setup, privateAuthority: authority,
    consent: () => true,
    // Fixture only loads at startup and closes after waitForIdle. No active reload admission.
    withIdleRebind: async publish => { await opened.runtime.engine.waitForIdle(ctx); await publish(); },
    services: { private: async invocation => {
      services++;
      // Keep the actual service invocation proof inside the SAME kernel composite, exercising
      // final publication after the execute-entry WeakMap has already been cleared.
      authority.retainSource(invocation.taskId, "fixture.service-invocation", signal => {
        const controller = new AbortController();
        const combined = AbortSignal.any([signal, controller.signal]);
        const check = () => { combined.throwIfAborted(); invocation.assertCurrent(); };
        return { signal: combined, assertCurrent: check, assertFresh: async () => check(), dispose: () => controller.abort() };
      });
      invocations.push(invocation.assertCurrent);
      await options.service?.(); invocation.assertCurrent();
      const operation = await authority.acquire(invocation.taskId, slot, scope => slots.open(slot, scope));
      return (await operation.fetch(endpoint, { method: "POST" })).text();
    } },
  });
  manager.bindHarness(opened.runtime.engine); registry.install(manager.authorityExtension());
  registry.install(defineExtension({ name: "fixture.hooks", hooks: [hook(ToolTask, {
    beforeTool: async () => { await options.before?.(); },
    afterTool: async (_call, result, _api, hookContext) => {
      afterEntered.resolve();
      // A real cancellation must be able to join this hook; never wait on an unabortable fixture gate.
      await context.awaitWithContext(afterRelease.promise, hookContext);
      await options.after?.(); return result;
    },
  })] }));
  await manager.reloadPlugins(); expect(manager.isEnabled("demo"), manager.problem("demo")).toBe(true);
  const conversation = await opened.runtime.create("source", { cwd: f.root });
  let call = 0;
  const start = async (mode = "normal") => {
    const callId = `private-${++call}`;
    const id = await opened.runtime.engine.commit(async tx => {
      const assistant = await tx.appendEntry(AssistantEntry, conversation.id, { model: [{ role: "assistant",
        content: [{ type: "toolCall", id: callId, name: "source_private", arguments: { mode } }],
        api: "openai-responses", provider: "openai", model: "fixture", stopReason: "toolUse", timestamp: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      }] });
      return tx.createTask(ToolTask, { kind: "model", assistant: assistant.id, callId }, { conversationId: conversation.id, ownership: { kind: "conversation" } });
    }, ctx);
    opened.runtime.engine.resume(); return id;
  };
  const wait = async (id: TaskId) => { await opened.runtime.engine.waitForTask(id, ctx); await opened.runtime.engine.waitForIdle(ctx); };
  const entries = async () => JSON.stringify((await conversation.entries({ order: "ascending" }, 100, undefined, ctx)).items);
  // Release hooks even after a failed assertion; close manager before runtime/vault/config.
  cleanup.push(async () => { afterRelease.resolve(); await opened.runtime.engine.waitForIdle(ctx); await manager.close(); });
  return { ...f, manager, registry, authority, vault, opened, start, wait, entries, afterEntered, afterRelease, invocations,
    counts: () => ({ services, sends, captures: vault.captures }) };
}

describe("native plugin source lifetime (UNRUN)", () => {
  it("publishes private output after execute and awaited afterTool, but rejects a stale API on a new call", async () => {
    const f = await fixture(); const id = await f.start();
    await f.afterEntered.promise;
    expect(f.invocations).toHaveLength(1); expect(() => f.invocations[0]!()).not.toThrow();
    f.afterRelease.resolve(); await f.wait(id);
    expect(await f.entries()).toContain("PRIVATE_PLUGIN_RESULT");
    expect(() => f.invocations[0]!()).toThrow(); // Real owner has settled.
    const previous = f.counts(); await f.wait(await f.start("stale"));
    expect(f.counts()).toEqual(previous); // Entry authentication rejected before service/capture.
  }, 120_000);

  it.each(["configABA", "registry", "registrySameObject", "setup", "cancel"])("revokes private final publication during awaited afterTool: %s", async mutation => {
    const f = await fixture(); const id = await f.start();
    try {
      await f.afterEntered.promise; expect(f.counts().sends).toBe(1);
      if (mutation === "configABA") { f.config.setPluginOverride("demo", false); f.config.setPluginOverride("demo", undefined); }
      if (mutation === "registry") {
        f.registry.uninstall(f.manager.nativeContributions()[0]!);
        f.registry.install(defineExtension({ name: "plugin.demo" }));
      }
      if (mutation === "registrySameObject") {
        const original = f.manager.nativeContributions()[0]!;
        f.registry.uninstall(original); f.registry.install(original);
      }
      if (mutation === "setup") f.setup.set("demo", { operationId: randomUUID(), phase: "needs-attention" });
      if (mutation === "cancel") await f.opened.runtime.engine.abortTask(id, ctx);
      expect(() => f.invocations[0]!()).toThrow();
    } finally { f.afterRelease.resolve(); }
    await f.wait(id); expect(await f.entries()).not.toContain("PRIVATE_PLUGIN_RESULT");
  }, 120_000);

  it("rejects config ABA during an asynchronous service before private capture", async () => {
    const entered = gate(), release = gate();
    const f = await fixture({ service: async () => { entered.resolve(); await release.promise; } });
    f.afterRelease.resolve(); const id = await f.start();
    try { await entered.promise; f.config.setPluginOverride("demo", false); f.config.setPluginOverride("demo", undefined); }
    finally { release.resolve(); }
    await f.wait(id); expect(f.counts()).toEqual({ services: 1, sends: 0, captures: 0 });
    expect(await f.entries()).not.toContain("PRIVATE_PLUGIN_RESULT");
  }, 120_000);

  it("pins the source before awaited beforeTool/policy/execution and denies ABA before capture", async () => {
    // The actual manager authority hook is installed before the awaited application hook;
    // permission policy remains the final mandatory hook, as in the real registry wrapper.
    const entered = gate(), release = gate();
    const f = await fixture({ before: async () => { entered.resolve(); await release.promise; } });
    f.afterRelease.resolve(); const id = await f.start();
    try { await entered.promise; f.config.setPluginOverride("demo", false); f.config.setPluginOverride("demo", undefined); }
    finally { release.resolve(); }
    await f.wait(id); expect(f.counts().captures).toBe(0); expect(f.counts().sends).toBe(0);
    expect(await f.entries()).not.toContain("PRIVATE_PLUGIN_RESULT");
  }, 120_000);
});

// Code-load tests intentionally need no private owner: they assert actual import side effects,
// not private publication. Real journal/config stores, no stand-in authority callbacks.
describe("native plugin pre-import pins (UNRUN)", () => {
  it.each(["pending", "prepared", "needs-attention", "poisoned"])("withholds actual import for journal %s", async phase => {
    const f = files();
    if (phase === "poisoned") {
      // Atomic writer cannot replace a directory; a failed persist poisons authority reads.
      mkdirSync(f.setupPath);
      expect(() => f.setup.set("demo", { operationId: randomUUID(), phase: "pending" })).toThrow();
    } else if (phase === "needs-attention" || phase === "pending") f.setup.set("demo", { operationId: randomUUID(), phase });
    else f.setup.prepareNative("demo", randomUUID(), {
      sourceIdentity: "fixture", sourceRevision: "fixture-revision", schemaDigest: "a".repeat(64), settingsDigest: "b".repeat(64),
      consumer: "fixture-consumer", endpoint, slot: "fixture/slot/", managerRevision: 0, configRevision: 0,
    }, () => {}); // Journal construction only, not a private source owner.
    const manager = new NativePluginManager(f.paths, f.config, { registry: createRegistry(), secure: tool => tool,
      setupState: f.setup, consent: () => true, withIdleRebind: publish => publish() });
    try { await manager.reloadPlugins(); expect(existsSync(f.log)).toBe(false); expect(manager.nativeContributions()).toEqual([]); }
    finally { await manager.close(); }
  });

  it("rechecks after an asynchronous factory that never reads host.settings", async () => {
    const f = files(), factoryEntered = join(f.root, "factory-entered"), factoryRelease = join(f.root, "factory-release");
    writeFileSync(join(f.plugin, "com.promi/main.mjs"), `
import {writeFileSync,existsSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
import {defineExtension} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
writeFileSync(${JSON.stringify(f.log)},'IMPORTED');
export default async () => {
 writeFileSync(${JSON.stringify(factoryEntered)},'ENTERED');
 while(!existsSync(${JSON.stringify(factoryRelease)})) await setTimeout(5);
 return defineExtension({name:'plugin.demo'});
};`);
    const manager = new NativePluginManager(f.paths, f.config, { registry: createRegistry(), secure: tool => tool,
      setupState: f.setup, consent: () => true, withIdleRebind: publish => publish() });
    const reload = manager.reloadPlugins();
    try {
      await expect.poll(() => existsSync(factoryEntered), { timeout: 10_000 }).toBe(true);
      f.config.setPluginOverride("demo", false); f.config.setPluginOverride("demo", undefined);
      writeFileSync(factoryRelease, "RELEASE"); await reload;
      expect(existsSync(f.log)).toBe(true); expect(manager.nativeContributions()).toEqual([]);
    } finally { writeFileSync(factoryRelease, "RELEASE"); await reload; await manager.close(); }
  });

  it("pins actual plugin config revision before async consent, rejecting A -> B -> A before import", async () => {
    const f = files(), entered = gate(), release = gate();
    const manager = new NativePluginManager(f.paths, f.config, { registry: createRegistry(), secure: tool => tool,
      setupState: f.setup, consent: async () => { entered.resolve(); await release.promise; return true; }, withIdleRebind: publish => publish() });
    const reload = manager.reloadPlugins();
    try {
      await entered.promise; f.config.setPluginOverride("demo", false); f.config.setPluginOverride("demo", undefined);
      release.resolve(); await reload;
      expect(existsSync(f.log)).toBe(false); expect(manager.nativeContributions()).toEqual([]);
    } finally { release.resolve(); await reload; await manager.close(); }
  });
});
