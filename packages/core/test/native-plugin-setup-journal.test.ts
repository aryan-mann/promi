// UNRUN. Actual durable PluginSetupStateStore boundary, NOT Vault/setup/native acceptance.
// Descriptor below is a metadata fixture, not a prospective consumer authorization.
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginSetupStateStore, type NativeSetupPhase, type NativeSetupJournalMetadata } from "../src/core/system/plugins/setup-state.js";
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-setup-journal-")); roots.push(root);
  const path = join(root, "setup.json");
  const metadata: NativeSetupJournalMetadata = { sourceIdentity: "boundary-source", sourceRevision: "boundary-revision", schemaDigest: "a".repeat(64),
    settingsDigest: "b".repeat(64), consumer: "boundary-consumer", endpoint: "https://example.invalid/api", slot: "boundary-slot",
    configRevision: 3, managerRevision: 7, entryId: randomUUID(), keyRevision: 2 };
  return { path, metadata, store: new PluginSetupStateStore(path), operation: randomUUID() };
}
const order: NativeSetupPhase[] = ["prepared", "approved", "config-published", "rebound", "selection-published"];
describe("native setup durable journal primitive (UNRUN boundary units)", () => {
  it("persists each phase, refuses skips/wrong operation and fences every incomplete restart without auth/network", () => {
    for (let last = 0; last < order.length; last++) {
      const f = fixture();
      f.store.prepareNative("demo", f.operation, f.metadata, () => {});
      expect(() => f.store.transitionNative("demo", { operationId: f.operation, phase: "prepared" }, "rebound", () => {})).toThrow();
      for (let i = 1; i <= last; i++) f.store.transitionNative("demo", { operationId: f.operation, phase: order[i - 1]! }, order[i]!, () => {});
      expect(() => f.store.completeNative("demo", randomUUID(), () => {})).toThrow();
      const reopened = new PluginSetupStateStore(f.path); reopened.recoverNativeInterrupted();
      expect(reopened.get("demo")?.phase).toBe("needs-attention");
      expect(reopened.get("demo")?.native).toEqual(f.metadata);
      expect(() => reopened.completeNative("demo", f.operation, () => {})).toThrow();
      expect(() => reopened.delete("demo", f.operation)).toThrow();
      const disk = JSON.parse(readFileSync(f.path, "utf8"));
      expect(Object.keys(disk.entries.demo.native).sort()).toEqual(Object.keys(f.metadata).sort());
    }
  });
  it("retains an ABA fence through prepare/publish/clear and prevents alias mutation of captured metadata", () => {
    const f = fixture(), start = f.store.revision();
    f.store.prepareNative("demo", f.operation, f.metadata, () => {});
    const captured = f.store.get("demo")!; captured.native!.endpoint = "https://example.invalid/changed";
    expect(f.store.get("demo")?.native?.endpoint).toBe(f.metadata.endpoint);
    expect(() => f.store.set("demo", { operationId: f.operation, phase: "pending" })).toThrow();
    for (let i = 1; i < order.length; i++) f.store.transitionNative("demo", { operationId: f.operation, phase: order[i - 1]! }, order[i]!, () => {});
    f.store.completeNative("demo", f.operation, () => {});
    expect(f.store.get("demo")).toBeUndefined(); expect(f.store.revision()).toBeGreaterThan(start);
  });
  it("checks again at durable rename; denial poisons the in-memory writer rather than retrying uncertain authority", () => {
    const f = fixture(); let checks = 0;
    expect(() => f.store.prepareNative("demo", f.operation, f.metadata, () => { if (++checks > 1) throw new Error("revoked"); })).toThrow();
    expect(checks).toBe(2); expect(() => f.store.revision()).toThrow(); expect(() => f.store.getForAuthority("demo")).toThrow();
    // Existing recovery readers retain last-known DATA, never a live execution grant.
    expect(f.store.get("demo")).toBeUndefined();
    expect(new PluginSetupStateStore(f.path).get("demo")).toBeUndefined();
  });
});
