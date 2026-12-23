import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { acquireProfileLock } from "../src/core/lifecycle/profile-lock.js";

describe("profile ownership lock", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function setup(): string {
    const root = mkdtempSync(join(tmpdir(), "promi-profile-lock-"));
    roots.push(root);
    return join(root, "core.lock");
  }

  it("allows exactly one live owner and releases for the next core", () => {
    const lockDirectory = setup();
    const first = acquireProfileLock(lockDirectory, {
      pid: 101,
      token: "first",
      isProcessAlive: () => true,
    });

    expect(() => acquireProfileLock(lockDirectory, {
      pid: 202,
      token: "second",
      isProcessAlive: () => true,
    })).toThrow(/already open by process 101/);

    first.release();
    const second = acquireProfileLock(lockDirectory, {
      pid: 202,
      token: "second",
      isProcessAlive: () => true,
    });
    second.release();
  });

  it("reclaims a lock only after its recorded process is dead", () => {
    const lockDirectory = setup();
    mkdirSync(lockDirectory, { mode: 0o700 });
    writeFileSync(join(lockDirectory, "owner.json"), JSON.stringify({
      version: 1,
      pid: 101,
      token: "stale",
      acquiredAt: "2026-01-01T00:00:00.000Z",
    }));

    const lock = acquireProfileLock(lockDirectory, {
      pid: 202,
      token: "replacement",
      isProcessAlive: (pid) => pid !== 101,
    });
    lock.release();
  });

  it("fails closed when an incomplete or malformed claim has no verifiable owner", () => {
    const lockDirectory = setup();
    mkdirSync(lockDirectory, { mode: 0o700 });

    expect(() => acquireProfileLock(lockDirectory, {
      pid: 202,
      isProcessAlive: () => false,
    })).toThrow(/has no valid owner; refusing to open the profile/);
  });

  it("does not remove a lock whose ownership changed before release", () => {
    const lockDirectory = setup();
    const lock = acquireProfileLock(lockDirectory, {
      pid: 101,
      token: "first",
      isProcessAlive: () => true,
    });
    writeFileSync(join(lockDirectory, "owner.json"), JSON.stringify({
      version: 1,
      pid: 202,
      token: "replacement",
      acquiredAt: "2026-01-01T00:00:00.000Z",
    }));

    const replacement = readFileSync(join(lockDirectory, "owner.json"));
    expect(() => lock.release()).toThrow("Profile lock acquisition changed");
    expect(readFileSync(join(lockDirectory, "owner.json"))).toEqual(replacement);
  });
});
