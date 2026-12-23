import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAppPaths } from "@promi/config";
import { openPromiRuntime } from "@promi/runtime/node";
import { context, defineExtension, defineTask, defineTool, hook, NestedCallDoc, ToolTask } from "@promi/runtime/native";
import { afterEach, expect, it } from "vitest";
import { SessionStore } from "../src/core/chats/session-store.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { LifecycleGate } from "../src/core/lifecycle/gate.js";
import { NativeRootCallAuthority } from "../src/core/system/product-tools/root-call-authority.js";
import { NativePrivateAuthority } from "../src/core/vault/private-authority.js";
import { NativeModels } from "../src/core/models/models.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { productObject } from "../src/core/system/product-tools/data.js";
import { ProductChat, ready, rowIdentity } from "../src/core/system/product-tools/state.js";
import { HistoryImports } from "../src/core/chats/history-intent.js";

const bg = context.BACKGROUND_CONTEXT;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
const Caller = defineTask<null, { phase: "start" } | { phase: "done" }, string>({
  name: "test.root-authority-caller", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    start: (task, api, ctx) => api.commit(async tx => {
      const index = await tx.doc(NestedCallDoc, task.id, "call", null);
      const child = await tx.createTask(ToolTask, { kind: "nested", parent: task.id, parentCallId: "root-source", key: "call", progress: false,
        call: { type: "toolCall", id: "root-source/call", name: "threads", arguments: { kind: "metadata" } } },
      { ownership: { kind: "task", taskId: task.id } });
      index.taskId = child;
      return { status: "waiting", checkpoint: { phase: "done" }, on: [child], policy: "allSettled" };
    }, ctx),
    done: async (task, api, ctx) => {
      const result = (await api.snapshot(NestedCallDoc, task.id, "call", ctx))?.result;
      await api.commit(() => ({ status: "terminal", outcome: { status: "completed", result: JSON.stringify(result) } }), ctx);
    },
  }, abort: (_task, api, ctx) => api.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
// Kernel caller-owner contracts, NOT full NativeProductBindings/HTTP/child capability acceptance.
// All stores/registry/tasks/Models are real; no provider or automation is executed.
async function fixture(after: () => Promise<void> = async () => {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-root-authority-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  const store = SessionStore.load(paths.databaseFile); cleanup.push(() => store.close());
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  const policies = new ToolPolicyStore(paths.databaseFile); cleanup.push(() => policies.close());
  const automationStore = new AutomationStore(paths.databaseFile);
  const automations = new AutomationManager(automationStore, { async execute() { throw new Error("This owner fixture never runs automations"); } }, new LifecycleGate());
  cleanup.push(() => automations.close());
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(async () => { throw new Error("No external HTTP in this owner fixture"); }));
  const native = new NativeModels(new NativeModelAuth(config, slots), { authContext: { env: async () => undefined, fileExists: async () => false } });
  cleanup.push(() => native.close());
  const privateAuthority = new NativePrivateAuthority(native); cleanup.push(() => privateAuthority.close());
  let authority: NativeRootCallAuthority;
  let executed = 0;
  const probe = defineTool({ name: "threads", description: "Actual source-owner kernel probe", replay: "safe",
    parameters: { type: "object", properties: { kind: { const: "metadata" } }, required: ["kind"], additionalProperties: false },
    async execute(args, api, ctx) {
      const request = { taskId: api.taskId, conversationId: api.conversationId, tool: "threads", arguments: productObject(args), phase: "execution" as const };
      expect(() => privateAuthority.assertTask(api.taskId, native.models)).toThrow(); // Real service-root view is not this task's view.
      const result = await authority.resolve(request, api, ctx); result.assertCurrent(); executed++;
      return { output: [{ type: "text", text: `ROOT_OWNER:${result.principal.role}` }] };
    },
  });
  const extension = defineExtension({ name: "promi.product-tools", tools: [probe], hooks: [hook(ToolTask, { afterTool: async () => { await after(); } })] });
  const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") }, {
    models: native.models, extensions: [extension, defineExtension({ name: "test.root-caller", tasks: [Caller] })],
    beginModelOperation: privateAuthority.beginModelOperation,
    policy: async (call, conversationId, ctx, _phase, taskId, models) => {
      await authority.provePolicy({ taskId, conversationId, tool: call.name, arguments: { kind: "metadata" }, phase: "beforeTool" }, models, ctx);
      return { kind: "allow", revision: "actual-root-owner-fixture" };
    },
  });
  cleanup.push(() => opened.close());
  authority = new NativeRootCallAuthority({ runtime: opened.runtime, privateAuthority, store, config, policies, automations,
    trustedDirectories: new TrustedDirectories(paths, {}), enabled: () => true });
  const row = { id: randomBytes(8).toString("hex"), kind: "profile" as const, title: "Root", sessionFile: "", createdAt: 1, updatedAt: 1 };
  store.upsert(row);
  const owner = await opened.runtime.create(row.id, { cwd: paths.workspaceDir });
  await owner.commit(async tx => {
    Object.assign(await tx.doc(ProductChat, owner.id), { phase: "ready", publicId: row.id, rowIdentity: rowIdentity(row) });
    await ready(tx, owner.id, row.id, rowIdentity(row));
  }, bg);
  return { root, paths, opened, store, row, owner, authority, privateAuthority, executed: () => executed,
    async run() {
      const id = await owner.commit(tx => tx.createTask(Caller, null, { ownership: { kind: "conversation" } }), bg);
      return opened.runtime.engine.waitForTask(id, bg);
    },
  };
}

it("resolves genuine root task/registration/adoption evidence without an assistant or fake API", async () => {
  const f = await fixture();
  const result = await f.run();
  expect(f.executed()).toBe(1);
  expect(result.state.outcome.status).toBe("completed");
  if (result.state.outcome.status === "completed") expect(result.state.outcome.result).toContain("ROOT_OWNER:main");
});

it("per-chat trust SQL ABA cannot renew the original source even without an overlay notification", async () => {
  const entered = gate(), release = gate();
  const f = await fixture(async () => { entered.resolve(); await release.promise; });
  const pending = f.run();
  try {
    await entered.promise;
    const original = f.store.get(f.row.id)!.trustedDirectories;
    f.store.patch(f.row.id, { trustedDirectories: [{ path: f.root, access: "read-write" }] });
    f.store.patch(f.row.id, { trustedDirectories: original });
  } finally { release.resolve(); }
  const result = await pending;
  expect(f.executed()).toBe(1);
  expect(JSON.stringify(result.state.outcome)).not.toContain("ROOT_OWNER:main");
});

it("peer SQL policy document ABA with unchanged revision cannot revive an in-flight native source", async () => {
  const entered = gate(), release = gate();
  const f = await fixture(async () => { entered.resolve(); await release.promise; });
  const pending = f.run();
  try {
    await entered.promise;
    const peer = new DatabaseSync(f.paths.databaseFile);
    try {
      const row = peer.prepare("SELECT document FROM security_policy_settings WHERE id=1").get()!;
      peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(String(row.document) + " ");
      peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(String(row.document));
    } finally { peer.close(); }
  } finally { release.resolve(); }
  const result = await pending;
  expect(f.executed()).toBe(1);
  expect(JSON.stringify(result.state.outcome)).not.toContain("ROOT_OWNER:main");
});

it("identical history retirement/recreation during actual afterTool cannot renew root publication authority", async () => {
  const entered = gate(), release = gate();
  const f = await fixture(async () => { entered.resolve(); await release.promise; });
  const pending = f.run();
  try {
    await entered.promise;
    const engine = f.opened.runtime.engine;
    const before = await engine.snapshot(HistoryImports, bg);
    if (!before) throw new Error("Actual ready() history journal was not materialized");
    await engine.commit(tx => tx.retireDoc(HistoryImports), bg);
    await engine.commit(async tx => { Object.assign(await tx.doc(HistoryImports), before); }, bg);
    expect(await engine.snapshot(HistoryImports, bg)).toEqual(before);
  } finally { release.resolve(); }
  const result = await pending;
  expect(f.executed()).toBe(1);
  expect(JSON.stringify(result.state.outcome)).not.toContain("ROOT_OWNER:main");
});

it("native readiness ABA during awaited afterTool poisons original source and withholds accepted data", async () => {
  const entered = gate(), release = gate();
  const f = await fixture(async () => { entered.resolve(); await release.promise; });
  const pending = f.run();
  try {
    await entered.promise;
    await f.owner.commit(async tx => { (await tx.doc(ProductChat, f.owner.id)).phase = "preparing"; }, bg);
    await f.owner.commit(async tx => { (await tx.doc(ProductChat, f.owner.id)).phase = "ready"; }, bg);
  } finally { release.resolve(); }
  const result = await pending;
  expect(f.executed()).toBe(1);
  expect(JSON.stringify(result.state.outcome)).not.toContain("ROOT_OWNER:main");
});
