import { DatabaseSync } from "node:sqlite";
import { configure, NestedCallDoc, ToolTask } from "@promi/runtime/native";
import { describe, expect, it } from "vitest";
import { createNativeHostOperations } from "../src/core/system/product-tools/host-operations.js";
import { ProductChat, rowIdentity } from "../src/core/system/product-tools/state.js";
import { args, bg, fixture } from "./native-host-security.fixture.js";

describe("actual durableSecurity host ingress", () => {
  it("keeps default ingress unavailable despite the presence of source proposals", async () => {
    const f = await fixture(), disabled = createNativeHostOperations();
    expect(disabled.toolIngressReady).toBe(false);
    expect(() => disabled.tool(f.conversation, f.row.id, rowIdentity(f.row), f.manager, "capture", "hidden_capture", args, () => {})).toThrow("can't run in this version of Promi yet");
    expect(await f.count()).toEqual([]);
  }, 120_000);

  it("allows a genuine tools-only host action under real policy, with detached exact payload and no inference/dialog authority", async () => {
    const f = await fixture();
    expect((await f.conversation.agent(bg)).callable.some(t => t.name === "hidden_capture")).toBe(false);
    const payload = structuredClone(args), pending = f.start(payload);
    payload.draft.text = "MUTATED_CALLER_BUFFER";
    const result = await pending;
    expect(result.isError).toBe(false); expect(JSON.stringify(result)).toContain("HOST_ACCEPTED:original");
    const effects = await f.count(); expect(effects).toHaveLength(1); expect(effects[0].conversation).not.toBe(f.conversation.id);
    expect(effects[0].text).toBe("original"); expect(effects[0].environmentDenials).toBe(7); expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
    const agent = await f.conversation.agent(bg);
    expect(agent.callable.some(t => t.name === "hidden_capture")).toBe(false);
    expect(agent.tools.some(t => t.name === "hidden_capture")).toBe(false);
  }, 120_000);

  it("does not use caller source/ID fields as authority for another plugin", async () => {
    const f = await fixture();
    expect(() => f.host.tool(f.conversation, f.row.id, rowIdentity(f.row), f.manager, "not-capture", "hidden_capture", args, () => {})).toThrow();
    expect(await f.count()).toEqual([]); expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
  }, 120_000);

  it("denies ordinary direct/nested/real QuickJS attempts before host effects", async () => {
    const f = await fixture(undefined, false);
    const direct = await f.ordinary("hidden_capture", args);
    expect(JSON.stringify(direct.state.outcome)).not.toContain("HOST_ACCEPTED:");
    const nested = await f.ordinary("ordinary_nested"); expect(JSON.stringify(nested.state.outcome)).toContain("NESTED_DENIED");
    const code = await f.ordinaryCode(`return await tools.hidden_capture(${JSON.stringify(args)});`);
    // Require the real codemode execution to have attempted this exact hidden name.
    expect(JSON.stringify(code)).toContain("hidden_capture");
    expect(JSON.stringify(code)).not.toContain("HOST_ACCEPTED:"); expect(await f.count()).toEqual([]);
  }, 120_000);

  it("denies a genuine owned child ToolTask with forged host IDs/kind/nonce but no private original host closure", async () => {
    const f = await fixture();
    const ids = await f.conversation.commit(async tx => {
      const definition = f.host.task;
      const fake = await tx.createTask(definition, { nonce: "forged-private-nonce" }, { ownership: { kind: "conversation" }, abandonOnRestart: true });
      const owned = await tx.createConversation({ ownership: { kind: "task", taskId: fake } });
      const source = f.manager.nativeContributions()[0]!;
      const registry = f.registry.snapshot();
      const guards = ["promi.plugin-authority", "promi.host-operations", "promi.permissions"].map(name => registry.extension(name)!);
      const tool = source.tools!.find(t => t.name === "hidden_capture")!;
      await configure(tx, owned.id, { extensions: [source, ...guards], tools: [tool], modelTools: [], model: null });
      const inner = await tx.createTask(definition, { nonce: "forged-owned-nonce" }, { conversationId: owned.id, ownership: { kind: "conversation" }, abandonOnRestart: true });
      const slot = await tx.doc(NestedCallDoc, inner, "action", null);
      const id = await tx.createTask(ToolTask, { kind: "nested", parent: inner, parentCallId: `host-${inner}`, key: "action", progress: false,
        call: { type: "toolCall", id: `host-${inner}/action`, name: "hidden_capture", arguments: args } }, { conversationId: owned.id, ownership: { kind: "task", taskId: inner }, abandonOnRestart: true });
      slot.taskId = id; return { id, fake: inner };
    }, bg);
    f.runtime.engine.resume();
    const result = await f.runtime.engine.waitForTask(ids.id, bg);
    expect(JSON.stringify(result.state.outcome)).not.toContain("HOST_ACCEPTED:"); expect(await f.count()).toEqual([]);
    expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
  }, 120_000);

  it("rejects changed payload on the actual Models/task during an awaited pre-effect hook", async () => {
    const f = await fixture("before"), pending = f.start().then(value => ({ value }), error => ({ error }));
    try { await f.entered.promise; await expect(f.alterPayload()).rejects.toThrow(); }
    finally { f.release.resolve(); }
    const result = await pending; expect(JSON.stringify(result)).not.toContain("HOST_ACCEPTED:"); expect(await f.count()).toEqual([]);
  }, 120_000);

  for (const mutation of ["source", "registryABA", "roleABA", "trustABA", "policyABA", "readyABA", "ownedAgentABA"] as const) {
    it(`withholds acceptance after actual afterTool await and ${mutation}; performed effects are not undone`, async () => {
      const f = await fixture("after"), pending = f.start().then(value => ({ value }), error => ({ error }));
      try {
        await f.entered.promise; expect(await f.count()).toHaveLength(1);
        if (mutation === "source") { f.config.setPluginOverride("capture", false); f.config.setPluginOverride("capture", undefined); }
        if (mutation === "registryABA") { const extension = f.manager.nativeContributions()[0]!; f.registry.uninstall(extension); f.registry.install(extension); }
        if (mutation === "roleABA") { f.store.upsert({ ...f.row, kind: "profile" }); f.store.upsert(f.row); }
        if (mutation === "trustABA") { const before = f.store.get(f.row.id)!.trustedDirectories; f.store.patch(f.row.id, { trustedDirectories: [{ path: f.root, access: "read-write" }] }); f.store.patch(f.row.id, { trustedDirectories: before }); }
        if (mutation === "policyABA") {
          const peer = new DatabaseSync(f.paths.databaseFile);
          try { const row = peer.prepare("SELECT document FROM security_policy_settings WHERE id=1").get()!;
            peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(String(row.document) + " ");
            peer.prepare("UPDATE security_policy_settings SET document=? WHERE id=1").run(String(row.document));
          } finally { peer.close(); }
        }
        if (mutation === "readyABA") {
          await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "preparing"; }, bg);
          await f.conversation.commit(async tx => { (await tx.doc(ProductChat, f.conversation.id)).phase = "ready"; }, bg);
        }
        if (mutation === "ownedAgentABA") {
          // Exact document retirement/recreation, not a changed final value.
          const { AgentDoc } = await import("@promi/runtime/native");
          const id = f.captured().conversationId, before = await f.runtime.engine.snapshot(AgentDoc, id, bg);
          await f.runtime.engine.commit(tx => tx.retireDoc(AgentDoc, id), bg);
          await f.runtime.engine.commit(async tx => { Object.assign(await tx.doc(AgentDoc, id), before); }, bg);
        }
      } finally { f.release.resolve(); }
      const result = await pending; expect(JSON.stringify(result)).not.toContain("HOST_ACCEPTED:");
      expect(await f.count()).toHaveLength(1); expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
    }, 120_000);
  }

  for (const effect of ["deny", "ask", "judge"] as const) it(`obeys real ${effect} policy without judge/body acquisition`, async () => {
    const f = await fixture(), state = f.policies.snapshot();
    const rule = effect === "judge" ? { id: "host", tools: ["hidden_capture"], judge: { text: "Needs independent judgment" } }
      : { id: "host", tools: ["hidden_capture"], effect, when: true };
    f.policies.replace({ ...state, activePolicyIds: [...state.activePolicyIds, "host-rule"], policies: [...state.policies, { id: "host-rule", name: "Host rule", rules: [rule] }] });
    const result = await f.start().then(value => ({ value }), error => ({ error }));
    expect(JSON.stringify(result)).not.toContain("HOST_ACCEPTED:"); expect(await f.count()).toEqual([]);
    expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
  }, 120_000);

  it("cancels the actual owned host scope during an awaited pre-effect hook", async () => {
    const f = await fixture("before"), controller = new AbortController();
    const pending = f.start(structuredClone(args), controller.signal).then(value => ({ value }), error => ({ error }));
    try { await f.entered.promise; controller.abort(); }
    finally { f.release.resolve(); }
    expect(JSON.stringify(await pending)).not.toContain("HOST_ACCEPTED:"); expect(await f.count()).toEqual([]);
    expect(f.counters()).toEqual({ http: 0, judge: 0, messages: 0 });
  }, 120_000);

  it("abandons the original host closure on real SQLite close/reopen instead of renewing nonce/source admission", async () => {
    const f = await fixture("before"), pending = f.start().then(value => ({ value }), error => ({ error }));
    await f.entered.promise; const old = f.captured();
    try { await f.close(); } finally { f.release.resolve(); }
    expect(JSON.stringify(await pending)).not.toContain("HOST_ACCEPTED:");
    const next = await f.boot(false); next.runtime.engine.resume(); await next.runtime.engine.waitForIdle(bg);
    const recovered = await next.runtime.engine.getTask(old.taskId, bg);
    expect(recovered?.state.status).toBe("terminal");
    expect(JSON.stringify(recovered?.state)).not.toContain("HOST_ACCEPTED:"); expect(await f.count()).toEqual([]);
    // No retry is implicit. A NEW human host action is the only permitted retry path.
  }, 120_000);
});
