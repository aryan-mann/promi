import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutomationStore } from "../src/features/automations/store.js";
import { AutomationManager } from "../src/features/automations/manager.js";
import { SessionStore } from "../src/core/chats/session-store.js";

describe("automation domain revision invariants", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    try { for (const cleanup of cleanups.splice(0)) await cleanup(); }
    finally { vi.useRealTimers(); }
  });

  it.each(["completed", "failed"] as const)("persists a %s run despite a throwing presentation subscriber", async (status) => {
    const root = mkdtempSync(join(tmpdir(), "promi-automation-observer-"));
    const file = join(root, "promi.sqlite");
    SessionStore.load(file).close();
    const execute = vi.fn(async () => {
      if (status === "failed") throw new Error("Runner failed");
    });
    const manager = new AutomationManager(new AutomationStore(file), { execute });
    cleanups.push(async () => { await manager.close(); rmSync(root, { recursive: true, force: true }); });
    manager.subscribe(() => { throw new Error("Observer failed"); });
    const observedStatuses: string[] = [];
    manager.subscribe(() => {
      const run = manager.snapshot().runs[0];
      if (run) observedStatuses.push(run.status);
    });
    manager.start();
    const automation = manager.create({ name: "Observed", enabled: true, trigger: { kind: "manual" }, prompt: "Run", runVisibility: "hidden", model: { provider: "test", id: "test-model" }, thinkingLevel: "off" });
    const run = manager.runNow(automation.id, automation.revision);
    await Promise.resolve();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(manager.history(automation.id)[0]).toMatchObject({
      id: run?.id, status,
      ...(status === "failed" ? { error: "Runner failed" } : {}),
    });
    expect(observedStatuses).toEqual(["queued", "running", status]);
  });

  it("rejects stale update/delete/trigger and preserves schedule on conflict", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-09T12:00:00Z"));
    const root = mkdtempSync(join(tmpdir(), "promi-automation-domain-"));
    const file = join(root, "promi.sqlite");
    SessionStore.load(file).close();
    const store = new AutomationStore(file);
    const other = new AutomationStore(file);
    const executed: string[] = [];
    const manager = new AutomationManager(store, { async execute({ automation }) { executed.push(automation.prompt); } });
    cleanups.push(async () => { other.close(); await manager.close(); rmSync(root, { recursive: true, force: true }); });
    manager.start();
    const first = manager.create({ name: "Scheduled", enabled: true, trigger: { kind: "schedule", cron: "* * * * * *", timezone: "Asia/Kolkata" }, prompt: "old", runVisibility: "hidden", model: { provider: "test", id: "test-model" }, thinkingLevel: "off" });
    expect(first.revision).toBe(1);
    const second = other.update(first.id, { prompt: "new" }, first.revision);
    expect(second?.revision).toBe(2);
    expect(() => manager.update(first.id, { enabled: false }, first.revision)).toThrow("changed");
    expect(() => manager.delete(first.id, first.revision)).toThrow("changed");
    expect(() => manager.runNow(first.id, first.revision)).toThrow("changed");
    expect(manager.get(first.id)?.nextRunAt).toBeDefined();
    expect(executed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(executed).toEqual(["new"]); // The rejected delete did not stop the live Croner job.
    const run = manager.runNow(first.id, 2);
    expect(run).toBeDefined();
    expect(executed).toEqual(["new", "new"]);
    expect(manager.isRunChat(run?.sessionId ?? "")).toBe(true);
    expect(manager.delete(first.id, 2)).toBe(true);
    expect(manager.history(first.id)).toEqual([]);
    expect(manager.isRunChat(run?.sessionId ?? "")).toBe(true);
  });
});
