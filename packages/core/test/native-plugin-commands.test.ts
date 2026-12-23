import { slashCommand, hostCommands } from "../src/core/chats/host-commands.js";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { context, MemoryStorage } from "@promi/runtime/native";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { createNativePluginCommands } from "../src/core/system/plugins/commands.js";
const bg = context.BACKGROUND_CONTEXT;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
it("loads actual typed native command callbacks, resolves completion, uses broker UI and retires on disable", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-command-"))); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins"), plugin = join(discovery, "memory"); mkdirSync(join(plugin, "com.promi"), { recursive: true });
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "memory", description: "Native commands component", extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" } } } }));
  writeFileSync(join(plugin, "com.promi/main.mjs"), `
import {defineExtension,registerNativePluginCommands} from ${JSON.stringify(import.meta.resolve("@promi/runtime/plugins"))};
export default host => {
  registerNativePluginCommands(host,[{
    name:'reset',description:'Must not shadow the host',async execute(){throw new Error('unreachable');}
  },{
    name:'memory:status',description:'Read native memory status',execution:'immediate',
    complete: prefix => ['short','full'].filter(v=>v.startsWith(prefix)).map(value=>({value,label:value})),
    async execute(args,ctx){const page=await ctx.conversation.entries({order:'ascending'},10,undefined,ctx.nativeContext);ctx.notify('Native entries: '+page.items.length+' '+args);}
  },{
    name:'memory:view',description:'View native memory',
    async execute(args,ctx){const choice=await ctx.select('Memory detail',['Summary','Full']);if(choice)ctx.notify('Viewed '+choice);}
  }]);
  return defineExtension({name:'plugin.memory'});
};`);
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "component-no-tools" }) }); cleanup.push(() => runtime.close());
  const plugins = new NativePluginManager(paths, config, { ...runtime.pluginBindings(), consent: () => true,
    withIdleRebind: async publish => { if ((await runtime.engine.inspect(bg)).tasks.length) throw new Error("Component fixture cannot reload live native work"); await publish(); } });
  cleanup.push(() => plugins.close()); await plugins.reloadPlugins(); expect(plugins.isEnabled("memory"), plugins.problem("memory")).toBe(true);
  const conversation = await runtime.create("command-fixture", { cwd: paths.workspaceDir });
  const interactions = new InteractionBroker(); cleanup.push(() => interactions.close()); const lifecycle = new LifecycleGate();
  const controller = new AbortController();
  const commands = createNativePluginCommands({ plugins: () => plugins, host: {
    withContext: (id, mode, operation) => lifecycle.fresh(async () => {
      if (id !== "command-fixture") throw new Error("Unknown component principal");
      if (mode === "idle") await conversation.waitForIdle(bg);
      return operation({ chatId: id, conversation, signal: controller.signal, nativeContext: bg,
        assertCurrent() { controller.signal.throwIfAborted(); },
        notify: (text, level) => interactions.notify(id, text, level),
        async select(title, choices) { const value = await interactions.request({ kind: "select", sessionId: id, title, options: [...choices] }, controller.signal); return value.status === "submitted" && value.kind === "select" ? value.value : undefined; },
        async submit() { throw new Error("Component command does not grant model work"); },
      });
    }),
  } });
  expect(hostCommands(true).some(c => c.name === "reset")).toBe(true);
  expect(hostCommands(false).some(c => c.name === "reset")).toBe(false);
  expect(await commands.dispatch("command-fixture", {name: "reset", args: ""})).toBe(false);
  await expect(commands.dispatch("command-fixture", {name: "memory:status", args: ""}, true)).rejects.toThrow("attachments");
  expect(commands.commands().map(c => c.name)).toEqual(["memory:status", "memory:view"]);
  expect(await commands.complete("command-fixture", "memory:status", "f")).toEqual([{ value: "full", label: "full" }]);
  expect(await commands.complete("command-fixture", "reload", "")).toBeUndefined();
  expect(await commands.dispatch("command-fixture", slashCommand("/memory:status full")!)).toBe(true);
  expect(interactions.extensionUiSnapshot().notifications[0]?.message).toBe("Native entries: 0 full");
  let requested!: () => void; const ready = new Promise<void>(resolve => { requested = resolve; });
  const off = interactions.subscribe(() => { if (interactions.snapshot().some(i => i.kind === "select")) requested(); });
  const viewing = commands.dispatch("command-fixture", slashCommand("/memory:view")!); await ready; off();
  const request = interactions.snapshot()[0]; if (!request) throw new Error("Native command did not request UI");
  interactions.respond({ kind: "select", interactionId: request.id, value: "Full" }); await viewing;
  expect(interactions.extensionUiSnapshot().notifications.some(n => n.message === "Viewed Full")).toBe(true);
  await plugins.setPreference("memory", "disabled");
  expect(commands.commands()).toEqual([]); expect(await commands.dispatch("command-fixture", slashCommand("/memory:view")!)).toBe(false);
});
