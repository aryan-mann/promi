import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import { AssistantEntry, context, defineExtension, defineTool, hook, ToolTask, type TaskId, type ToolExecutionApi } from "@promi/runtime/native";
import { afterEach, describe, expect, it } from "vitest";
import { ProductConfigStore } from "../src/core/config/store.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";

// Real SQLite runtime/ToolTask pipeline, production age/Vault and Models.
// A committed assistant tool-call fixture seeds the task under test: no model
// execution, replacement Models/session, captured registration, or direct execute().
const ctx = context.BACKGROUND_CONTEXT;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
const endpoint = "https://private.example.test/request";
const slot = "model:private-fixture";
class ObservedVault extends CredentialVault {
  captures = 0;
  override acquireBoundUse(...args: Parameters<CredentialVault["acquireBoundUse"]>) {
    this.captures++; return super.acquireBoundUse(...args);
  }
}
async function fixture(options: {
  execute?: (api: ToolExecutionApi, use: () => ReturnType<NativePrivateAuthority["acquire"]>) => Promise<string>;
  after?: () => Promise<void>;
  before?: () => Promise<void>;
  lifetimeMs?: number;
  marker?: () => Promise<void>;
  ignoreMarker?: boolean;
  assertModelUse?: (taskId: TaskId) => void | Promise<void>;
} = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-private-owner-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
  cleanup.push(() => config.close());
  let sends = 0, factories = 0, markers = 0;
  const secret = randomBytes(32).toString("hex");
  const network: typeof fetch = async (_input, init) => {
    sends++; expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`);
    return new Response(JSON.stringify({ text: "PRIVATE_RESULT" }), { headers: { "content-type": "application/json" } });
  };
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(network));
  const native = new NativeModels(new NativeModelAuth(config, slots), {
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  cleanup.push(() => native.close());
  const vault = new ObservedVault({ path: paths.vaultFile });
  cleanup.push(() => vault.close());
  await vault.setup(randomBytes(32).toString("hex")); slots.attach(vault);
  const define = (source: string) => slots.define({ slot, title: "Private fixture", source, supported: true,
    targets: [{ endpoint, header: "authorization", prefix: "Bearer ", methods: ["POST"] }] });
  define("fixture/A");
  const entry = await vault.create({ key: "fixture.key", value: secret, expectedRevision: (await vault.status()).revision });
  const approve = async () => {
    const state = await slots.metadata(slot);
    if (state.configRevision === null) throw new Error("Missing fixture config");
    await slots.select(slot, { action: "select", context: state.context, expectedConfigRevision: state.configRevision,
      targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })),
      selection: { reference: "{{fixture.key}}", entryId: entry.id, revision: (await vault.status()).revision } });
  };
  await approve();
  let authority = new NativePrivateAuthority(native, { assertModelUse: options.assertModelUse });
  cleanup.push(() => authority.close());
  let id: TaskId | undefined;
  const tool = defineTool({ name: "private_fixture", description: "Private HTTP fixture", replay: "safe",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async (_args, api) => {
      id = api.taskId;
      const use = () => authority.acquire(api.taskId, slot, scope => {
        factories++; return slots.open(slot, options.ignoreMarker ? { signal: scope.signal } : scope);
      });
      const text = options.execute ? await options.execute(api, use) : await (await use()).fetch(endpoint, { method: "POST" }).then(r => r.text());
      return { output: [{ type: "text", text }] };
    },
  });
  const extensions = [defineExtension({ name: "fixture.private", tools: [tool], hooks: [hook(ToolTask, {
    beforeTool: async () => { await options.before?.(); },
    afterTool: async (_call, result) => { await options.after?.(); return result; },
  })] })];
  const databaseFile = join(root, "kernel", "session.sqlite");
  const open = (): ReturnType<typeof openPromiRuntime> => openPromiRuntime({ databaseFile, lockDirectory: join(root, "kernel-lock") }, {
    models: native.models, policy: () => ({ kind: "allow", revision: "fixture" }), extensions,
    ...(options.lifetimeMs === undefined ? {} : { modelOperationLifetimeMs: options.lifetimeMs }),
    beginModelOperation: input => authority.beginModelOperation({ ...input, beforeUse: async () => {
      expect(vault.captures).toBe(0);
      await input.beforeUse!(); markers++;
      expect(vault.captures).toBe(0);
      const record = await opened.runtime.engine.getTask(input.taskId, ctx);
      expect(record?.modelOperation?.used).toBe(true);
      await options.marker?.();
    } }),
  });
  let opened: Awaited<ReturnType<typeof openPromiRuntime>> = await open();
  cleanup.push(() => opened.close());
  const conversation = await opened.runtime.create("private", { cwd: root });
  const start = async () => {
    const taskId = await opened.runtime.engine.commit(async tx => {
      const assistant = await tx.appendEntry(AssistantEntry, conversation.id, { model: [{
        role: "assistant", content: [{ type: "toolCall", id: "private-call", name: tool.name, arguments: {} }],
        api: "openai-responses", provider: "openai", model: "fixture", stopReason: "toolUse", timestamp: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      }] });
      return tx.createTask(ToolTask, { kind: "model", assistant: assistant.id, callId: "private-call" },
        { conversationId: conversation.id, ownership: { kind: "conversation" } });
    }, ctx);
    opened.runtime.engine.resume();
    return taskId;
  };
  const entries = async () => (await (await opened.runtime.conversation("private")).entries({ order: "ascending" }, 100, undefined, ctx)).items;
  return { vault, slots, define, approve, start, entries, native, entry,
    get opened() { return opened; }, get authority() { return authority; }, get id() { return id; },
    counts: () => ({ sends, factories, markers, captures: vault.captures }),
    reopen: async () => { await opened.close(); authority.close(); authority = new NativePrivateAuthority(native, { assertModelUse: options.assertModelUse }); opened = await open(); },
  };
}

describe("native composite private authority", () => {
  it("does not confuse authenticated read-only I/O or metadata with forbidden inference", async () => {
    let modelChecks = 0;
    let captureCount: () => number = () => { throw new Error("Fixture has not opened"); };
    const f = await fixture({
      assertModelUse: () => { modelChecks++; throw new Error("Inference is not allowed for this task"); },
      execute: async (api, use) => {
        api.models.getModelsOfType("chat"); // Actual task Models metadata, not a replacement facade.
        expect(captureCount()).toBe(0);
        return (await (await use()).fetch(endpoint, { method: "POST" })).text();
      },
    });
    captureCount = () => f.counts().captures;
    await f.opened.runtime.engine.waitForTask(await f.start(), ctx);
    expect(modelChecks).toBe(0);
    // Original retained fence plus the transport's independently checked per-request use.
    expect(f.counts()).toEqual({ sends: 1, factories: 1, markers: 1, captures: 2 });
    expect(JSON.stringify(await f.entries())).toContain("PRIVATE_RESULT");
  }, 120_000);

  it("keeps an unused real tool owner deadline-free through an approval-like hook wait", async () => {
    const entered = gate(), release = gate();
    const f = await fixture({ lifetimeMs: 10,
      before: async () => { entered.resolve(); await release.promise; },
      execute: async () => "UNUSED",
    });
    const id = await f.start();
    try {
      await entered.promise; await new Promise(resolve => setTimeout(resolve, 50));
      const record = await f.opened.runtime.engine.getTask(id, ctx);
      expect(record?.modelOperation?.used).toBe(false);
      expect(record?.abortRequested).not.toBe(true);
      expect(f.counts()).toEqual({ sends: 0, factories: 0, markers: 0, captures: 0 });
    } finally { release.resolve(); }
    await f.opened.runtime.engine.waitForTask(id, ctx);
    expect(JSON.stringify(await f.entries())).toContain("UNUSED");
  }, 120_000);

  it.each([false, true])("retains successful service authority through awaited afterTool (revoke=%s)", async revoke => {
    const entered = gate(), release = gate();
    const f = await fixture({ after: async () => { entered.resolve(); await release.promise; } });
    const id = await f.start();
    try {
      await entered.promise;
      expect(f.counts()).toEqual({ sends: 1, factories: 1, markers: 1, captures: 2 });
      expect((await f.opened.runtime.engine.getTask(id, ctx))?.modelOperation?.used).toBe(true);
      if (revoke) await f.vault.lock();
    } finally { release.resolve(); }
    await f.opened.runtime.engine.waitForTask(id, ctx); await f.opened.runtime.engine.waitForIdle(ctx);
    expect(JSON.stringify(await f.entries()).includes("PRIVATE_RESULT")).toBe(!revoke);
    await expect(f.authority.acquire(id, slot, scope => f.slots.open(slot, scope))).rejects.toThrow();
  }, 120_000);

  it("reuses the same original scope without reacquisition", async () => {
    const f = await fixture({ execute: async (_api, use) => {
      const first = await use(), second = await use(); expect(second).toBe(first);
      expect("dispose" in first).toBe(false);
      return "REUSED";
    } });
    const id = await f.start(); await f.opened.runtime.engine.waitForTask(id, ctx);
    expect(f.counts()).toEqual({ sends: 0, factories: 1, markers: 1, captures: 1 });
  }, 120_000);

  it("pins admission before marker, rejecting source A→B→A without capture", async () => {
    const entered = gate(), release = gate();
    const f = await fixture({ marker: async () => { entered.resolve(); await release.promise; } });
    const id = await f.start();
    try { await entered.promise; f.define("fixture/B"); f.define("fixture/A"); await f.approve(); }
    finally { release.resolve(); }
    await f.opened.runtime.engine.waitForTask(id, ctx);
    expect(f.counts().captures).toBe(0); expect(f.counts().sends).toBe(0);
    expect(JSON.stringify(await f.entries())).not.toContain("PRIVATE_RESULT");
  }, 120_000);

  it("a failed durable barrier cannot capture private authority", async () => {
    const f = await fixture({ marker: async () => { throw new Error("fixture marker failure"); } });
    const id = await f.start(); await f.opened.runtime.engine.waitForTask(id, ctx);
    expect(f.counts().captures).toBe(0);
  }, 120_000);

  it("rejects a trusted factory that ignored the supplied marker", async () => {
    const f = await fixture({ ignoreMarker: true });
    const id = await f.start(); await f.opened.runtime.engine.waitForTask(id, ctx);
    expect(f.counts().markers).toBe(0); expect(f.counts().sends).toBe(0);
    expect(JSON.stringify(await f.entries())).not.toContain("PRIVATE_RESULT");
  }, 120_000);

  it.each(["reapproval", "uuid", "replacement"])("cannot renew retained authority after %s", async mutation => {
    const entered = gate(), release = gate();
    const f = await fixture({ execute: async (_api, use) => {
      await use(); entered.resolve(); await release.promise;
      await use(); // must reject rather than rerun the factory under a new grant
      return "RENEWED_AUTHORITY";
    } });
    const id = await f.start();
    try {
      await entered.promise;
      const revision = (await f.vault.status()).revision;
      if (mutation === "reapproval") {
        await f.vault.revokeUses(f.entry.id, revision); await f.approve();
      } else if (mutation === "uuid") {
        await f.vault.remove(f.entry.id, { expectedRevision: revision });
        await f.vault.create({ key: "fixture.key", value: randomBytes(32).toString("hex"), expectedRevision: (await f.vault.status()).revision });
      } else {
        await f.vault.replace(f.entry.id, { value: randomBytes(32).toString("hex"), expectedRevision: revision });
      }
    } finally { release.resolve(); }
    await f.opened.runtime.engine.waitForTask(id, ctx);
    expect(f.counts().factories).toBe(1); expect(f.counts().captures).toBe(1);
    expect(JSON.stringify(await f.entries())).not.toContain("RENEWED_AUTHORITY");
  }, 120_000);

  it("cancel/close releases retained scope and restart cannot renew a used task", async () => {
    const entered = gate();
    const f = await fixture({ execute: async (_api, use) => {
      const operation = await use(); entered.resolve();
      await new Promise<void>(resolve => {
        if (operation.signal.aborted) resolve(); else operation.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return "NEVER_ACCEPT";
    } });
    const id = await f.start(); await entered.promise;
    await f.reopen(); f.opened.runtime.engine.resume(); await f.opened.runtime.engine.waitForIdle(ctx);
    expect(f.counts().factories).toBe(1); expect(f.counts().captures).toBe(1);
    expect(JSON.stringify(await f.entries())).not.toContain("NEVER_ACCEPT");
    await expect(f.authority.acquire(id, slot, scope => f.slots.open(slot, scope))).rejects.toThrow();
  }, 120_000);
});
