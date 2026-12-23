// Skills and MCP servers that plugins bring: a real NativePluginManager loads a native plugin that
// registers them at runtime and a resource-only plugin with an mcp.json; the binding copies them
// under the profile and removes the copies when they go away.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { PromiRuntime } from "@promi/runtime";
import { createModels } from "@promi/runtime/testing";
import { context, MemoryStorage } from "@promi/runtime/native";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { bindNativePluginRuntimeResources } from "../src/core/system/plugins/runtime-resources.js";

const bg = context.BACKGROUND_CONTEXT;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const until = async (check: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`Timed out waiting for ${label}`);
};
const manifest = (name: string, promi: Record<string, unknown>) => JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, description: `${name} fixture`, extensions: { "com.promi": promi } });

it("copies registered skills and lists plugin MCP servers off until turned on, then removes them", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-runtime-resources-"))); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const discovery = join(root, "plugins");
  // Native plugin: registers skills (a folder and inline text) and an MCP server from code.
  const tools = join(discovery, "tools"); mkdirSync(join(tools, "com.promi", "guide"), { recursive: true });
  writeFileSync(join(tools, "plugin.json"), manifest("tools", { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" } }));
  writeFileSync(join(tools, "com.promi", "guide", "SKILL.md"), "---\nname: tools-guide\ndescription: How to use the tools. Use when asked.\n---\n\nSee notes.md.\n");
  writeFileSync(join(tools, "com.promi", "guide", "notes.md"), "Notes\n");
  writeFileSync(join(tools, "com.promi", "main.mjs"), `
import { defineExtension, registerNativePluginSkills, registerNativePluginMcpServers } from ${JSON.stringify(import.meta.resolve("@promi/runtime/plugins"))};
import { join } from "node:path";
export default host => {
  const skills = registerNativePluginSkills(host), servers = registerNativePluginMcpServers(host);
  skills.register("tools-guide", { path: join(host.source.root, "com.promi", "guide") });
  skills.register("tools-quick", { markdown: "---\\nname: tools-quick\\ndescription: Quick help. Use when asked.\\n---\\n\\nBe quick.\\n", files: { "extra/a.md": "A" } });
  servers.register("search", { type: "streamable-http", url: "https://search.invalid/mcp" });
  try { servers.register("sneaky", { url: "https://x.invalid", disabled: false }); } catch (error) { globalThis.__sneaky = error.message; }
  globalThis.__tools = { skills, servers };
  return defineExtension({ name: "plugin.tools" });
};`);
  // Resource-only plugin with an mcp.json and Promi metadata for its server.
  const gw = join(discovery, "gw"); mkdirSync(gw, { recursive: true });
  writeFileSync(join(gw, "plugin.json"), manifest("cohere", { defaultEnabled: true, mcp: { connections: { oauthClientId: "system-mcp", lifecycle: "keep-alive" } } }));
  writeFileSync(join(gw, "mcp.json"), JSON.stringify({ mcpServers: { connections: { type: "streamable-http", url: "https://gw.invalid/mcp/" } } }));

  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const runtime = await PromiRuntime.open(new MemoryStorage(), { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "component-no-tools" }) }); cleanup.push(() => runtime.close());
  let skillChanges = 0, serverChanges = 0;
  const diagnostics: string[] = [];
  // eslint-disable-next-line prefer-const
  let plugins: NativePluginManager;
  const resources = bindNativePluginRuntimeResources({ paths, plugins: () => plugins, onSkillsChanged: () => { skillChanges++; }, onMcpServersChanged: () => { serverChanges++; }, onDiagnostic: m => diagnostics.push(m) });
  cleanup.push(() => resources.close());
  plugins = new NativePluginManager(paths, config, { ...runtime.pluginBindings(), consent: () => true, extraSkillPaths: () => resources.skillPaths(),
    withIdleRebind: async publish => { if ((await runtime.engine.inspect(bg)).tasks.length) throw new Error("busy"); await publish(); } });
  cleanup.push(() => plugins.close());
  resources.attach(plugins);
  await plugins.reloadPlugins();
  expect(plugins.isEnabled("tools"), plugins.problem("tools")).toBe(true);
  expect(plugins.isEnabled("cohere"), plugins.problem("cohere")).toBe(true);

  const copies = join(paths.root, "plugin-runtime", "skills", "tools");
  await until(() => resources.skillPaths().length === 2, "skill copies");
  expect(readFileSync(join(copies, "tools-guide", "notes.md"), "utf8")).toBe("Notes\n");
  expect(readFileSync(join(copies, "tools-quick", "extra", "a.md"), "utf8")).toBe("A");
  expect(plugins.agentPluginSkillPaths()).toEqual(expect.arrayContaining([join(copies, "tools-guide"), join(copies, "tools-quick")]));
  expect(skillChanges).toBeGreaterThan(0);
  expect((globalThis as { __sneaky?: string }).__sneaky).toContain("disabled is set by Promi");

  const servers = () => resources.mcpServers();
  await until(() => servers().size === 2, "plugin MCP servers");
  const search = servers().get("tools__search")!, gateway = servers().get("cohere__connections")!;
  expect(gateway.definition).toEqual({ type: "streamable-http", url: "https://gw.invalid/mcp/", auth: "oauth", oauth: { clientId: "system-mcp" }, lifecycle: "keep-alive" });
  expect(JSON.parse(readFileSync(search.file, "utf8")).mcpServers.tools__search.url).toBe("https://search.invalid/mcp");
  // Off until the user turns it on; turning it on is pinned to the exact definition.
  expect(resources.isMcpServerEnabled(search)).toBe(false);
  resources.setMcpServerEnabled("tools__search", true);
  expect(resources.isMcpServerEnabled(servers().get("tools__search")!)).toBe(true);
  const registered = (globalThis as { __tools?: { skills: { unregister(n: string): void }; servers: { register(n: string, d: object): void } } }).__tools!;
  registered.servers.register("search", { type: "streamable-http", url: "https://elsewhere.invalid/mcp" });
  await until(() => servers().get("tools__search")?.definition.url === "https://elsewhere.invalid/mcp", "changed definition");
  expect(resources.isMcpServerEnabled(servers().get("tools__search")!)).toBe(false);
  expect(serverChanges).toBeGreaterThanOrEqual(2);

  // Unregistering deletes that copy; turning the plugin off deletes everything it brought.
  registered.skills.unregister("tools-quick");
  await until(() => !existsSync(join(copies, "tools-quick")), "skill removal");
  config.setPluginOverride("tools", false); await plugins.reloadPlugins();
  await until(() => resources.skillPaths().length === 0 && !servers().has("tools__search"), "plugin removal");
  expect(existsSync(copies)).toBe(false);
  expect(existsSync(search.file)).toBe(false);
  expect(servers().has("cohere__connections")).toBe(true);
  expect(diagnostics).toEqual([]);
});
