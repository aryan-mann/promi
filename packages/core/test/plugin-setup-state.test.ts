import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PluginSetupStateStore, type PluginSetupRecord } from "../src/core/system/plugins/setup-state.js";

const ERROR = "Plugin setup state is unavailable; explicit recovery is required.";
const OPERATION = "11111111-1111-4111-8111-111111111111";
const NEWER = "22222222-2222-4222-8222-222222222222";
const pending: PluginSetupRecord = { operationId: OPERATION, phase: "pending", credentialField: "apiKey" };
const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-plugin-setup-"));
  roots.push(root);
  return { root, path: join(root, "setup.json") };
}

function document(record: object = pending): string {
  return JSON.stringify({ version: 1, entries: { "fixture-plugin": record } });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("PluginSetupStateStore", () => {
  it("does not create a journal or directory on construction and reads", () => {
    const { root, path } = fixture();
    const store = new PluginSetupStateStore(path);
    expect(store.snapshot().size).toBe(0);
    expect(store.get("fixture-plugin")).toBeUndefined();
    store.delete("fixture-plugin", OPERATION);
    expect(readdirSync(root)).toEqual([]);
    const missingParent = join(root, "absent", "setup.json");
    expect(new PluginSetupStateStore(missingParent).snapshot().size).toBe(0);
    expect(existsSync(join(root, "absent"))).toBe(false);
  });

  it("roundtrips all recovery phases without resetting or rewriting on reopen", () => {
    const { path } = fixture();
    const store = new PluginSetupStateStore(path);
    store.set("fixture-plugin", pending);
    store.set("promi:fixture", { operationId: NEWER, phase: "awaiting-reload" });
    store.set("other-fixture", { operationId: OPERATION, phase: "needs-attention" });
    const bytes = readFileSync(path);
    const before = statSync(path);
    const reopened = new PluginSetupStateStore(path);
    expect(reopened.snapshot()).toEqual(store.snapshot());
    expect(reopened.get("fixture-plugin")).toEqual(pending);
    expect(JSON.parse(bytes.toString())).toEqual({ version: 1, entries: Object.fromEntries(store.snapshot()) });
    expect(readFileSync(path)).toEqual(bytes);
    expect(statSync(path).ino).toBe(before.ino);
    expect(statSync(path).mtimeMs).toBe(before.mtimeMs);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("isolates input, get results, snapshot records and the snapshot map", () => {
    const { path } = fixture();
    const store = new PluginSetupStateStore(path);
    const input = { ...pending };
    store.set("fixture-plugin", input);
    input.phase = "needs-attention";
    const result = store.get("fixture-plugin")!;
    result.operationId = NEWER;
    const snapshot = store.snapshot();
    snapshot.get("fixture-plugin")!.phase = "awaiting-reload";
    // Even runtime mutation of the returned map cannot alter the authority.
    if (snapshot instanceof Map) snapshot.clear();
    expect(store.get("fixture-plugin")).toEqual(pending);
    expect(new PluginSetupStateStore(path).get("fixture-plugin")).toEqual(pending);
  });

  it("refuses stale deletion and persists only the matching operation's deletion", () => {
    const { path } = fixture();
    const store = new PluginSetupStateStore(path);
    store.set("fixture-plugin", pending);
    store.set("fixture-plugin", { ...pending, operationId: NEWER });
    const bytes = readFileSync(path);
    const inode = statSync(path).ino;
    store.delete("fixture-plugin", OPERATION);
    expect(store.get("fixture-plugin")?.operationId).toBe(NEWER);
    expect(readFileSync(path)).toEqual(bytes);
    expect(statSync(path).ino).toBe(inode);
    store.delete("fixture-plugin", NEWER);
    expect(store.snapshot().size).toBe(0);
    expect(new PluginSetupStateStore(path).snapshot().size).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, entries: {} });
  });

  it.each([
    { ...pending, operationId: "not-a-uuid" },
    { ...pending, phase: "ready" },
    { ...pending, credentialField: "https://synthetic.invalid" },
    { ...pending, credentialField: "a".repeat(121) },
    ...["value", "password", "endpoint", "keyRef", "reference"].map(field => ({ ...pending, [field]: "synthetic-only" })),
  ])("rejects invalid or extra record metadata on both write and load: %j", record => {
    const { root, path } = fixture();
    const store = new PluginSetupStateStore(path);
    // Exercise the runtime boundary without weakening the public API's type.
    expect(() => store.set("fixture-plugin", record as PluginSetupRecord)).toThrow(ERROR);
    expect(store.snapshot().size).toBe(0);
    expect(readdirSync(root)).toEqual([]);
    const bytes = document(record);
    writeFileSync(path, bytes);
    expect(() => new PluginSetupStateStore(path)).toThrow(ERROR);
    expect(readFileSync(path, "utf8")).toBe(bytes);
  });

  it.each(["", "../fixture", "https://synthetic.invalid", "a".repeat(121)])("rejects unsafe plugin ID %j", id => {
    const { path } = fixture();
    const store = new PluginSetupStateStore(path);
    expect(() => store.set(id, pending)).toThrow(ERROR);
    expect(existsSync(path)).toBe(false);
  });

  it("bounds complete writes to 100 entries without changing the previous authority", () => {
    const { path } = fixture();
    const entries = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`fixture-${i}`, pending]));
    writeFileSync(path, JSON.stringify({ version: 1, entries }));
    const store = new PluginSetupStateStore(path);
    const bytes = readFileSync(path);
    expect(() => store.set("one-too-many", pending)).toThrow(ERROR);
    expect(store.snapshot().size).toBe(100);
    expect(readFileSync(path)).toEqual(bytes);
    expect(new PluginSetupStateStore(path).snapshot().size).toBe(100);
  });

  it.each([
    "{ synthetic parser diagnostic must not escape",
    "x".repeat(64 * 1024 + 1),
    JSON.stringify({ version: 2, entries: {} }),
    JSON.stringify({ version: 1, entries: {}, value: "synthetic-only" }),
    JSON.stringify({ version: 1, entries: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`fixture-${i}`, pending])) }),
  ])("fails closed without rewriting malformed, oversized or unsupported data", bytes => {
    const { root, path } = fixture();
    writeFileSync(path, bytes);
    const before = statSync(path);
    try {
      new PluginSetupStateStore(path);
      expect.fail("journal should be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(ERROR);
    }
    expect(readFileSync(path, "utf8")).toBe(bytes);
    expect(statSync(path).ino).toBe(before.ino);
    expect(statSync(path).mtimeMs).toBe(before.mtimeMs);
    expect(readdirSync(root)).toEqual(["setup.json"]);
  });

  it("rejects symlinks, including dangling ones, and non-regular journals", () => {
    const { root, path } = fixture();
    const target = join(root, "target.json");
    symlinkSync(target, path);
    expect(() => new PluginSetupStateStore(path)).toThrow(ERROR);
    writeFileSync(target, document());
    expect(() => new PluginSetupStateStore(path)).toThrow(ERROR);
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(document());
    rmSync(path);
    mkdirSync(path);
    expect(() => new PluginSetupStateStore(path)).toThrow(ERROR);
  });

  it("refuses a symlink substituted after load without touching its target", () => {
    const { root, path } = fixture();
    const store = new PluginSetupStateStore(path);
    const target = join(root, "target.json");
    writeFileSync(target, "synthetic-only");
    symlinkSync(target, path);
    expect(() => store.set("fixture-plugin", pending)).toThrow(ERROR);
    expect(store.snapshot().size).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("synthetic-only");
  });

  it("keeps memory unchanged after a real pre-rename write failure and fences later writes", () => {
    const { root, path } = fixture();
    const store = new PluginSetupStateStore(path);
    store.set("fixture-plugin", pending);
    const bytes = readFileSync(path);
    // An actual directory obstructs the final rename; no mocked filesystem and no
    // permission assumptions that would stop testing this when run as root.
    rmSync(path);
    mkdirSync(path);
    expect(() => store.set("fixture-plugin", { ...pending, operationId: NEWER })).toThrow(ERROR);
    expect(store.get("fixture-plugin")).toEqual(pending);
    expect(statSync(path).isDirectory()).toBe(true);
    expect(readdirSync(root)).toEqual(["setup.json"]);
    rmSync(path, { recursive: true });
    writeFileSync(path, bytes);
    expect(() => store.delete("fixture-plugin", OPERATION)).toThrow(ERROR);
    expect(store.get("fixture-plugin")).toEqual(pending);
    expect(new PluginSetupStateStore(path).get("fixture-plugin")).toEqual(pending);
  });
});
