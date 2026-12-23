// UNRUN. Real temporary filesystem and actual profile ownership; no mock owners/readers.
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { acquireProfileLock } from "../src/core/lifecycle/profile-lock.js";
import { claimNativeProfile, createNativeProfileDirectories } from "../src/core/prompts/profile.js";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-preflight-")));
  const paths = createAppPaths({ env: {
    PROMI_PROFILE_HOME: join(root, "profile"),
    PROMI_SHARED_AGENTS_DIR: join(root, "shared"),
    PROMI_RUNTIME_REGISTRY_DIR: join(root, "registry", "instances"),
  } });
  return { root, paths, close() { rmSync(root, { recursive: true, force: true }); } };
}
const legacy = [
  "config.json", "agent/auth.json", "agent/models.json", "agent/settings.json",
  "agent/model-catalogue.v1.json", "cache/providers/catalogue.json", "trusted-directories.json",
  "credentials.age.json", "plugins/active/example/plugin.json", "plugin-config.d/example.json",
  "plugin-page-approvals.json", "composer-send-approvals.json", "user-info.md", "chats.json",
  "agent/sessions/legacy.jsonl", "unknown-private-state", "password-verifier.json",
  "runtime/instances/fixture.json", "lifecycle/status.json", "pwa-identities/fixture.json",
];
it.each(legacy)("refuses SQL-less unmarked %s without changing bytes, modes, or shared paths", relative => {
  const f = fixture();
  try {
    const file = join(f.paths.root, relative);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    chmodSync(f.paths.root, 0o750); // Must not chmod even a safe, owner-controlled legacy root.
    const bytes = Buffer.from("SYNTHETIC_UNCONSUMED_LEGACY_DATA\n");
    writeFileSync(file, bytes, { mode: 0o600 });
    const mode = lstatSync(f.paths.root).mode;
    expect(() => claimNativeProfile(f.paths)).toThrow("requires explicit migration");
    expect(readFileSync(file)).toEqual(bytes);
    expect(lstatSync(f.paths.root).mode).toBe(mode);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    for (const untouched of [f.paths.sharedAgentsDir, f.paths.runtimeInstancesDir, join(f.paths.root, "native-profile.v1.json"), f.paths.databaseFile, f.paths.nativeConversationsFile, f.paths.coreLockDir]) {
      expect(existsSync(untouched)).toBe(false);
    }
  } finally { f.close(); }
});
it.each(["root", "parent"])("refuses a %s symlink before any mkdir, chmod or shared path mutation", kind => {
  const f = fixture();
  try {
    const target = join(f.root, "target"); mkdirSync(target, { mode: 0o755 }); chmodSync(target, 0o755);
    const sentinel = join(target, "sentinel"); writeFileSync(sentinel, "UNCHANGED_TARGET");
    const mode = lstatSync(target).mode;
    const link = kind === "root" ? f.paths.root : join(f.root, "linked-parent");
    symlinkSync(target, link);
    const paths = kind === "root" ? f.paths : createAppPaths({ env: {
      PROMI_PROFILE_HOME: join(link, "new-profile"),
      PROMI_SHARED_AGENTS_DIR: f.paths.sharedAgentsDir,
      PROMI_RUNTIME_REGISTRY_DIR: f.paths.runtimeInstancesDir,
    } });
    expect(() => claimNativeProfile(paths)).toThrow("Unsafe native profile path");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(lstatSync(target).mode).toBe(mode);
    expect(readFileSync(sentinel, "utf8")).toBe("UNCHANGED_TARGET");
    expect(readdirSync(target)).toEqual(["sentinel"]);
    expect(existsSync(f.paths.sharedAgentsDir)).toBe(false);
    expect(existsSync(f.paths.runtimeInstancesDir)).toBe(false);
  } finally { f.close(); }
});
it("uses the actual lock and leaves a live owner and its bytes alone", () => {
  const f = fixture();
  mkdirSync(f.paths.root, { mode: 0o700 });
  const owner = acquireProfileLock(f.paths.coreLockDir);
  try {
    const file = join(f.paths.coreLockDir, "owner.json"), before = readFileSync(file);
    expect(() => claimNativeProfile(f.paths)).toThrow("already open");
    expect(readFileSync(file)).toEqual(before);
    expect(existsSync(join(f.paths.root, "native-profile.v1.json"))).toBe(false);
  } finally { owner.release(); f.close(); }
});
it("claims a fresh profile before required/shared creation and allows a marked restart", () => {
  const f = fixture();
  try {
    let lock = claimNativeProfile(f.paths);
    try {
      expect(readdirSync(f.paths.root).sort()).toEqual(["core.lock", "native-profile.v1.json"]);
      expect(existsSync(f.paths.sharedAgentsDir)).toBe(false);
      createNativeProfileDirectories(f.paths, requiredDirectories(f.paths));
    } finally { lock.release(); }
    const marker = join(f.paths.root, "native-profile.v1.json"), before = readFileSync(marker);
    expect(lstatSync(marker).mode & 0o777).toBe(0o600);
    writeFileSync(f.paths.configFile, "NATIVE_MARKED_TEST_DATA", { mode: 0o600 });
    lock = claimNativeProfile(f.paths);
    try {
      expect(readFileSync(marker)).toEqual(before);
      expect(readFileSync(f.paths.configFile, "utf8")).toBe("NATIVE_MARKED_TEST_DATA");
    } finally { lock.release(); }
  } finally { f.close(); }
});
it.each(["malformed", "readable", "symlink", "hardlink"])("does not repair an existing %s identity", kind => {
  const f = fixture();
  try {
    const lock = claimNativeProfile(f.paths); lock.release();
    const marker = join(f.paths.root, "native-profile.v1.json"), other = join(f.root, "identity-target");
    if (kind === "malformed") writeFileSync(marker, "INVALID_IDENTITY");
    if (kind === "readable") chmodSync(marker, 0o644);
    if (kind === "hardlink") linkSync(marker, other);
    if (kind === "symlink") { writeFileSync(other, readFileSync(marker), { mode: 0o600 }); rmSync(marker); symlinkSync(other, marker); }
    const before = readFileSync(marker), stat = lstatSync(marker);
    expect(() => claimNativeProfile(f.paths)).toThrow(/identity is (invalid|unreadable)/);
    expect(readFileSync(marker)).toEqual(before);
    expect(lstatSync(marker).ino).toBe(stat.ino);
    expect(lstatSync(marker).mode).toBe(stat.mode);
    expect(existsSync(f.paths.sharedAgentsDir)).toBe(false);
  } finally { f.close(); }
});
it("refuses even an empty old directory or a dangling private symlink rather than adopting it", () => {
  for (const kind of ["empty", "dangling"]) {
    const f = fixture();
    try {
      mkdirSync(f.paths.root, { mode: 0o700 });
      const path = join(f.paths.root, "agent");
      if (kind === "empty") mkdirSync(path); else symlinkSync(join(f.root, "absent"), path);
      expect(() => claimNativeProfile(f.paths)).toThrow("requires explicit migration");
      expect(lstatSync(path).isSymbolicLink()).toBe(kind === "dangling");
    } finally { f.close(); }
  }
});

it.each(["lock-directory-link", "owner-link", "owner-hardlink"])("refuses %s before the actual lock can read or retire a foreign owner", kind => {
  const f = fixture();
  try {
    const initial = claimNativeProfile(f.paths); initial.release();
    const foreign = join(f.root, "foreign-lock"); mkdirSync(foreign, { mode: 0o700 });
    const owner = join(foreign, "owner.json"); writeFileSync(owner, '{"pid":1,"fixture":"UNCHANGED_FOREIGN_OWNER"}', { mode: 0o600 });
    if (kind === "lock-directory-link") symlinkSync(foreign, f.paths.coreLockDir);
    else {
      mkdirSync(f.paths.coreLockDir, { mode: 0o700 });
      if (kind === "owner-link") symlinkSync(owner, join(f.paths.coreLockDir, "owner.json"));
      else linkSync(owner, join(f.paths.coreLockDir, "owner.json"));
    }
    const before = readFileSync(owner), stat = lstatSync(owner);
    expect(() => claimNativeProfile(f.paths)).toThrow("Unsafe native profile path");
    expect(readFileSync(owner)).toEqual(before);
    expect(lstatSync(owner).mode).toBe(stat.mode);
    expect(lstatSync(f.paths.coreLockDir).isSymbolicLink()).toBe(kind === "lock-directory-link");
  } finally { f.close(); }
});

it("validates every shared chain before creating any required directory", () => {
  const f = fixture();
  try {
    const lock = claimNativeProfile(f.paths);
    try {
      const target = join(f.root, "external-shared"); mkdirSync(target, { mode: 0o750 });
      writeFileSync(join(target, "sentinel"), "UNCHANGED", { mode: 0o600 });
      symlinkSync(target, f.paths.sharedAgentsDir);
      const before = readdirSync(f.paths.root).sort(), mode = lstatSync(target).mode;
      expect(() => createNativeProfileDirectories(f.paths, requiredDirectories(f.paths))).toThrow("Unsafe native profile path");
      expect(readdirSync(f.paths.root).sort()).toEqual(before);
      expect(lstatSync(target).mode).toBe(mode);
      expect(readdirSync(target)).toEqual(["sentinel"]);
      expect(readFileSync(join(target, "sentinel"), "utf8")).toBe("UNCHANGED");
    } finally { lock.release(); }
  } finally { f.close(); }
});
