// ALL UNRUN. Synthetic private files, actual authoritative factory object.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { acquireProfileLock, assertAcquiredProfileLock } from "../src/profile-lock.js";

it.each(["different-token", "same-token-pid", "same-bytes-inode", "owner-ABA", "directory-ABA"])("invalidates real claim on %s and never deletes replacement", mode => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "promi-lock-evidence-"))), path = join(root, "core.lock");
  try {
    const lock = acquireProfileLock(path), owner = join(path, "owner.json"), bytes = fs.readFileSync(owner);
    const data = JSON.parse(bytes.toString());
    if (mode === "different-token" || mode === "same-token-pid") {
      if (mode === "different-token") data.token = "replacement"; else data.pid += 1;
      fs.writeFileSync(owner, JSON.stringify(data));
    } else if (mode === "same-bytes-inode") {
      fs.renameSync(owner, join(root, "old-owner")); fs.writeFileSync(owner, bytes, { mode: 0o600 });
    } else if (mode === "owner-ABA") {
      fs.renameSync(owner, join(root, "old-owner")); fs.writeFileSync(owner, "other", { mode: 0o600 });
      fs.unlinkSync(owner); fs.renameSync(join(root, "old-owner"), owner);
    } else {
      fs.renameSync(path, join(root, "old-lock")); fs.mkdirSync(path, { mode: 0o700 });
      fs.writeFileSync(owner, bytes, { mode: 0o600 });
      fs.renameSync(path, join(root, "replacement-lock")); fs.renameSync(join(root, "old-lock"), path);
    }
    expect(() => assertAcquiredProfileLock(lock)).toThrow();
    const current = fs.readFileSync(owner);
    expect(() => lock.release()).toThrow(); expect(fs.readFileSync(owner)).toEqual(current);
    expect(() => lock.assertCurrent()).toThrow();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it("real release invalidates assertion; failed real rmdir also invalidates", () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "promi-lock-release-")));
  try {
    const first = acquireProfileLock(join(root, "a")); first.release(); first.release();
    expect(() => first.assertCurrent()).toThrow();
    const path = join(root, "b"), second = acquireProfileLock(path);
    // Real filesystem release failure: removal is nonrecursive; unexpected data survives.
    fs.writeFileSync(join(path, "foreign-child"), "never delete", { mode: 0o600 });
    // Directory mutation itself already invalidates the acquired identity.
    expect(() => second.release()).toThrow(); expect(fs.existsSync(join(path, "foreign-child"))).toBe(true);
    expect(() => second.assertCurrent()).toThrow();
  } finally { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); }
});
