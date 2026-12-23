import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LifecycleConfirmations, canCancelLifecycle, compatibleRollback, generationMatches } from "../../scripts/lifecycle-supervisor.mjs";
import { applicationWaitingPage, pageForGeneration } from "../../scripts/lifecycle-browser.mjs";
import { validateCoreConnection } from "../../scripts/lifecycle-process.mjs";

// Focused host policy tests. These do not start an application or prove E2E safety.
describe("lifecycle confirmation policy", () => {
  it("allows first-build recovery with an explicitly confirmed absent generation", () => {
    const policy = new LifecycleConfirmations();
    const prepared = policy.prepare("rebuild", null, null);
    expect(policy.confirm({ confirmation: prepared.confirmation, requestId: "first-build" }, null, false, (action) => action).job).toBe("rebuild");
    expect(() => policy.prepare("restart", null, null)).toThrow("Stale");
    expect(() => policy.prepare("rollback", null, null)).toThrow("Stale");
  });
  it("does not consume or deduplicate a job whose durable acknowledgement failed", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-confirm-unit-"));
    try {
      const directory = join(root, "acknowledgements");
      writeFileSync(directory, "a file cannot contain a job");
      const policy = new LifecycleConfirmations();
      const prepared = policy.prepare("restart", "build-a", "build-a");
      const input = { confirmation: prepared.confirmation, requestId: "request-1" };
      const acknowledge = () => {
        const job = { id: "job-1" };
        writeFileSync(join(directory, "job.json"), JSON.stringify(job));
        return job;
      };
      expect(() => policy.confirm(input, "build-a", false, acknowledge)).toThrow();
      rmSync(directory);
      mkdirSync(directory);
      expect(policy.confirm(input, "build-a", false, acknowledge)).toEqual({ job: { id: "job-1" }, duplicate: false });
      expect(policy.confirm(input, "build-a", true, acknowledge).duplicate).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("requires an unexpired generation-bound preparation before confirmation", () => {
    let now = 0;
    const policy = new LifecycleConfirmations({ now: () => now, nonce: () => "private-nonce" });
    const prepared = policy.prepare("rebuild", "build-a", "build-a");
    const input = { confirmation: prepared.confirmation, requestId: "request-1" };
    const job = () => ({ id: "job-1" });
    expect(() => policy.confirm(input, "build-b", false, job)).toThrow(/generation/);
    now = 60_000;
    expect(() => policy.confirm(input, "build-a", false, job)).toThrow(/expired/);
  });

  it("deduplicates the exact confirmed request and rejects nonce or request identity reuse", () => {
    const policy = new LifecycleConfirmations({ nonce: () => "private-nonce" });
    const prepared = policy.prepare("restart", "build-a", "build-a");
    const input = { confirmation: prepared.confirmation, requestId: "request-1" };
    let executions = 0;
    const job = () => ({ id: `job-${++executions}` });
    expect(policy.confirm(input, "build-a", false, job).duplicate).toBe(false);
    expect(policy.confirm(input, "build-b", true, job)).toEqual({ job: { id: "job-1" }, duplicate: true });
    expect(executions).toBe(1);
    expect(() => policy.confirm({ ...input, confirmation: "different" }, "build-a", false, job)).toThrow(/different input/);
    expect(() => policy.confirm({ ...input, requestId: "request-2" }, "build-a", false, job)).toThrow(/prepare again/);
  });

  it("does not consume confirmation while another operation owns execution", () => {
    const policy = new LifecycleConfirmations();
    const prepared = policy.prepare("restart", "build-a", "build-a");
    const input = { confirmation: prepared.confirmation, requestId: "request-1" };
    expect(() => policy.confirm(input, "build-a", true, () => null)).toThrow(/active/);
    expect(policy.confirm(input, "build-a", false, () => "accepted").job).toBe("accepted");
  });

  it("rejects stale preparation and only allows cancel before stopping", () => {
    const policy = new LifecycleConfirmations();
    expect(() => policy.prepare("restart", "old", "new")).toThrow(/Stale/);
    expect(canCancelLifecycle("building")).toBe(true);
    expect(canCancelLifecycle("installing")).toBe(true);
    expect(canCancelLifecycle("draining")).toBe(true);
    for (const phase of ["cancelling", "stopping", "starting", "publishing", "succeeded", "failed", "cancelled"]) expect(canCancelLifecycle(phase)).toBe(false);
    expect(generationMatches(undefined, undefined)).toBe(false);
    expect(generationMatches("old", "new")).toBe(false);
  });
});

describe("generation publication boundaries", () => {
  it("keeps checking during the initial build without needing renderer assets", () => {
    const page = applicationWaitingPage({
      supported: true, generation: null, rollbackAvailable: false,
      job: { id: "initial", action: "rebuild", phase: "building", createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), logs: [] },
    });
    expect(page).toContain('<meta http-equiv="refresh" content="2">');
    expect(page).toContain("The first build can take a few minutes.");
    expect(applicationWaitingPage()).toContain("Your workspace will open automatically");
  });

  it("shows startup failures as escaped text and stops automatic refresh", () => {
    const page = applicationWaitingPage({
      supported: true, generation: null, rollbackAvailable: false,
      job: { id: "initial", action: "rebuild", phase: "failed", error: 'Recovery required <script>alert("x")</script>', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), logs: [] },
    });
    expect(page).toContain("Promi couldn’t start");
    expect(page).toContain("Recovery required &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(page).not.toContain('http-equiv="refresh"');
    expect(page).toContain('href="/__supervisor"');
  });

  it("requires an affirmative compatibility match, never a missing descriptor", () => {
    const current = { compatibilityFingerprint: "same-runtime" };
    expect(compatibleRollback(current, null)).toBe(false);
    expect(compatibleRollback(current, { compatibilityFingerprint: "different-runtime" })).toBe(false);
    expect(compatibleRollback(current, { compatibilityFingerprint: "same-runtime" })).toBe(true);
  });

  it("binds page metadata and relative renderer references to one generation", () => {
    const html = '<head><script src="./assets/app.js"></script><link href="/assets/app.css"><link href="data:image/png;base64,x"></head>';
    const page = pageForGeneration(html, "build-a");
    expect(page).toContain('name="promi-generation" content="build-a"');
    expect(page).toContain('src="/__promi/assets/build-a/assets/app.js"');
    expect(page).toContain('href="/__promi/assets/build-a/assets/app.css"');
    expect(page).toContain('href="data:image/png;base64,x"');
    expect(() => pageForGeneration(html, '"><script>')).toThrow();
  });

  it("never returns lifecycle credentials in the browser connection", () => {
    const connection = validateCoreConnection({ type: "promi-core-ready", httpOrigin: "http://127.0.0.1:1234", webSocketUrl: "ws://127.0.0.1:1234/pi", serverId: "server", token: "x".repeat(64) });
    expect(connection).not.toHaveProperty("lifecycleKey");
    expect(() => validateCoreConnection({ ...connection, type: "promi-core-ready", lifecycleKey: "host-only" })).toThrow();
    for (const webSocketUrl of ["ws://127.0.0.1:5678/pi", "ws://127.0.0.1:1234/other", "ws://user@127.0.0.1:1234/pi", "ws://127.0.0.1:1234/pi?token=secret"]) {
      expect(() => validateCoreConnection({ ...connection, type: "promi-core-ready", webSocketUrl })).toThrow();
    }
    expect(() => validateCoreConnection({ ...connection, type: "promi-core-ready", httpOrigin: "http://example.com:1234" })).toThrow(/loopback/);
  });
});
