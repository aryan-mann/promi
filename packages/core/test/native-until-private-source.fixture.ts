// UNRUN. Real Vault/slots/plugin source + actual task Models. ONLY HTTP is synthetic.
// Policy and activation consent are fixture choices, not full product/consent acceptance.
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createAppPaths, type AppPaths } from "@promi/config";
import type { PromiRuntime } from "@promi/runtime";
import { context, type ToolExecutionApi } from "@promi/runtime/native";
import { expect } from "vitest";
import type { ProductConfigStore } from "../src/core/config/store.js";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { PluginSetupStateStore } from "../src/core/system/plugins/setup-state.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import type { NativePrivateAuthority, RetainedPrivateOperation } from "../src/core/vault/private-authority.js";
const endpoint = "https://private.example.test/until-read", slot = "model:until-publication-fixture";
export async function privateSourceFixture(runtime: PromiRuntime, paths: AppPaths, config: ProductConfigStore,
  authority: NativePrivateAuthority) {
  const discovery = join(paths.root, "until-discovery"), pluginRoot = join(discovery, "untilproof");
  await mkdir(join(pluginRoot, "com.promi"), { recursive: true });
  const code = `import {defineExtension} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
export default () => defineExtension({name:'plugin.untilproof'});`;
  await writeFile(join(pluginRoot, "com.promi/main.mjs"), code);
  await writeFile(join(pluginRoot, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "untilproof", description: "Until source proof fixture",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" },
      configuration: { schema: { type: "object", properties: { label: { type: "string", title: "Label", description: "Nonsecret fixture label", default: "A" } }, required: [], additionalProperties: false } } } } }));
  const sourcePaths = createAppPaths({ env: { PROMI_PROFILE_HOME: paths.root, PROMI_PLUGIN_DIRS: discovery } });
  const setup = new PluginSetupStateStore(paths.pluginSetupStateFile);
  const bindings = runtime.pluginBindings();
  const manager = new NativePluginManager(sourcePaths, config, { ...bindings, privateAuthority: authority, setupState: setup,
    consent: () => true, withIdleRebind: async publish => { await runtime.engine.waitForIdle(context.BACKGROUND_CONTEXT); await publish(); } });
  manager.bindHarness(runtime.engine); await manager.reloadPlugins();
  expect(manager.isEnabled("untilproof"), manager.problem("untilproof")).toBe(true);
  const source = manager.source("untilproof")!;
  let sends = 0, factories = 0;
  const secret = randomBytes(32).toString("hex"), password = randomBytes(32).toString("hex");
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(async (_input, init) => {
    sends++; expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`);
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  }));
  await chmod(dirname(paths.vaultFile), 0o700);
  const vault = new CredentialVault({ path: paths.vaultFile });
  await vault.setup(password); slots.attach(vault);
  const define = () => slots.define({ slot, title: "Until read", source: source.identity, supported: true,
    targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["GET"] }] }, undefined, undefined, { owner: manager, source });
  define();
  const entry = await vault.create({ key: "until.publication", value: secret, expectedRevision: (await vault.status()).revision });
  const approve = async () => {
    const state = await slots.metadata(slot);
    if (state.configRevision === null) throw new Error("Missing selection owner");
    await slots.select(slot, { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
      targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: "{{until.publication}}", entryId: entry.id, revision: (await vault.status()).revision } });
  }; await approve();
  let operation: RetainedPrivateOperation | undefined;
  return { vault, manager, slots, source, setup, approve, entry,
    async read(api: ToolExecutionApi) {
      authority.assertTask(api.taskId, api.models);
      operation = await authority.acquire(api.taskId, slot, scope => { factories++; return slots.open(slot, scope); });
      expect(await (await operation.fetch(endpoint, { method: "GET" })).json()).toEqual({ ok: true });
    },
    operation: () => { if (!operation) throw new Error("No actual private read"); return operation; },
    counts: () => ({ sends, factories }),
    selectionABA: () => {
      config.setPrivateCredentialSelection(slot, undefined, config.privateCredentialSelections().revision);
      config.setPrivateCredentialSelection(slot, "{{until.publication}}", config.privateCredentialSelections().revision);
    },
    definitionABA: () => {
      slots.define({ slot, title: "Other", source: source.identity + "/B", supported: true,
        targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["GET"] }] }); define();
    },
    pluginConfigABA: () => { config.setPluginConfiguration("untilproof", { label: "B" }); config.setPluginConfiguration("untilproof", { label: "A" }); },
    registryABA: () => { const e = manager.nativeContributions()[0]!; bindings.registry.uninstall(e); bindings.registry.install(e); },
    setupABA: () => { const operationId = randomUUID(); setup.set("untilproof", { operationId, phase: "pending" }); setup.delete("untilproof", operationId); },
    codeChange: () => writeFile(join(pluginRoot, "com.promi/main.mjs"), code + "\n// changed\n"),
    lockUnlock: async () => { await vault.lock(); await vault.unlockWithPassword(password, (await vault.status()).epoch); },
    externalVaultMutation: async () => {
      const other = new CredentialVault({ path: paths.vaultFile });
      try {
        await other.unlockWithPassword(password, (await other.status()).epoch);
        await other.replace(entry.id, { value: randomBytes(32).toString("hex"), expectedRevision: (await other.status()).revision });
      } finally { await other.close(); }
    },
    async close() { await manager.close(); slots.close(); await vault.close(); },
  };
}
