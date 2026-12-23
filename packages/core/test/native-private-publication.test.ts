// UNRUN. Concrete source prerequisite only; NOT scheduled-until end-to-end acceptance.
// Actual age Vault, slot, native task Models, SQLite ToolTask and parent batch writer.
// Only outbound private HTTP is synthetic. No owner/Models/source/Tx replacement.
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import { AssistantEntry, context, defineDoc, defineExtension, defineTool, type TaskId } from "@promi/runtime/native";
import { ToolTask } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { NativePluginManager } from "../src/core/system/plugins/manager.js";
import { PluginSetupStateStore } from "../src/core/system/plugins/setup-state.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativePrivateAuthority, type RetainedPrivateOperation } from "../src/core/vault/private-authority.js";
import type { NativePrivatePublication } from "../src/core/vault/private-publication-proof.js";
const bg = context.BACKGROUND_CONTEXT;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const endpoint = "https://private.example.test/read", slot = "model:publication-fixture";
async function fixture(mode: "normal" | "omit-proof" | "shaped-operation" | "wrong-models" | "late" | "unsupported-source" = "normal") {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-original-private-source-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const discovery = join(root, "discovery"), pluginRoot = join(discovery, "sourceproof");
  await mkdir(join(pluginRoot, "com.promi"), { recursive: true });
  const code = `import {defineExtension} from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
export default () => defineExtension({name:'plugin.sourceproof'});`;
  await writeFile(join(pluginRoot, "com.promi/main.mjs"), code);
  await writeFile(join(pluginRoot, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "sourceproof", description: "Source-only fixture",
    extensions: { "com.promi": { defaultEnabled: true, native: { contract: 1, entry: "./com.promi/main.mjs" },
      configuration: { schema: { type: "object", properties: { label: { type: "string", title: "Label", description: "Nonsecret label", default: "A" } }, required: [], additionalProperties: false } } } } }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: join(root, "profile"), PROMI_PLUGIN_DIRS: discovery } });
  for (const dir of requiredDirectories(paths)) await mkdir(dir, { recursive: true });
  await chmod(dirname(paths.vaultFile), 0o700); // Real Vault path hardening, scratch fixture only.
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const setup = new PluginSetupStateStore(paths.pluginSetupStateFile);
  const secret = randomBytes(32).toString("hex");
  let sends = 0, markers = 0, factories = 0;
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(async (_input, init) => {
    sends++; expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`);
    return new Response(JSON.stringify({ text: "CHILD_PRIVATE_ACCEPTED" }), { headers: { "content-type": "application/json" } });
  })); cleanup.push(() => slots.close());
  const native = new NativeModels(new NativeModelAuth(config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => native.close());
  const vault = new CredentialVault({ path: paths.vaultFile }); cleanup.push(() => vault.close());
  const password = randomBytes(32).toString("hex");
  await vault.setup(password); slots.attach(vault);
  const authority = new NativePrivateAuthority(native); cleanup.push(() => authority.close());
  let proof: NativePrivatePublication | undefined, original: RetainedPrivateOperation | undefined;
  let child: TaskId | undefined;
  const tool = defineTool({ name: "private_publication_fixture", description: "Private read", replay: "safe",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_args, api) {
      child = api.taskId;
      authority.assertTask(api.taskId, api.models);
      if (mode === "wrong-models") {
        expect(() => authority.openPublicationSources(api.taskId, native.models)).toThrow();
        return { output: [{ type: "text", text: "WRONG_MODELS_DENIED" }] };
      }
      if (mode !== "late") proof = authority.openPublicationSources(api.taskId, api.models);
      const use = () => authority.acquire(api.taskId, slot, scope => {
        factories++;
        const opening = slots.open(slot, mode === "omit-proof" ? { signal: scope.signal, beforeUse: scope.beforeUse } : scope);
        return mode === "shaped-operation" ? opening.then(operation => ({ ...operation })) : opening;
      });
      original = await use();
      expect(await use()).toBe(original);
      if (mode === "late") { authority.openPublicationSources(api.taskId, api.models); throw new Error("Late handoff was admitted"); }
      const text = await (await original.fetch(endpoint, { method: "POST" })).text();
      return { output: [{ type: "text", text }] };
    } });
  const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "kernel-lock") }, {
    models: native.models, extensions: [defineExtension({ name: "test.private-publication", tools: [tool] })],
    policy: () => ({ kind: "allow", revision: "fixture" }),
    beginModelOperation: input => authority.beginModelOperation({ ...input, beforeUse: async () => {
      await input.beforeUse!(); markers++;
      expect((await opened.runtime.engine.getTask(input.taskId, bg))?.modelOperation?.used).toBe(true);
    } }),
  }); cleanup.push(() => opened.close());
  const bindings = opened.runtime.pluginBindings();
  const manager = new NativePluginManager(paths, config, { ...bindings, privateAuthority: authority, setupState: setup,
    consent: () => true, withIdleRebind: async publish => { await opened.runtime.engine.waitForIdle(bg); await publish(); } });
  cleanup.push(() => manager.close()); manager.bindHarness(opened.runtime.engine);
  await manager.reloadPlugins();
  expect(manager.isEnabled("sourceproof"), manager.problem("sourceproof")).toBe(true);
  const source = manager.source("sourceproof")!;
  const define = () => {
    const definition = { slot, title: "Private source", source: source.identity, supported: true,
      targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["POST" as const] }] };
    if (mode === "unsupported-source") slots.define(definition, () => undefined);
    else slots.define(definition, undefined, undefined, { owner: manager, source });
  };
  define();
  const entry = await vault.create({ key: "publication.key", value: secret, expectedRevision: (await vault.status()).revision });
  const approve = async () => {
    const state = await slots.metadata(slot);
    if (state.configRevision === null) throw new Error("No config revision");
    await slots.select(slot, { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
      targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: "{{publication.key}}", entryId: entry.id, revision: (await vault.status()).revision } });
  }; await approve();
  const conversation = await opened.runtime.create("private-publication", { cwd: root });
  let serialize: (() => void) | undefined;
  const Probe = defineDoc<{ n: number }>({ kind: "test.original-private-parent-writer", version: 1, scope: "session", initial: () => ({ n: 0 }),
    checkpointWhen() { const action = serialize; serialize = undefined; action?.(); return true; } });
  await opened.runtime.engine.commit(async tx => { (await tx.doc(Probe)).n = 1; }, bg);
  await opened.runtime.engine.commit(async tx => { expect((await tx.doc(Probe)).n).toBe(1); }, bg);
  const start = async () => {
    const id = await opened.runtime.engine.commit(async tx => {
      const assistant = await tx.appendEntry(AssistantEntry, conversation.id, { model: [{ role: "assistant",
        content: [{ type: "toolCall", id: "private-call", name: tool.name, arguments: {} }], api: "openai-responses", provider: "openai", model: "fixture",
        stopReason: "toolUse", timestamp: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }] });
      return tx.createTask(ToolTask, { kind: "model", assistant: assistant.id, callId: "private-call" },
        { conversationId: conversation.id, ownership: { kind: "conversation" } });
    }, bg);
    opened.runtime.engine.resume(); await opened.runtime.engine.waitForTask(id, bg); await opened.runtime.engine.waitForIdle(bg);
    return id;
  };
  const entries = async () => JSON.stringify((await (await opened.runtime.conversation("private-publication")).entries({ order: "ascending" }, 100, undefined, bg)).items);
  const getProof = () => { if (!proof) throw new Error("No original handoff"); return proof; };
  cleanup.push(() => proof?.dispose());
  const writeParent = () => opened.runtime.engine.commit(async tx => {
    await getProof().assertFresh();
    tx.addBeforeCommit(() => getProof().assertCurrent()); // Native guard is synchronous; never pass a Promise here.
    (await tx.doc(Probe)).n = 2;
  }, bg, { beforeCommit: () => getProof().assertCurrent() });
  const selectionABA = () => {
    config.setPrivateCredentialSelection(slot, undefined, config.privateCredentialSelections().revision);
    config.setPrivateCredentialSelection(slot, "{{publication.key}}", config.privateCredentialSelections().revision);
  };
  return { opened, slots, config, vault, authority, manager, setup, source, entry, approve, start, entries, getProof, writeParent, Probe, selectionABA,
    original: () => { if (!original) throw new Error("No I/O capture"); return original; },
    counts: () => ({ sends, markers, factories }), arm: (action: () => void) => { serialize = action; },
    redefine: () => { // A different actual definition, then original bytes. Neither revives old pin.
      slots.define({ slot, title: "Other source", source: source.identity + "/B", supported: true,
        targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["POST"] }] }); define();
    },
    pluginConfigABA: () => { config.setPluginConfiguration("sourceproof", { label: "B" }); config.setPluginConfiguration("sourceproof", { label: "A" }); },
    registryABA: () => { const extension = manager.nativeContributions()[0]!; bindings.registry.uninstall(extension); bindings.registry.install(extension); },
    setupABA: () => { const operationId = randomUUID(); setup.set("sourceproof", { operationId, phase: "pending" }); setup.delete("sourceproof", operationId); },
    changeCode: () => writeFile(join(pluginRoot, "com.promi/main.mjs"), code + "\n// changed source\n"),
    externalVaultMutation: async () => {
      const other = new CredentialVault({ path: paths.vaultFile });
      try {
        await other.unlockWithPassword(password, (await other.status()).epoch);
        await other.replace(entry.id, { value: randomBytes(32).toString("hex"), expectedRevision: (await other.status()).revision });
      } finally { await other.close(); }
    },
    lockUnlock: async () => { await vault.lock(); await vault.unlockWithPassword(password, (await vault.status()).epoch); },
    child: () => child,
  };
}

describe("original private source-only publication handoff (UNRUN)", () => {
  it("accepts child HTTP, normally disposes I/O, then guards a genuine native parent batch without reacquiring private use", async () => {
    const f = await fixture(); const id = await f.start();
    expect(await f.entries()).toContain("CHILD_PRIVATE_ACCEPTED");
    expect(() => f.manager.captureSource({ ...f.source })).toThrow(); // Source-shaped metadata is not the installed incarnation.
    expect(f.original().signal.aborted).toBe(true);
    expect(() => f.authority.assertTask(id)).toThrow();
    await expect(f.original().fetch(endpoint, { method: "POST" })).rejects.toThrow();
    expect(Object.keys(f.getProof()).sort()).toEqual(["assertCurrent", "assertFresh", "dispose", "signal"]);
    expect(f.getProof().signal.aborted).toBe(false);
    await f.writeParent();
    expect((await f.opened.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(2);
    expect(f.counts()).toEqual({ sends: 1, markers: 1, factories: 1 });
    await expect(f.authority.acquire(id, slot, scope => f.slots.open(slot, scope))).rejects.toThrow();
    f.getProof().dispose(); expect(() => f.getProof().assertCurrent()).toThrow();
  }, 120_000);

  it.each(["lock", "lock-unlock", "consumer", "entry", "uuid", "external-vault", "selection", "definition", "plugin-config", "plugin-registry", "plugin-setup", "plugin-code", "plugin-reload"] as const)(
    "rejects original source %s revocation after child acceptance but before parent writer", async kind => {
      const f = await fixture(); await f.start(); expect(await f.entries()).toContain("CHILD_PRIVATE_ACCEPTED");
      expect(f.original().signal.aborted).toBe(true);
      if (kind === "lock") await f.vault.lock();
      if (kind === "lock-unlock") await f.lockUnlock();
      if (kind === "external-vault") await f.externalVaultMutation();
      if (kind === "uuid") {
        await f.vault.remove(f.entry.id, { expectedRevision: (await f.vault.status()).revision });
        await f.vault.create({ key: "publication.key", value: randomBytes(32).toString("hex"), expectedRevision: (await f.vault.status()).revision });
      }
      if (kind === "consumer") { await f.vault.revokeUses(f.entry.id, (await f.vault.status()).revision); await f.approve(); }
      if (kind === "entry") await f.vault.replace(f.entry.id, { value: randomBytes(32).toString("hex"), expectedRevision: (await f.vault.status()).revision });
      if (kind === "selection") f.selectionABA();
      if (kind === "definition") f.redefine();
      if (kind === "plugin-config") f.pluginConfigABA();
      if (kind === "plugin-registry") f.registryABA();
      if (kind === "plugin-setup") f.setupABA();
      if (kind === "plugin-code") await f.changeCode();
      if (kind === "plugin-reload") await f.manager.reloadPlugins();
      await expect(f.writeParent()).rejects.toThrow();
      expect((await f.opened.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(1);
      expect(f.counts()).toEqual({ sends: 1, markers: 1, factories: 1 });
    }, 120_000);

  it.each(["selection", "definition", "plugin-config", "plugin-registry", "plugin-setup"] as const)(
    "rolls back actual native serialization-time %s ABA", async kind => {
      const f = await fixture(); await f.start(); let serialized = false;
      f.arm(() => { serialized = true;
        if (kind === "selection") f.selectionABA();
        if (kind === "definition") f.redefine();
        if (kind === "plugin-config") f.pluginConfigABA();
        if (kind === "plugin-registry") f.registryABA();
        if (kind === "plugin-setup") f.setupABA();
      });
      await expect(f.writeParent()).rejects.toThrow(); expect(serialized).toBe(true);
      expect((await f.opened.runtime.engine.snapshot(f.Probe, bg))?.n).toBe(1);
      expect(f.counts()).toEqual({ sends: 1, markers: 1, factories: 1 });
    }, 120_000);

  it.each(["omit-proof", "shaped-operation", "wrong-models", "late", "unsupported-source"] as const)("denies %s before HTTP", async mode => {
    const f = await fixture(mode); await f.start();
    expect(f.counts().sends).toBe(0);
    expect(await f.entries()).not.toContain("CHILD_PRIVATE_ACCEPTED");
  }, 120_000);
});
