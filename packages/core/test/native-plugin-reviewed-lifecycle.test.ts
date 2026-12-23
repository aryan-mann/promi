// UNRUN. Real PluginLifecycle/filesystem/InteractionBroker/approval-plan boundary units.
// ProductCall is explicitly a boundary fixture, NOT native ToolTask acceptance or host authority.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginLifecycle } from "../src/core/system/plugins/lifecycle.js";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { NativeProductApprovalPlans } from "../src/core/system/product-tools/approval-plans.js";
import type { ProductCall } from "../src/core/system/product-tools/tool-contracts.js";
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-reviewed-lifecycle-")); roots.push(root);
  const source = join(root, "source"), managedPluginsDir = join(root, "managed"); mkdirSync(source);
  function version(value: string, dataVersion: number) {
    writeFileSync(join(source, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "demo", version: value, description: "Boundary fixture", extensions: { "com.promi": { dataVersion } } }));
  }
  version("1.0.0", 1);
  let held = false, ownerEpoch = 1, callerEpoch = 1; let onCheck: (() => void) | undefined;
  const broker = new InteractionBroker(), approvals = new NativeProductApprovalPlans(broker), stop = new AbortController();
  const call: ProductCall = { principal: { chatId: "boundary", conversationId: 1, taskId: 2, rootTaskId: 2, role: "chat", temporary: false,
    automation: false, unattended: false, interactive: true, source: { id: "boundary", fingerprint: "fixture" } },
    callId: "boundary", signal: stop.signal,
    assertCurrent() { stop.signal.throwIfAborted(); if (callerEpoch !== 1) throw new Error("Caller revoked"); },
    async revalidate() { this.assertCurrent(); } };
  const lifecycle = new PluginLifecycle({ managedPluginsDir, agentPluginRoots: [join(managedPluginsDir, "active")] }, {
    owner: () => undefined, problem: () => undefined,
    reserveMutation() { if (held) throw new Error("Lease held"); held = true; return () => { held = false; }; },
    assertMutationCurrent() { if (!held) throw new Error("No lease"); onCheck?.(); },
    apply: async (_id, _enabled, publishSelection) => { if (!held) throw new Error("Lease lost before apply"); publishSelection(); },
  });
  async function question() {
    return new Promise<ReturnType<InteractionBroker["snapshot"]>[number]>(resolve => {
      const current = broker.snapshot()[0]; if (current) return resolve(current);
      const off = broker.subscribe(() => { const q = broker.snapshot()[0]; if (q) { off(); resolve(q); } });
    });
  }
  async function answer(confirmed: boolean) { const q = await question(); broker.respond({ kind: "confirm", interactionId: q.id, confirmed }); }
  function run(action: "activate" | "rollback" | "restore" | "remove") {
    return lifecycle.runReviewed({ action, plugin: "demo" }, call, approvals, () => ownerEpoch);
  }
  return { root, source, managedPluginsDir, lifecycle, broker, stop, version, call, approvals, question, answer, run,
    held: () => held, revokeOwner: () => { ownerEpoch++; }, revokeCaller: () => { callerEpoch++; },
    onCheck: (callback: () => void) => { onCheck = callback; } };
}
describe("reviewed actual lifecycle mutation lease (UNRUN boundary units)", () => {
  it("holds its actual lease across consent and preserves monotonic data downgrade/rollback semantics", async () => {
    const f = fixture(); f.lifecycle.prepare(f.source);
    const first = f.run("activate"); await f.question(); expect(f.held()).toBe(true);
    await expect(f.lifecycle.remove("demo")).rejects.toThrow("Lease held");
    await f.answer(true); await first; expect(f.held()).toBe(false);
    f.version("2.0.0", 2); f.lifecycle.prepare(f.source);
    const next = f.run("activate"); await f.answer(true); await next;
    const rollback = f.run("rollback"), q = await f.question();
    expect(JSON.stringify(q)).toContain("may misread or damage");
    await f.answer(true); await rollback;
    expect(f.lifecycle.inspect()[0]?.current?.version).toBe("1.0.0");
    expect(f.lifecycle.inspect()[0]?.data?.version).toBe(2);
    const revision = JSON.parse(readFileSync(join(f.managedPluginsDir, "lifecycle.json"), "utf8")).revision;
    expect(revision).toBeGreaterThan(0);
  });
  it("rejects source and owner changes after consent, cancellation and decline without activation", async () => {
    for (const race of ["source", "owner", "caller", "cancel", "decline"] as const) {
      const f = fixture(); f.lifecycle.prepare(f.source);
      const pending = f.run("activate");
      const checked = race === "decline" ? expect(pending).resolves.toEqual({ status: "cancelled" }) : expect(pending).rejects.toThrow();
      await f.question();
      if (race === "source") {
        const id = f.lifecycle.inspect()[0]!.pending!.id;
        writeFileSync(join(f.managedPluginsDir, "demo/.copies", id, "extra.txt"), "changed");
      } else if (race === "owner") f.revokeOwner();
      else if (race === "caller") f.revokeCaller();
      else if (race === "cancel") f.stop.abort();
      if (race !== "cancel") await f.answer(race !== "decline");
      await checked; expect(f.lifecycle.inspect()[0]?.enabled).toBe(false); expect(f.held()).toBe(false);
    }
  });
  it("compares source/state/data-risk again at final record rename, not just after UI", async () => {
    const f = fixture(); f.lifecycle.prepare(f.source);
    const pending = f.run("activate"), rejected = expect(pending).rejects.toThrow("changed"); await f.question();
    let checks = 0;
    f.onCheck(() => {
      if (++checks !== 2) return; // first post-consent check, then actual writer admission
      const path = join(f.managedPluginsDir, "lifecycle.json");
      const record = JSON.parse(readFileSync(path, "utf8"));
      record.revision = (record.revision ?? 0) + 1; record.plugins.demo.data = { version: 9, copy: "built-in" };
      writeFileSync(path, JSON.stringify(record));
    });
    await f.answer(true); await rejected;
    expect(f.lifecycle.inspect()[0]?.enabled).toBe(false);
    expect(f.lifecycle.inspect()[0]?.data?.version).toBe(9);
    expect(f.held()).toBe(false);
  });
});
