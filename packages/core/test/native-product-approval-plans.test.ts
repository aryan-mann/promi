// UNRUN. Isolated UI/domain-boundary fixtures, NOT native-service integration certification.
// ProductCall below is explicitly a boundary fixture, not a fabricated ToolExecutionApi,
// model, session, runtime, task graph resolver, or production authority implementation.
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { describe, expect, it } from "vitest";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { SessionStore } from "../src/core/chats/session-store.js";
import { NativeProductApprovalPlans } from "../src/core/system/product-tools/approval-plans.js";
import type { ProductCall, ProductConfirmation } from "../src/core/system/product-tools/tool-contracts.js";

function boundary() {
  const broker = new InteractionBroker(), approvals = new NativeProductApprovalPlans(broker);
  const stop = new AbortController(); let epoch = 1;
  const call: ProductCall = {
    principal: { chatId: "boundary-chat", taskId: 7, conversationId: 3, rootTaskId: 5,
      role: "chat", automation: false, temporary: false, unattended: false, interactive: true,
      source: { id: "explicit-ui-boundary-fixture", fingerprint: "fixture-epoch-1" } },
    callId: "fixture-call", signal: stop.signal,
    assertCurrent() { stop.signal.throwIfAborted(); if (epoch !== 1) throw new Error("Fixture epoch changed"); },
    async revalidate() { this.assertCurrent(); },
  };
  return { broker, approvals, call, stop, revoke() { epoch++; } };
}
const confirmation = (): ProductConfirmation => Object.freeze({ title: "Apply?", message: "Exact boundary operation" });
async function answer(f: ReturnType<typeof boundary>, confirmed: boolean) {
  // Broker publication happens after async revalidation. No sleeps or polling timers.
  const request = await new Promise<ReturnType<InteractionBroker["snapshot"]>[number]>(resolve => {
    const existing = f.broker.snapshot()[0]; if (existing) { resolve(existing); return; }
    const off = f.broker.subscribe(() => { const current = f.broker.snapshot()[0]; if (current) { off(); resolve(current); } });
  });
  f.broker.respond({ kind: "confirm", interactionId: request.id, confirmed });
}
describe("native product opaque consent owner (UNRUN boundary units)", () => {
  it("requires the actual broker receipt, exact plan object and exact call; consumes once", async () => {
    const f = boundary(), plan = confirmation();
    expect(() => f.approvals.consume(f.call, plan)).toThrow("No host approval");
    const pending = f.approvals.confirm(f.call, plan); await answer(f, true); expect(await pending).toBe(true);
    expect(() => f.approvals.consume(f.call, { ...plan })).toThrow("No host approval");
    expect(() => f.approvals.consume({ ...f.call }, plan)).toThrow("No host approval");
    f.approvals.consume(f.call, plan);
    expect(() => f.approvals.consume(f.call, plan)).toThrow("No host approval");
  });
  it("rejects changed ownership epochs after consent and again at synchronous final consumption", async () => {
    const f = boundary(), plan = confirmation();
    const pending = f.approvals.confirm(f.call, plan); const rejected = expect(pending).rejects.toThrow("epoch changed");
    await answer(f, true); f.revoke(); await rejected;
    const next = boundary(), nextPlan = confirmation();
    const approved = next.approvals.confirm(next.call, nextPlan); await answer(next, true); await approved;
    next.revoke(); expect(() => next.approvals.consume(next.call, nextPlan)).toThrow("epoch changed");
  });
  it("a cancelled or declined interaction never becomes an approval", async () => {
    const f = boundary(), plan = confirmation();
    const pending = f.approvals.confirm(f.call, plan); await answer(f, false); expect(await pending).toBe(false);
    expect(() => f.approvals.consume(f.call, plan)).toThrow("No host approval");
    const aborting = f.approvals.confirm(f.call, confirmation());
    const rejected = expect(aborting).rejects.toThrow(); f.stop.abort(); await rejected;
  });
  it("real config revision and SQLite resource owners reject stale publication, including an initially no-op plan", async () => {
    const root = mkdtempSync(join(tmpdir(), "promi-binding-boundary-"));
    const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
    for (const path of requiredDirectories(paths)) mkdirSync(path, { recursive: true });
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    const store = SessionStore.load(paths.databaseFile);
    const f = boundary();
    try {
      store.upsert({ id: f.call.principal.chatId, kind: "chat", title: "Boundary", sessionFile: "", createdAt: 1, updatedAt: 1 });
      const prepared = config.prepareConfigMutation("core.timezone", "set", { value: "UTC" });
      config.commitConfigMutation(prepared);
      const noop = config.prepareConfigMutation("core.timezone", "set", { value: "UTC" });
      const plan = confirmation(), approval = f.approvals.confirm(f.call, plan);
      expect(f.broker.snapshot()).toHaveLength(0); // async admission has not published yet
      await answer(f, true); await approval;
      config.commitConfigMutation(config.prepareConfigMutation("core.timezone", "set", { value: "Europe/London" }));
      f.approvals.consume(f.call, plan);
      expect(() => config.commitConfigMutation(noop)).toThrow("changed");
      expect(config.snapshot().value.timezone).toBe("Europe/London");
      store.patch(f.call.principal.chatId, { resources: [{ title: "Work", description: "Boundary persistence", uri: "https://example.invalid/work" }] });
      const second = SessionStore.load(paths.databaseFile);
      try { expect(second.get(f.call.principal.chatId)?.resources).toHaveLength(1); } finally { second.close(); }
    } finally { store.close(); config.close(); rmSync(root, { recursive: true, force: true }); }
  });
});
