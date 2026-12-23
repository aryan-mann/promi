import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentSourceInventory, sourceInventory } from "../src/core/system/plugins/source.js";

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function source() {
  const root = mkdtempSync(join(fs.realpathSync(tmpdir()), "promi-source-cache-")); roots.push(root);
  mkdirSync(join(root, "com.promi"));
  writeFileSync(join(root, "plugin.json"), "{}");
  writeFileSync(join(root, "com.promi/main.mjs"), "export default 'AAAA';");
  return root;
}
const reads = (root: string) => vi.mocked(fs.readFileSync).mock.calls.filter(([path]) => String(path).startsWith(root)).length;
/** A verification clock far enough ahead that every stamp written by this test is settled. */
const settled = () => (BigInt(Date.now()) + 60_000n) * 1_000_000n;

describe("cached native source inventory", () => {
  it("returns exactly the full inventory", () => {
    const root = source();
    expect(currentSourceInventory(root)).toEqual(sourceInventory(root));
    expect(currentSourceInventory(root, {}, settled)).toEqual(sourceInventory(root));
  });

  it("skips reading contents only once the verified stamps are settled", () => {
    const root = source();
    currentSourceInventory(root, {}, settled);
    const before = reads(root);
    expect(currentSourceInventory(root, {}, settled)).toEqual(sourceInventory(root));
    expect(reads(root) - before).toBe(2); // Only the explicit full inventory read files.
  });

  it("keeps hashing a source whose stamps are as recent as its verification", () => {
    // A rewrite in the same timestamp tick can leave an identical stamp, so a recent one is never trusted.
    const root = source();
    currentSourceInventory(root);
    const before = reads(root);
    currentSourceInventory(root); currentSourceInventory(root);
    expect(reads(root) - before).toBe(4);
  });

  it("detects a same-size rewrite with its modification time restored after a settled verification", async () => {
    const root = source(), entry = join(root, "com.promi/main.mjs"), original = statSync(entry);
    const verified = currentSourceInventory(root, {}, settled);
    await sleep(50); // Leave the original timestamp tick so only the change time can reveal the rewrite.
    writeFileSync(entry, "export default 'BBBB';");
    utimesSync(entry, original.atime, original.mtime);
    const current = currentSourceInventory(root, {}, settled);
    expect(current.digest).not.toBe(verified.digest);
    expect(current).toEqual(sourceInventory(root));
  });

  it("detects an identical-bytes replacement through its new file identity", async () => {
    const root = source(), entry = join(root, "com.promi/main.mjs");
    const verified = currentSourceInventory(root, {}, settled);
    await sleep(50);
    writeFileSync(join(root, "replacement"), "export default 'AAAA';");
    renameSync(join(root, "replacement"), entry);
    const current = currentSourceInventory(root, {}, settled);
    expect(current.digest).toBe(verified.digest);
    expect(current.incarnation).not.toBe(verified.incarnation);
  });
});
