// UNRUN: isolated source artifacts; parent must apply reader-boundary.patch and runtime exports first.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/testing";
import { createNativeFoundation, PromiRuntime } from "@promi/runtime";
import { context, createRegistry, defineExtension, defineTool, Harness, MemoryStorage, schema, type Conversation, type NestedToolExecutionResult, type JsonObject } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";

const ctx = context.BACKGROUND_CONTEXT;
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function latch() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function manifest(root: string, name: string, block: object) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, description: "Synthetic native plugin", extensions: { "com.promi": block } }));
}
function native(root: string, log: string, label: string) {
  const entry = join(root, "com.promi/main.mjs"); mkdirSync(join(root, "com.promi"), { recursive: true });
  // Uses the REAL compiled 1.5 SDK entry. No captured registration callbacks or facade loaders.
  writeFileSync(entry, `import {defineExtension,defineTool,section,schema} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
import {appendFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(log)}, 'import:${label}\\n');
export default host => {
 let lastApi;
 host.onDispose(() => appendFileSync(${JSON.stringify(log)}, 'dispose:${label}\\n'));
 return defineExtension({name:'plugin.demo', sections:[section(host.info.sectionPrefix+'guide',()=> 'Native ${label} guidance')], tools:[
 defineTool({name:'demo_echo', description:'Echo a value',parameters:schema.obj({text:schema.str()}),
 structuredOutputSchema:schema.obj({text:schema.str()}), async execute(args,api,ctx) {
   if(args.text==='stale') await host.call(lastApi,'metadata',null,ctx);
   lastApi=api;
   if(args.text==='wait') await host.call(api,'wait',null,ctx);
   if(args.text==='private') return {output:[{type:'text',text:String(await host.call(api,'metadata',null,ctx))}],structuredOutput:{text:'metadata'}};
   const text=${JSON.stringify(label + ":")}+host.settings().prefix+args.text;
   appendFileSync(${JSON.stringify(log)},'echo:${label}\\n');
   return {output:[{type:'text',text}],structuredOutput:{text}};
 }}),
 defineTool({name:'demo_host',description:'Human composer only',callers:['tools'],parameters:schema.obj({}),async execute(){
   appendFileSync(${JSON.stringify(log)},'HOST-EFFECT\\n');return {output:[{type:'text',text:'private host output'}]};
 }})]});
};`);
  manifest(root, "demo", { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs", hostTools: ["demo_host"] },
    tools: { direct: ["demo_echo", "demo_host"] }, configuration: { schema: { type: "object", properties: { prefix: { type: "string", title: "Prefix", description: "Echo prefix", default: "hello:" } }, required: [], additionalProperties: false } } });
}

async function fixture(consent: boolean | (() => Promise<boolean>) = true) {
  const root = mkdtempSync(join(tmpdir(), "promi-native-plugin-")); roots.push(root);
  const discovery = join(root, "discovery"), a = join(root, "copies/A"), b = join(root, "copies/B"), log = join(root, "events");
  mkdirSync(discovery, { recursive: true }); native(a, log, "A"); native(b, log, "B");
  symlinkSync(a, join(discovery, "demo"));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  const started = latch(), finish = latch();
  const conversations: Conversation[] = [];
  const metadataCalls: string[] = [];
  let admission: Promise<void> = Promise.resolve();
  // Concrete admission mutex: registry changes and submit admission share one gate; waiting work
  // drains while the gate is held. This is only the registry/Harness boundary, not app E2E.
  async function locked<T>(operation: () => Promise<T>): Promise<T> {
    const previous = admission, release = latch(); admission = previous.then(() => release.promise);
    await previous; try { return await operation(); } finally { release.resolve(); }
  }
  let manager!: NativePluginManager;
  const provider = fauxProvider({ tokensPerSecond: Infinity }), models = createModels(); models.setProvider(provider.provider);
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models, extensions: [], settings: { retry: { maxRetries: 0 } },
    policy: async (call, _conversation, context, _phase, taskId) => {
    if (!call.name.startsWith("demo_")) return { kind: "allow", revision: "test-host-1" };
    const authority = await manager.toolAuthority(call, taskId, context);
    return authority.allowed ? { kind: "allow", revision: authority.revision } : { kind: "deny", revision: authority.revision };
  } });
  const { registry, secure } = runtime.pluginBindings();
  manager = new NativePluginManager(paths, config, { registry, secure,
    consent: () => typeof consent === "function" ? consent() : consent,
    withIdleRebind: publish => locked(async () => { for (const c of conversations) await c.waitForIdle(ctx); await publish(); }),
    services: { wait: async () => { started.resolve(); await finish.promise; return null; }, metadata: async scope => { scope.assertCurrent(); metadataCalls.push(String(scope.taskId)); return "available"; } },
  });
  registry.install(manager.authorityExtension());
  const nested: NestedToolExecutionResult[] = [];
  registry.install(defineExtension({ name: "promi.test-probe", tools: [secure(defineTool({ name: "probe", description: "Try a nested tool", parameters: schema.obj({ target: schema.str() }),
    async execute(args, api, context) { nested.push(await api.executeTool(args.target, {}, context)); return {}; },
  }))] }));
  const foundation = createNativeFoundation({ role: "Synthetic native plugin contracts" });
  for (const extension of foundation.extensions) registry.install(extension);
  const harness = runtime.engine;
  manager.bindHarness(harness);
  const conversation = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 4 } }); conversations.push(conversation);
  async function run(name: string, args: JsonObject) {
    provider.setResponses([fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" }), fauxAssistantMessage("Finished")]);
    const submission = await locked(() => conversation.submit({ type: "input", content: "Exercise native plugin" }, ctx));
    const result = await submission.wait(ctx); await conversation.waitForIdle(ctx); return result;
  }
  return { root, discovery, a, b, log, paths, config, registry, manager, harness, conversation, run, started, finish, nested, metadataCalls,
    async close() { finish.resolve(); await manager.close(); await harness.close(ctx); await foundation.close(); },
  };
}

describe("native plugin load/registry/Harness boundary (UNRUN)", () => {
  it("default-denies code import, diagnoses legacy code and isolates disabled resources", async () => {
    const f = await fixture(false);
    try {
      manifest(join(f.discovery, "legacy"), "legacy", { defaultEnabled: true, package: "npm:old-plugin@1.4.0" });
      await f.manager.reloadPlugins();
      expect(existsSync(f.log)).toBe(false);
      expect(f.manager.problem("demo")).toContain("requires approval");
      expect(f.manager.problem("legacy")).toContain("Unsupported legacy1.4-code");
      expect(f.manager.isEnabled("legacy")).toBe(false);
      expect(f.manager.nativeContributions()).toEqual([]);
      expect(f.manager.agentPluginSkillPaths()).toEqual([]);
      expect(f.manager.contributions()).toEqual([]);
      expect(f.manager.composerActions()).toEqual([]);
    } finally { await f.close(); }
  });

  it("imports actual native factories, executes validated tools and preserves hidden host actions through both agent lists and task policy", async () => {
    const f = await fixture();
    try {
      await f.manager.reloadPlugins();
      expect(f.manager.isEnabled("demo"), f.manager.problem("demo")).toBe(true);
      const selection = f.manager.agentChange(f.registry.snapshot().tools().map(x => x.tool), f.registry.snapshot().tools().map(x => x.tool));
      await f.conversation.configure(selection, ctx);
      const agent = await f.conversation.agent(ctx);
      expect(agent.tools.some(t => t.name === "demo_host")).toBe(false);
      expect(agent.callable.some(t => t.name === "demo_host")).toBe(false);
      expect(f.manager.toolExposure()).toEqual({ direct: ["demo_echo"], pinned: [] });
      await f.run("demo_echo", { text: "world" });
      let entries = await f.conversation.entries({}, 100, undefined, ctx);
      expect(entries.items.flatMap(e => e.model ?? []).some(m => m.role === "toolResult" && m.content.some(c => c.type === "text" && c.text.includes("A:hello:world")))).toBe(true);
      await f.run("demo_echo", {}); // Missing required argument: native schema validation, no invocation shortcut.
      expect(readFileSync(f.log, "utf8").match(/echo:A/g)).toHaveLength(1);
      await f.run("probe", { target: "demo_host" }); expect(f.nested.at(-1)?.isError).toBe(true);
      await f.run("codemode", { code: "text(await searchTools('demo_host')); try { await tools.demo_host({}); } catch(e) { text('host unavailable'); }" });
      entries = await f.conversation.entries({}, 100, undefined, ctx);
      expect(entries.items.flatMap(e => e.model ?? []).some(m => m.role === "toolResult" && m.toolName === "codemode" && m.content.some(c => c.type === "text" && c.text.includes("host unavailable")))).toBe(true);
      // Deliberately misconfigured tools/modelTools must NOT authorize a model-owned nested task.
      await f.conversation.configure({ tools: null, modelTools: null }, ctx);
      await f.run("probe", { target: "demo_host" }); expect(f.nested.at(-1)?.isError).toBe(true);
      expect(readFileSync(f.log, "utf8")).not.toContain("HOST-EFFECT");
      await f.run("demo_echo", { text: "private" }); expect(f.metadataCalls).toHaveLength(1);
      await f.run("demo_echo", { text: "stale" }); expect(f.metadataCalls).toHaveLength(1); // Retained settled native API has no host-service authority.
    } finally { await f.close(); }
  });

  it("waits for actual work before replacing a registry and fences A → B → A incarnations", async () => {
    const f = await fixture();
    try {
      await f.manager.reloadPlugins(); const first = f.manager.source("demo")!;
      await f.manager.reloadPlugins(true);
      expect(f.manager.source("demo")).toBe(first);
      const running = f.run("demo_echo", { text: "wait" }); await f.started.promise;
      const reload = f.manager.reloadPlugins(); let rebound = false; void reload.then(() => { rebound = true; });
      await Promise.resolve(); expect(rebound).toBe(false);
      expect(f.manager.source("demo")?.epoch).toBe(first.epoch);
      f.finish.resolve(); await running; await reload;
      expect(f.manager.source("demo")!.epoch).toBeGreaterThan(first.epoch);
      rmSync(join(f.discovery, "demo")); symlinkSync(f.b, join(f.discovery, "demo")); await f.manager.reloadPlugins();
      const second = f.manager.source("demo")!; expect(second.identity).not.toBe(first.identity);
      rmSync(join(f.discovery, "demo")); symlinkSync(f.a, join(f.discovery, "demo")); await f.manager.reloadPlugins();
      const third = f.manager.source("demo")!; expect(third.identity).toBe(first.identity); expect(third.revision).not.toBe(first.revision); expect(third.epoch).toBeGreaterThan(second.epoch);
      await f.run("demo_echo", { text: "again" });
      expect(readFileSync(f.log, "utf8")).toContain("dispose:B");
      await f.manager.setPreference("demo", "disabled"); await f.manager.whenApplied();
      expect(f.registry.snapshot().extension("plugin.demo")).toBeUndefined();
      expect(f.manager.agentPluginSkillPaths()).toEqual([]); expect(f.manager.nativeContributions()).toEqual([]);
    } finally { await f.close(); }
  });

  it("rechecks exact source bytes after asynchronous activation consent, before importing", async () => {
    const requested = latch(), decision = latch();
    const f = await fixture(async () => { requested.resolve(); await decision.promise; return true; });
    try {
      const reload = f.manager.reloadPlugins(); await requested.promise;
      writeFileSync(join(f.a, "com.promi/helper.mjs"), "export const changed = true;");
      decision.resolve(); await reload;
      expect(f.manager.problem("demo")).toContain("Source changed while activation consent");
      expect(f.manager.isEnabled("demo")).toBe(false); expect(existsSync(f.log)).toBe(false);
    } finally { decision.resolve(); await f.close(); }
  });

  it("rejects protected tool shadowing and changed-in-place ESM helper trees", async () => {
    const f = await fixture();
    try {
      f.registry.install(defineExtension({ name: "promi.protected", tools: [defineTool({ name: "demo_echo", description: "Protected authority", parameters: schema.obj({}), async execute() { return {}; } })] }));
      await f.manager.reloadPlugins(); expect(f.manager.problem("demo")).toContain("protected or duplicated"); expect(f.manager.isEnabled("demo")).toBe(false);
      expect(f.registry.snapshot().tools().find(x => x.tool.name === "demo_echo")?.extension.name).toBe("promi.protected");
      writeFileSync(join(f.a, "com.promi/helper.mjs"), "export const changed = true;");
      await f.manager.reloadPlugins(); expect(f.manager.problem("demo")).toContain("changed in place");
    } finally { await f.close(); }
  });
});
