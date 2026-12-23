import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertProfileIdle, claimSupervisor, inspectProfileOwner, ProfileBusyError } from "../../scripts/lifecycle-process.mjs";

// Filesystem ownership tests only; never spawn Promi or send a terminating signal.
describe("lifecycle profile ownership", () => {
  it("refuses a second supervisor and permits explicit release", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-lifecycle-owner-"));
    try {
      const path = join(root, "owner.lock");
      const first = claimSupervisor(path);
      expect(() => claimSupervisor(path)).toThrow(/already owns/);
      first.release();
      const second = claimSupervisor(path);
      second.release();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("fails closed for incomplete locks and for a live core owner", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-lifecycle-core-owner-"));
    try {
      expect(() => assertProfileIdle(root)).not.toThrow();
      const lock = join(root, "core.lock");
      mkdirSync(lock);
      expect(() => assertProfileIdle(root)).toThrow(ProfileBusyError);
      expect(inspectProfileOwner(root)).toEqual({ pid: null });
      writeFileSync(join(lock, "owner.json"), JSON.stringify({ version: 1, pid: process.pid, token: "test-owner" }));
      expect(() => assertProfileIdle(root)).toThrow(ProfileBusyError);
      expect(inspectProfileOwner(root)).toEqual({ pid: process.pid });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
