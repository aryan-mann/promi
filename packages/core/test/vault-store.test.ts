import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { WorkerVaultCodec, type VaultCodec } from "../src/core/vault/codec.js";
import { CredentialVault, VaultError, type CredentialVaultOptions } from "../src/core/vault/store.js";
import { MAX_VAULT_FILE_BYTES } from "../src/core/vault/private-file.js";
import * as privateFiles from "../src/core/vault/private-file.js";

const PASSWORD = "fixture-only-password-not-a-real-secret";
const NEXT_PASSWORD = "fixture-only-next-password-not-a-real-secret";
const KEY = "fixture_vendor.api_key";
const REF = `{{${KEY}}}`;
const CONSUMER = "fixture-plugin:approved-source:credential-field";
const VALUE = "synthetic-value-canary-ONE-no-account";
const NEXT_VALUE = "synthetic-value-canary-TWO-no-account";
const roots: string[] = [];
const vaults: CredentialVault[] = [];
const codecs: VaultCodec[] = [];

async function scratch(): Promise<{ root: string; path: string }> {
  // macOS's /var and /tmp may be symlinks. Give the production path checker a canonical root.
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-vault-unit-"));
  roots.push(root);
  return { root, path: join(root, "vault.json") };
}
function fixtureCodec(): WorkerVaultCodec {
  const codec = new WorkerVaultCodec(new URL("./fixtures/vault-age-worker.mjs", import.meta.url));
  codecs.push(codec);
  return codec;
}
function owner(path: string, options: Omit<CredentialVaultOptions, "path"> = {}): CredentialVault {
  const vault = new CredentialVault({ path, codec: fixtureCodec(), ...options });
  vaults.push(vault);
  return vault;
}
async function errorCode(promise: Promise<unknown>, code: string): Promise<void> {
  try { await promise; throw new Error("EXPECTED_VAULT_ERROR"); }
  catch (error) {
    expect(error).toBeInstanceOf(VaultError);
    if (!(error instanceof VaultError)) throw new Error("EXPECTED_SAFE_ERROR");
    expect(error.code).toBe(code);
    expect(error.message).toBe(code);
    expect(error.cause).toBeUndefined();
  }
}
const storedSchema = z.object({ version: z.literal(1), vaultId: z.string().uuid(), revision: z.number(), epoch: z.number(),
  keyCapsule: z.string(), dataCapsule: z.string(), hardwareCapsule: z.string().optional() }).strict();
async function stored(path: string) { return storedSchema.parse(JSON.parse(await readFile(path, "utf8"))); }
async function revision(vault: CredentialVault): Promise<number> { return (await vault.status()).revision; }

afterEach(async () => {
  for (const vault of vaults.splice(0)) vault.close();
  for (const codec of codecs.splice(0)) codec.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("CredentialVault with real age worker crypto", () => {
  it("round-trips, reopens, rotates the next use, and never reconnects a deleted UUID by name", async () => {
    const { path, root } = await scratch();
    let vault = owner(path);
    expect(await vault.status()).toMatchObject({ state: "not-configured", revision: 0, hardwareEnrolled: false });
    await vault.setup(PASSWORD);
    const created = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    expect(Object.keys(created).sort()).toEqual(["description", "hints", "hosts", "id", "key", "updatedAt", "usedBy"]);
    expect(created.hosts).toEqual([]);
    await vault.bind(CONSUMER, REF, 1);
    expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(VALUE);
    expect((await vault.list()).entries).toEqual([{ ...created, usedBy: [CONSUMER] }]);
    await errorCode(vault.withBoundValue("unapproved-source", REF, async () => undefined), "UNBOUND");
    const before = await readFile(path, "utf8");
    await errorCode(vault.replace(created.id, { value: NEXT_VALUE, expectedRevision: 1 }), "STALE_REVISION");
    expect(await readFile(path, "utf8")).toBe(before);
    const replacement = await vault.replace(created.id, { value: NEXT_VALUE, expectedRevision: 2 });
    expect(replacement.id).toBe(created.id);
    expect(replacement.key).toBe(KEY);
    expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(NEXT_VALUE);
    const enrollment = await vault.prepareHardwareEnrollment(PASSWORD, (await vault.status()).epoch);
    const disk = await readFile(path, "utf8");
    for (const canary of [PASSWORD, KEY, REF, CONSUMER, VALUE, NEXT_VALUE, enrollment.identity, created.id]) {
      expect(disk).not.toContain(canary);
    }
    expect(Object.keys(await stored(path)).sort()).toEqual(["dataCapsule", "epoch", "keyCapsule", "revision", "vaultId", "version"]);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(root)).toEqual(["vault.json"]);
    const locked = await vault.lock();
    await errorCode(vault.list(), "LOCKED");
    await errorCode(vault.unlockWithPassword(PASSWORD, locked.epoch - 1), "STALE_EPOCH");
    await errorCode(vault.unlockWithPassword("wrong-fixture-password", locked.epoch), "INVALID_PASSWORD");
    expect((await vault.status()).state).toBe("locked");
    vault.close();
    vault = owner(path);
    expect((await vault.status()).state).toBe("locked");
    await vault.unlockWithPassword(PASSWORD, (await vault.status()).epoch);
    expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(NEXT_VALUE);
    await vault.remove(created.id, { expectedRevision: 3 });
    const recreated = await vault.create({ key: KEY, value: VALUE, expectedRevision: 4 });
    expect(recreated.id).not.toBe(created.id);
    expect(recreated.usedBy).toEqual([]);
    await errorCode(vault.withBoundValue(CONSUMER, REF, async (value) => value), "UNBOUND");
    // Only a fresh trusted-host bind can reconnect this consumer to the new UUID.
    await vault.bind(CONSUMER, REF, 5);
    expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(VALUE);
    await errorCode(vault.withBoundValue(CONSUMER, REF, async () => { throw new Error(VALUE); }), "USE_FAILED");
  }, 120_000);

  it("encrypts metadata, defaults old payloads without rewriting, and round-trips private details", async () => {
    const { path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const created = await vault.create({ key: KEY, value: VALUE, description: "synthetic-description-canary", hints: ["synthetic_vendor.compatibility"], expectedRevision: 0 });
    const disk = await readFile(path, "utf8");
    for (const canary of [KEY, VALUE, created.id, created.description, ...created.hints]) expect(disk).not.toContain(canary);
    const locked = await vault.lock();
    await vault.unlockWithPassword(PASSWORD, locked.epoch);
    expect((await vault.list()).entries).toEqual([created]);
    const before = await readFile(path, "utf8");
    await errorCode(vault.updateMetadata(created.id, { description: "changed", hints: [], expectedRevision: 0 }), "STALE_REVISION");
    expect(await readFile(path, "utf8")).toBe(before);
    const updated = await vault.updateMetadata(created.id, { description: "changed", hints: [], expectedRevision: 1 });
    expect(updated).toMatchObject({ id: created.id, key: KEY, description: "changed", hints: [], hosts: [] });
    const hosted = await vault.updateMetadata(created.id, { description: "changed", hints: [], hosts: ["api.example.com", "*.example.org"], expectedRevision: 2 });
    expect(hosted.hosts).toEqual(["api.example.com", "*.example.org"]);
    // Omitting hosts keeps them; bad host names are refused.
    expect((await vault.updateMetadata(created.id, { description: "again", hints: [], expectedRevision: 3 })).hosts).toEqual(["api.example.com", "*.example.org"]);
    await expect(vault.updateMetadata(created.id, { description: "x", hints: [], hosts: ["https://evil.example/"], expectedRevision: 4 })).rejects.toThrow();
    await expect(vault.updateMetadata(created.id, { description: "x", hints: [], hosts: ["*"], expectedRevision: 4 })).rejects.toThrow();
    const prep = await vault.prepareHardwareEnrollment(PASSWORD, (await vault.status()).epoch);
    const file = await stored(path);
    file.dataCapsule = await fixtureCodec().sealWithIdentity(prep.identity, JSON.stringify({
      version: 1, vaultId: file.vaultId, revision: file.revision, epoch: file.epoch,
      entries: [{ id: created.id, key: KEY, value: VALUE, updatedAt: created.updatedAt }], bindings: [],
    }));
    vault.close();
    const legacy = JSON.stringify(file);
    await writeFile(path, legacy, { mode: 0o600 });
    const reopened = owner(path);
    await reopened.unlockWithPassword(PASSWORD, (await reopened.status()).epoch);
    expect((await reopened.list()).entries[0]).toMatchObject({ id: created.id, description: "", hints: [], hosts: [] });
    expect(await readFile(path, "utf8")).toBe(legacy);
  }, 120_000);

  it("serializes same-revision writes without partially publishing the loser", async () => {
    const { root, path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const results = await Promise.allSettled([
      vault.create({ key: "one.key", value: VALUE, expectedRevision: 0 }),
      vault.create({ key: "two.key", value: NEXT_VALUE, expectedRevision: 0 }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const failure = results.find((result) => result.status === "rejected");
    expect(failure?.status === "rejected" && failure.reason instanceof VaultError && failure.reason.code).toBe("STALE_REVISION");
    expect((await vault.list()).entries).toHaveLength(1);
    expect((await stored(path)).revision).toBe(1);
    expect(await readdir(root)).toEqual(["vault.json"]);
  }, 120_000);

  it("rejects unsupported tokens, key segments, and bounded input without a disk change", async () => {
    const { path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const before = await readFile(path, "utf8");
    for (const key of ["a..b", "__proto__.key", "a.constructor", "prototype", ".a", "a.", "a b", "a".repeat(161)]) {
      await errorCode(vault.create({ key, value: VALUE, expectedRevision: 0 }), "INVALID_INPUT");
    }
    await errorCode(vault.create({ key: KEY, value: "x".repeat(32769), expectedRevision: 0 }), "INVALID_INPUT");
    await errorCode(vault.bind(CONSUMER, `prefix ${REF}`, 0), "INVALID_INPUT");
    await errorCode(vault.bind(CONSUMER, "{{a.constructor}}", 0), "INVALID_INPUT");
    expect(await readFile(path, "utf8")).toBe(before);
  }, 120_000);

  it("rotates the password and master identity while preserving approved UUID bindings", async () => {
    const { path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const prep = await vault.prepareHardwareEnrollment(PASSWORD, (await vault.status()).epoch);
    const before = await stored(path);
    const rotated = await vault.changePassword(PASSWORD, NEXT_PASSWORD, 2);
    expect(rotated).toMatchObject({ state: "unlocked", revision: 3, epoch: prep.epoch + 1, hardwareEnrolled: false });
    expect((await stored(path)).keyCapsule).not.toBe(before.keyCapsule);
    await vault.lock();
    const epoch = (await vault.status()).epoch;
    await errorCode(vault.unlockWithPassword(PASSWORD, epoch), "INVALID_PASSWORD");
    await errorCode(vault.unlockWithIdentity(prep.identity, epoch), "INVALID_IDENTITY");
    await vault.unlockWithPassword(NEXT_PASSWORD, epoch);
    expect((await vault.list()).entries[0]?.id).toBe(entry.id);
    expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(VALUE);
    await errorCode(vault.finishHardwareEnrollment({ enrollmentId: prep.enrollmentId, capsule: "not-a-capsule", expectedEpoch: prep.epoch }), "STALE_EPOCH");
  }, 120_000);

  it.each(["vaultId", "revision", "epoch", "ciphertext"] as const)("fails closed on %s tampering with real age ciphertext", async (field) => {
    const { path } = await scratch();
    const original = owner(path);
    await original.setup(PASSWORD);
    await original.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    const prep = await original.prepareHardwareEnrollment(PASSWORD, (await original.status()).epoch);
    const file = await stored(path);
    original.close();
    if (field === "vaultId") file.vaultId = randomUUID();
    if (field === "revision") file.revision += 1;
    if (field === "epoch") file.epoch += 1;
    if (field === "ciphertext") {
      // Change a base64 character while retaining valid canonical armor.
      const index = file.dataCapsule.indexOf("\n") + 25;
      file.dataCapsule = file.dataCapsule.slice(0, index) + (file.dataCapsule[index] === "A" ? "B" : "A") + file.dataCapsule.slice(index + 1);
    }
    await writeFile(path, JSON.stringify(file), { mode: 0o600 });
    const reopened = owner(path);
    const epoch = (await reopened.status()).epoch;
    // Hardware unlock is a real attempt to decrypt the payload, not a flag that marks it unlocked.
    await errorCode(reopened.unlockWithIdentity(prep.identity, epoch), field === "ciphertext" ? "INVALID_IDENTITY" : "CORRUPT");
    expect((await reopened.status()).state).toBe("locked");
  }, 120_000);

  it("rejects malformed files, versions, oversized files, unsafe modes, and symlink leaves/ancestors", async () => {
    const { root, path } = await scratch();
    await writeFile(path, "{broken", { mode: 0o600 });
    await errorCode(owner(path).status(), "CORRUPT");
    await writeFile(path, JSON.stringify({ version: 999 }), { mode: 0o600 });
    await errorCode(owner(path).status(), "UNSUPPORTED_VERSION");
    const file = await open(path, "w", 0o600);
    await file.truncate(MAX_VAULT_FILE_BYTES + 1);
    await file.close();
    await errorCode(owner(path).status(), "LIMIT_EXCEEDED");
    await writeFile(path, "{}", { mode: 0o600 });
    await chmod(path, 0o644);
    await errorCode(owner(path).status(), "UNSAFE_PATH");
    await chmod(path, 0o600);
    const link = join(root, "linked-vault");
    await symlink(path, link);
    await errorCode(owner(link).setup(PASSWORD), "UNSAFE_PATH");
    expect(await readFile(path, "utf8")).toBe("{}");
    const directory = join(root, "private");
    await mkdir(directory, { mode: 0o700 });
    await symlink(directory, join(root, "linked-directory"));
    await errorCode(owner(join(root, "linked-directory", "vault.json")).setup(PASSWORD), "UNSAFE_PATH");
  });

  it("invalidates an open session rather than overwriting externally changed ciphertext", async () => {
    const { path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const file = await stored(path);
    file.revision += 1;
    const external = JSON.stringify(file);
    await writeFile(path, external, { mode: 0o600 });
    await errorCode(vault.create({ key: KEY, value: VALUE, expectedRevision: 0 }), "STALE_REVISION");
    expect((await vault.status()).state).toBe("locked");
    expect(await readFile(path, "utf8")).toBe(external);
  }, 120_000);

  it("requires password reauthentication and rejects plaintext or non-PRF hardware capsules", async () => {
    const { path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const epoch = (await vault.status()).epoch;
    await errorCode(vault.prepareHardwareEnrollment("wrong-password", epoch), "INVALID_PASSWORD");
    const prep = await vault.prepareHardwareEnrollment(PASSWORD, epoch);
    const before = await readFile(path, "utf8");
    await errorCode(vault.finishHardwareEnrollment({ enrollmentId: prep.enrollmentId, capsule: prep.identity, expectedEpoch: epoch }), "INVALID_INPUT");
    await errorCode(vault.finishHardwareEnrollment({ enrollmentId: prep.enrollmentId, capsule: "again", expectedEpoch: epoch }), "ENROLLMENT_EXPIRED");
    const second = await vault.prepareHardwareEnrollment(PASSWORD, epoch);
    const ageButNotPrf = await fixtureCodec().sealWithIdentity(second.identity, "synthetic-hardware-payload");
    await errorCode(vault.finishHardwareEnrollment({ enrollmentId: second.enrollmentId, capsule: ageButNotPrf, expectedEpoch: epoch }), "INVALID_INPUT");
    expect(await readFile(path, "utf8")).toBe(before);
    expect((await vault.status()).hardwareEnrolled).toBe(false);
  }, 120_000);

  it.each(["entries", "bindings"] as const)("rejects encrypted payloads over the %s count limit", async (field) => {
    const { path } = await scratch();
    const vault = owner(path);
    await vault.setup(PASSWORD);
    const prep = await vault.prepareHardwareEnrollment(PASSWORD, (await vault.status()).epoch);
    const file = await stored(path);
    const entries = field === "entries" ? Array.from({ length: 1001 }, (_, index) => ({
      id: randomUUID(), key: `fixture${index}`, value: VALUE, updatedAt: 1,
    })) : [];
    const bindings = field === "bindings" ? Array.from({ length: 1001 }, (_, index) => ({
      consumer: `unit-consumer-${index}`, reference: REF, entryId: randomUUID(),
    })) : [];
    file.dataCapsule = await fixtureCodec().sealWithIdentity(prep.identity, JSON.stringify({
      version: 1, vaultId: file.vaultId, revision: file.revision, epoch: file.epoch, entries, bindings,
    }));
    vault.close();
    await writeFile(path, JSON.stringify(file), { mode: 0o600 });
    const reopened = owner(path);
    await errorCode(reopened.unlockWithPassword(PASSWORD, (await reopened.status()).epoch), "CORRUPT");
    expect((await reopened.status()).state).toBe("locked");
  }, 120_000);

  it("uses the production worker's default age scrypt cost, not the fixture cost", async () => {
    const codec = new WorkerVaultCodec();
    codecs.push(codec);
    const identity = await codec.generateIdentity();
    const capsule = await codec.sealWithPassword(PASSWORD, identity);
    const base64 = capsule.split("\n").slice(1, -2).join("");
    const header = Buffer.from(base64, "base64").toString("utf8");
    expect(header).toMatch(/-> scrypt [A-Za-z0-9+/]+ 18\n/u);
    expect(await codec.openWithPassword(PASSWORD, capsule)).toBe(identity);
  }, 120_000);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
type CodecOperation = "generate" | "sealIdentity" | "openIdentity" | "sealPassword" | "openPassword" | "hardware";

/**
 * Lifecycle unit only: opaque dictionary tokens, NOT encryption and NOT integration evidence.
 * This fake allows exact lock/cancellation scheduling without real crypto timing assumptions.
 */
class LifecycleCodec implements VaultCodec {
  private serial = 0;
  private readonly texts = new Map<string, { kind: string; key: string; text: string }>();
  private gate: { op: CodecOperation; entered: ReturnType<typeof deferred>; wait: ReturnType<typeof deferred> } | undefined;
  failNext: CodecOperation | undefined;
  pause(op: CodecOperation) {
    const entered = deferred(); const wait = deferred();
    this.gate = { op, entered, wait };
    return { started: entered.promise, release: wait.resolve };
  }
  private async step(op: CodecOperation): Promise<void> {
    const gate = this.gate;
    if (gate?.op === op) { this.gate = undefined; gate.entered.resolve(); await gate.wait.promise; }
    if (this.failNext === op) { this.failNext = undefined; throw new Error("synthetic-private-diagnostic"); }
  }
  async generateIdentity(): Promise<string> { await this.step("generate"); return `unit-identity-${++this.serial}`; }
  private async seal(kind: "Identity" | "Password", key: string, text: string): Promise<string> {
    await this.step(kind === "Identity" ? "sealIdentity" : "sealPassword");
    const token = `opaque-unit-token-${++this.serial}`;
    this.texts.set(token, { kind, key, text });
    return token;
  }
  private async unseal(kind: "Identity" | "Password", key: string, token: string): Promise<string> {
    await this.step(kind === "Identity" ? "openIdentity" : "openPassword");
    const value = this.texts.get(token);
    if (!value || value.kind !== kind || value.key !== key) throw new Error("synthetic-private-diagnostic");
    return value.text;
  }
  sealWithIdentity(identity: string, text: string): Promise<string> { return this.seal("Identity", identity, text); }
  openWithIdentity(identity: string, text: string): Promise<string> { return this.unseal("Identity", identity, text); }
  sealWithPassword(password: string, text: string): Promise<string> { return this.seal("Password", password, text); }
  openWithPassword(password: string, text: string): Promise<string> { return this.unseal("Password", password, text); }
  async validateHardwareCapsule(_text: string): Promise<void> { await this.step("hardware"); }
  close(): void { /* This unit fake has no worker or external resources. */ }
}

async function lifecycle(options: Omit<CredentialVaultOptions, "path" | "codec"> = {}) {
  const { root, path } = await scratch();
  const codec = new LifecycleCodec();
  const vault = owner(path, { codec, ...options });
  await vault.setup(PASSWORD);
  return { root, path, codec, vault };
}

describe("Vault auto-lock and scoped service continuity", () => {
  const scope = "1".repeat(64), other = "2".repeat(64);
  it("persists every deadline, rejects stale settings and always locks on restart", async () => {
    let now = 1;
    const { vault, path, codec } = await lifecycle({ now: () => now });
    let status = await vault.status();
    expect(status.autoLock).toBe("5m");
    for (const [choice, minutes] of [["5m", 5], ["30m", 30], ["1h", 60], ["8h", 480]] as const) {
      status = await vault.setAutoLock(choice, status.revision, status.epoch);
      now += minutes * 60_000 - 1;
      expect((await vault.status()).expiresAt).toBe(now + 1);
      now++;
      const expired = await vault.status();
      expect(expired.state).toBe("locked");
      await errorCode(vault.setAutoLock("restart", expired.revision, expired.epoch), "LOCKED");
      status = await vault.unlockWithPassword(PASSWORD, expired.epoch);
      expect(status.autoLock).toBe(choice);
    }
    await errorCode(vault.setAutoLock("restart", status.revision, status.epoch - 1), "STALE_EPOCH");
    await vault.setAutoLock("restart", status.revision, status.epoch);
    now += 86_400_000;
    expect((await vault.status()).expiresAt).toBeUndefined();
    expect((await vault.status()).state).toBe("unlocked");
    vault.close();
    const fresh = owner(path, { codec, now: () => now });
    const locked = await fresh.status();
    expect(locked.state).toBe("locked");
    expect((await fresh.unlockWithPassword(PASSWORD, locked.epoch)).autoLock).toBe("restart");
  });
  it("isolates two rotations, refuses new access while locked and discards a cleared grant", async () => {
    let now = 1;
    const { vault, path } = await lifecycle({ now: () => now, sessionMs: 100 });
    const first = (await vault.openMcpOAuth(scope))!, second = (await vault.openMcpOAuth(other))!;
    const pending = (await vault.openMcpOAuth("3".repeat(64)))!;
    await first.write("first", {}); await second.write("second", {});
    await first.authorize({}); await second.authorize({});
    const before = JSON.parse(await readFile(path, "utf8"));
    now = 101;
    expect(await vault.status()).toMatchObject({ state: "locked", activeServices: 2 });
    expect(pending.signal.aborted).toBe(true);
    expect(await vault.openMcpOAuth("4".repeat(64))).toBeUndefined();
    await errorCode(vault.list(), "LOCKED");
    await Promise.all([first.write("rotated", {}), second.write("different", {}),
      errorCode(first.write("stale", {}), "STALE_REVISION")]);
    expect(JSON.parse(await readFile(path, "utf8")).dataCapsule).toBe(before.dataCapsule);
    await first.write(undefined, {});
    expect(first.signal.aborted).toBe(true);
    await errorCode(first.write("resurrect", {}), "ABORTED");
    expect(second.read()).toBe("different");
    const manual = await vault.lock();
    expect(second.signal.aborted).toBe(true);
    await vault.unlockWithPassword(PASSWORD, manual.epoch);
    expect((await vault.openMcpOAuth(scope))?.read()).toBeUndefined();
    expect((await vault.openMcpOAuth(other))?.read()).toBe("different");
  });
  it.each(["manual", "dispose", "abort", "source", "close"] as const)("%s fences a rotation during encryption", async reason => {
    let now = 1;
    const { vault, path, codec } = await lifecycle({ now: () => now, sessionMs: 100 });
    const grant = (await vault.openMcpOAuth(scope))!;
    await grant.write("initial", {}); await grant.authorize({});
    const before = await readFile(path, "utf8");
    now = 101;
    const controller = new AbortController(), gate = codec.pause("sealIdentity");
    let current = true;
    const stopped = errorCode(grant.write("replacement", { signal: controller.signal,
      assertCurrent() { if (!current) throw new Error("stale"); },
    }), reason === "close" ? "CLOSED" : "ABORTED");
    await gate.started;
    if (reason === "manual") await vault.lock();
    if (reason === "dispose") grant.dispose();
    if (reason === "abort") controller.abort();
    if (reason === "source") current = false;
    if (reason === "close") vault.close();
    gate.release();
    await stopped;
    expect(await readFile(path, "utf8")).toBe(before);
  });
});

describe("CredentialVault atomic multi-destination host approvals", () => {
  const prefix = "unit:provider:";
  const targets = [{ consumer: `${prefix}responses`, label: "Responses" }, { consumer: `${prefix}chat`, label: "Chat" }];
  it("replaces a prefix with all selected destinations in exactly one revision", async () => {
    const { vault } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(`${prefix}old`, REF, 1);
    const use = await vault.acquireBoundUse(`${prefix}old`, REF);
    await vault.bindAll(prefix, targets, REF, 2, { expectedEntryId: entry.id });
    expect(use.signal.aborted).toBe(true);
    expect((await vault.status()).revision).toBe(3);
    expect(await vault.checkBinding(`${prefix}old`, REF)).toBe("approval-required");
    for (const { consumer } of targets) {
      expect(await vault.withBoundValue(consumer, REF, async value => value)).toBe(VALUE);
    }
    expect((await vault.list()).entries[0]?.usedBy).toEqual(["Chat", "Responses"]);
  });
  it.each(["abort", "source"] as const)("publishes no partial grants if %s wins encryption", async reason => {
    const { vault, codec, path } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(`${prefix}old`, REF, 1);
    const before = await readFile(path, "utf8");
    const controller = new AbortController();
    let current = true;
    const gate = codec.pause("sealIdentity");
    const pending = vault.bindAll(prefix, targets, REF, 2, {
      expectedEntryId: entry.id, signal: controller.signal,
      assertCurrent: () => { if (!current) throw new Error("private source diagnostic"); },
    });
    const failed = errorCode(pending, "ABORTED");
    await gate.started;
    if (reason === "abort") controller.abort(); else current = false;
    gate.release();
    await failed;
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await vault.checkBinding(`${prefix}old`, REF)).toBe("ready");
    for (const target of targets) expect(await vault.checkBinding(target.consumer, REF)).toBe("approval-required");
  });
  it("rejects stale UUID and malformed destination sets without replacing old grants", async () => {
    const { vault, path } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(`${prefix}old`, REF, 1);
    const before = await readFile(path, "utf8");
    await errorCode(vault.bindAll(prefix, targets, REF, 2, { expectedEntryId: randomUUID() }), "STALE_REVISION");
    await errorCode(vault.bindAll(prefix, targets, REF, 1, { expectedEntryId: entry.id }), "STALE_REVISION");
    for (const invalid of [[], [targets[0]!, targets[0]!], [{ consumer: "outside-prefix" }], Array.from({ length: 1001 }, (_, n) => ({ consumer: `${prefix}${n}` }))]) {
      await errorCode(vault.bindAll(prefix, invalid, REF, 2, { expectedEntryId: entry.id }), "INVALID_INPUT");
    }
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await vault.checkBinding(`${prefix}old`, REF)).toBe("ready");
  });
});

describe("CredentialVault bound-use capabilities (isolated lifecycle double)", () => {
  it("releases listeners and capacity when cancellation wins construction or final publication", async () => {
    const { vault } = await lifecycle();
    await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    for (const late of [false, true]) {
      const source = new AbortController();
      const original = source.signal.addEventListener.bind(source.signal);
      const remove = vi.spyOn(source.signal, "removeEventListener");
      const add = vi.spyOn(source.signal, "addEventListener").mockImplementationOnce((type, listener, options) => {
        original(type, listener, options);
        if (late) queueMicrotask(() => source.abort()); else source.abort();
      });
      await errorCode(vault.acquireBoundUse(CONSUMER, REF, { signal: source.signal }), "ABORTED");
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      add.mockRestore(); remove.mockRestore();
    }
    // Both failed constructions must leave all 64 slots available.
    const scopes = [];
    try {
      for (let n = 0; n < 64; n++) scopes.push(await vault.acquireBoundUse(CONSUMER, REF));
      expect(scopes.every(scope => !scope.signal.aborted)).toBe(true);
      // Disposal must immediately release capacity, without needing lock or reauthentication.
      scopes[0]!.dispose();
      scopes[0] = await vault.acquireBoundUse(CONSUMER, REF);
      expect(scopes.every(scope => !scope.signal.aborted)).toBe(true);
      await errorCode(vault.acquireBoundUse(CONSUMER, REF), "LIMIT_EXCEEDED");
      // Existing failClosed treats LIMIT_EXCEEDED as fatal: overflow intentionally locks and
      // revokes all 64 scopes. That is not a construction/disposal leak or a renewable scope.
      expect(scopes.every(scope => scope.signal.aborted)).toBe(true);
    } finally { for (const scope of scopes) scope.dispose(); }
    const locked = await vault.status();
    expect(locked.state).toBe("locked");
    await vault.unlockWithPassword(PASSWORD, locked.epoch);
    const next = await vault.acquireBoundUse(CONSUMER, REF);
    expect(await next.withSecret(value => value === VALUE)).toBe(true);
    next.dispose();
  });

  it("retained disposed/locked capabilities cannot invoke a callback with old decrypted data", async () => {
    const { vault } = await lifecycle();
    await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const disposed = await vault.acquireBoundUse(CONSUMER, REF);
    const locked = await vault.acquireBoundUse(CONSUMER, REF);
    const callback = vi.fn((value: string) => value.length);
    expect(await disposed.withSecret(callback)).toBe(VALUE.length);
    disposed.dispose();
    const state = await vault.lock();
    await vault.unlockWithPassword(PASSWORD, state.epoch);
    callback.mockClear();
    await expect(disposed.withSecret(callback)).rejects.toThrow();
    await expect(locked.withSecret(callback)).rejects.toThrow();
    expect(callback).not.toHaveBeenCalled();
  });

  it("has no value property, cancels synchronously, and stays revoked after reapproval", async () => {
    const { vault } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const use = await vault.acquireBoundUse(CONSUMER, REF);
    expect("value" in use).toBe(false);
    expect(await use.withSecret(value => value === VALUE)).toBe(true);
    await vault.revokeUses(entry.id, 2);
    expect(use.signal.aborted).toBe(true);
    await vault.bind(CONSUMER, REF, 3);
    expect(() => use.assertCurrent()).toThrow();
    await expect(use.withSecret(() => "not reached")).rejects.toThrow();
  });
  it("detects external ciphertext replacement on async assertion without renewing", async () => {
    let now = 1000;
    const { vault, path, codec } = await lifecycle({ now: () => now, sessionMs: 1000 });
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const use = await vault.acquireBoundUse(CONSUMER, REF);
    now = 1500;
    use.assertCurrent();
    await use.assertFresh();
    expect((await vault.status()).expiresAt).toBe(2000);
    const other = owner(path, { codec });
    await other.unlockWithPassword(PASSWORD, (await other.status()).epoch);
    await other.replace(entry.id, { value: NEXT_VALUE, expectedRevision: 2 });
    await expect(use.assertFresh()).rejects.toThrow();
    expect(use.signal.aborted).toBe(true);
  });
  it("does not serialize a trusted asynchronous use behind the writer queue", async () => {
    const { vault } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const use = await vault.acquireBoundUse(CONSUMER, REF);
    const started = deferred();
    const hold = deferred();
    const pending = use.withSecret(async () => { started.resolve(); await hold.promise; return "late"; });
    const failed = expect(pending).rejects.toThrow();
    await started.promise;
    await vault.replace(entry.id, { value: NEXT_VALUE, expectedRevision: 2 });
    expect(use.signal.aborted).toBe(true);
    hold.resolve();
    await failed;
  });
  it("disposes and cancels from the host source without reviving the scope", async () => {
    const { vault } = await lifecycle();
    await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const source = new AbortController();
    const use = await vault.acquireBoundUse(CONSUMER, REF, { signal: source.signal });
    source.abort();
    expect(use.signal.aborted).toBe(true);
    use.dispose(); use.dispose();
    await expect(use.assertFresh()).rejects.toThrow();
  });
});

describe("CredentialVault isolated lifecycle races (not crypto integration)", () => {
  it("checks binding passively and expires without renewing the lease", async () => {
    let now = 1000;
    const { path } = await scratch();
    const vault = owner(path, { codec: new LifecycleCodec(), now: () => now, sessionMs: 100_000 });
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("not-configured");
    await vault.setup(PASSWORD);
    const entry = await vault.create({ key: KEY, value: VALUE, hints: ["other.key"], expectedRevision: 0 });
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("approval-required");
    await vault.bind(CONSUMER, REF, 1, { expectedEntryId: entry.id, label: "Caption service" });
    await vault.bind(`${CONSUMER}:second`, REF, 2, { expectedEntryId: entry.id, label: "Second service" });
    expect((await vault.list()).entries[0]?.usedBy).toEqual(["Caption service", "Second service"]);
    const deadline = (await vault.status()).expiresAt;
    const disk = await readFile(path, "utf8");
    now += 90_000;
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("ready");
    expect((await vault.status()).expiresAt).toBe(deadline);
    expect(await readFile(path, "utf8")).toBe(disk);
    now += 10_001;
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("locked");
    await vault.unlockWithPassword(PASSWORD, (await vault.status()).epoch);
    await errorCode(vault.revokeUses(entry.id, 1), "STALE_REVISION");
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("ready");
    await vault.revokeUses(entry.id, 3);
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("approval-required");
    expect(await vault.checkBinding(`${CONSUMER}:second`, REF)).toBe("approval-required");
    expect((await vault.list()).entries[0]).toMatchObject({ hints: ["other.key"], usedBy: [] });
  });

  it("rejects old entry identity even with a fresh revision after name recreation", async () => {
    const { vault, path } = await lifecycle();
    const selected = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1, { expectedEntryId: selected.id });
    await vault.remove(selected.id, { expectedRevision: 2 });
    const recreated = await vault.create({ key: KEY, value: NEXT_VALUE, expectedRevision: 3 });
    const before = await readFile(path, "utf8");
    await errorCode(vault.bind(CONSUMER, REF, 1, { expectedEntryId: recreated.id }), "STALE_REVISION");
    await errorCode(vault.bind(CONSUMER, REF, 4, { expectedEntryId: selected.id }), "STALE_REVISION");
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("approval-required");
    await vault.bind(CONSUMER, REF, 4, { expectedEntryId: recreated.id });
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("ready");
    expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(NEXT_VALUE);
  });

  it("serializes metadata and revocation commits with revision fencing", async () => {
    const { vault } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1, { expectedEntryId: entry.id });
    const results = await Promise.allSettled([
      vault.updateMetadata(entry.id, { description: "updated", hints: ["other.key"], expectedRevision: 2 }),
      vault.revokeUses(entry.id, 2),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((result) => result.status === "rejected");
    expect(loser?.status === "rejected" && loser.reason instanceof VaultError && loser.reason.code).toBe("STALE_REVISION");
  });
  it.each(["metadata", "revoke"] as const)("invalidates an in-flight %s change when locked", async (operation) => {
    const { vault, codec, path } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1, { expectedEntryId: entry.id });
    const before = await readFile(path, "utf8");
    const gate = codec.pause("sealIdentity");
    const pending = operation === "metadata"
      ? vault.updateMetadata(entry.id, { description: "new detail", hints: [], expectedRevision: 2 })
      : vault.revokeUses(entry.id, 2);
    await gate.started;
    await vault.lock();
    gate.release();
    await errorCode(pending, "STALE_EPOCH");
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("locks synchronously before an in-flight unlock can complete", async () => {
    const { vault, codec } = await lifecycle();
    await vault.lock();
    const epoch = (await vault.status()).epoch;
    const gate = codec.pause("openPassword");
    const pending = vault.unlockWithPassword(PASSWORD, epoch);
    await gate.started;
    const locking = vault.lock();
    // lock() does not await the serialized crypto work.
    expect((await locking).epoch).toBe(epoch + 1);
    gate.release();
    await errorCode(pending, "STALE_EPOCH");
    expect((await vault.status()).state).toBe("locked");
  });

  it("does not commit a pending write or release a queued bound value after lock", async () => {
    const { vault, codec, path, root } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const before = await readFile(path, "utf8");
    const gate = codec.pause("sealIdentity");
    const pending = vault.replace(entry.id, { value: NEXT_VALUE, expectedRevision: 2 });
    await gate.started;
    const use = vi.fn(async () => "not-called");
    const resolution = vault.withBoundValue(CONSUMER, REF, use);
    const resolutionCheck = errorCode(resolution, "STALE_EPOCH");
    await vault.lock();
    gate.release();
    await errorCode(pending, "STALE_EPOCH");
    await resolutionCheck;
    expect(use).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await readdir(root)).toEqual(["vault.json"]);
  });

  it.each(["abort", "invocation", "destination"] as const)("fences a pending approval when its %s scope closes", async reason => {
    const { vault, codec, path } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    const before = await readFile(path, "utf8");
    const controller = new AbortController();
    let active = true;
    let destination = "https://original.example/api";
    const gate = codec.pause("sealIdentity");
    const pending = vault.bind(CONSUMER, REF, 1, { expectedEntryId: entry.id, signal: controller.signal,
      assertCurrent: () => { if (!active || destination !== "https://original.example/api") throw new Error("Scope no longer current"); } });
    const checked = errorCode(pending, "ABORTED");
    await gate.started;
    if (reason === "abort") controller.abort(new Error(VALUE));
    else if (reason === "invocation") active = false;
    else destination = "https://changed.example/api";
    gate.release();
    await checked;
    expect(await readFile(path, "utf8")).toBe(before);
    expect((await vault.list()).entries[0]?.usedBy).toEqual([]);
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("approval-required");
    expect((await vault.status()).state).toBe("unlocked");
  });

  it.each(["reapprove", "recreate"] as const)("never reconnects an old use after %s authorization ABA", async operation => {
    const { vault } = await lifecycle();
    let entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1, { expectedEntryId: entry.id });
    const started = deferred(); const finish = deferred();
    const pending = vault.withBoundValue(CONSUMER, REF, async () => { started.resolve(); await finish.promise; return "old-account-result"; });
    const checked = errorCode(pending, "STALE_REVISION");
    await started.promise;
    if (operation === "recreate") {
      await vault.remove(entry.id, { expectedRevision: await revision(vault) });
      entry = await vault.create({ key: KEY, value: NEXT_VALUE, expectedRevision: await revision(vault) });
    } else await vault.revokeUses(entry.id, await revision(vault));
    await vault.bind(CONSUMER, REF, await revision(vault), { expectedEntryId: entry.id });
    expect(await vault.checkBinding(CONSUMER, REF)).toBe("ready");
    finish.resolve();
    await checked;
    expect(await vault.withBoundValue(CONSUMER, REF, async value => value)).toBe(operation === "recreate" ? NEXT_VALUE : VALUE);
  });

  it("checks host-only AbortSignal before work and again after worker crypto", async () => {
    const { vault, codec, path } = await lifecycle();
    const before = await readFile(path, "utf8");
    const early = new AbortController();
    early.abort(new Error(VALUE));
    await errorCode(vault.create({ key: KEY, value: VALUE, expectedRevision: 0 }, { signal: early.signal }), "ABORTED");
    const controller = new AbortController();
    const gate = codec.pause("sealIdentity");
    const pending = vault.create({ key: KEY, value: VALUE, expectedRevision: 0 }, { signal: controller.signal });
    await gate.started;
    controller.abort(new Error(VALUE));
    gate.release();
    await errorCode(pending, "ABORTED");
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await vault.list()).toEqual({ revision: 0, entries: [] });
  });

  it("fails closed without altering the committed file after a crypto error", async () => {
    const { vault, codec, path, root } = await lifecycle();
    const before = await readFile(path, "utf8");
    codec.failNext = "sealIdentity";
    await errorCode(vault.create({ key: KEY, value: VALUE, expectedRevision: 0 }), "CRYPTO");
    expect((await vault.status()).state).toBe("locked");
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await readdir(root)).toEqual(["vault.json"]);
  });

  it("metadata reads cannot renew the original idle deadline", async () => {
    let now = 1000;
    const { vault } = await lifecycle({ now: () => now, sessionMs: 100_000 });
    const deadline = (await vault.status()).expiresAt;
    for (let step = 1; step <= 9; step++) {
      now = 1000 + step * 10_000;
      await vault.list();
      expect((await vault.status()).expiresAt).toBe(deadline);
    }
    now = 101_001;
    expect((await vault.status()).state).toBe("locked");
    await errorCode(vault.list(), "LOCKED");
  });

  it("queues status behind a pending commit instead of reading an older inode", async () => {
    const { vault, codec } = await lifecycle();
    const entry = await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    await vault.bind(CONSUMER, REF, 1);
    const gate = codec.pause("sealIdentity");
    const write = vault.replace(entry.id, { value: NEXT_VALUE, expectedRevision: 2 });
    await gate.started;
    const reads = vi.spyOn(privateFiles, "readPrivateFile");
    const status = vault.status();
    try {
      await new Promise<void>((done) => setImmediate(done));
      expect(reads).not.toHaveBeenCalled();
      gate.release();
      const [, observed] = await Promise.all([write, status]);
      expect(reads).toHaveBeenCalled();
      expect(observed).toMatchObject({ state: "unlocked", revision: 3 });
      expect(await vault.withBoundValue(CONSUMER, REF, async (value) => value)).toBe(NEXT_VALUE);
    } finally { gate.release(); reads.mockRestore(); await Promise.allSettled([write, status]); }
  });

  it("expires idle sessions and emits no-argument invalidations, including across lock and writes", async () => {
    let now = 1000;
    const onChange = vi.fn<() => void>();
    const { vault } = await lifecycle({ now: () => now, sessionMs: 10, onChange });
    const setupEvents = onChange.mock.calls.length;
    await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    expect(onChange.mock.calls.length).toBeGreaterThan(setupEvents);
    const epoch = (await vault.status()).epoch;
    const beforeExpiry = onChange.mock.calls.length;
    now += 11;
    expect(await vault.status()).toMatchObject({ state: "locked", epoch: epoch + 1 });
    expect(onChange.mock.calls.length).toBeGreaterThan(beforeExpiry);
    await errorCode(vault.unlockWithPassword(PASSWORD, epoch), "STALE_EPOCH");
    await vault.unlockWithPassword(PASSWORD, epoch + 1);
    await vault.lock();
    expect(onChange.mock.calls.every((args) => args.length === 0)).toBe(true);
  });

  it("does not let invalidation listener failures leak diagnostics or abort persistence", async () => {
    const { vault } = await lifecycle({ onChange: () => { throw new Error(VALUE); } });
    expect((await vault.status()).state).toBe("unlocked");
    await vault.create({ key: KEY, value: VALUE, expectedRevision: 0 });
    expect(await revision(vault)).toBe(1);
    await vault.lock();
    expect((await vault.status()).state).toBe("locked");
  });

  it("does not release enrollment material if lock wins password reauthentication", async () => {
    const { vault, codec } = await lifecycle();
    const epoch = (await vault.status()).epoch;
    const gate = codec.pause("openPassword");
    const pending = vault.prepareHardwareEnrollment(PASSWORD, epoch);
    await gate.started;
    await vault.lock();
    gate.release();
    await errorCode(pending, "STALE_EPOCH");
    expect((await vault.status()).hardwareEnrolled).toBe(false);
  });

  it("consumes one-use hardware enrollment leases and returns ciphertext only", async () => {
    const { vault, path } = await lifecycle();
    const epoch = (await vault.status()).epoch;
    const prep = await vault.prepareHardwareEnrollment(PASSWORD, epoch);
    const request = { enrollmentId: prep.enrollmentId, expectedEpoch: epoch,
      capsule: "opaque-unit-browser-ciphertext", credentialId: "unit-private-credential-hint" };
    await vault.finishHardwareEnrollment(request);
    expect((await vault.status()).hardwareEnrolled).toBe(true);
    await errorCode(vault.finishHardwareEnrollment(request), "ENROLLMENT_EXPIRED");
    const file = await stored(path);
    expect(file.hardwareCapsule).toBe(request.capsule);
    expect(await readFile(path, "utf8")).not.toContain(request.credentialId);
    const locked = await vault.lock();
    expect(await vault.hardwareCapsule()).toEqual({ capsule: request.capsule, vaultId: prep.vaultId, epoch: locked.epoch });
    await vault.unlockWithIdentity(prep.identity, locked.epoch);
    await vault.changePassword(PASSWORD, NEXT_PASSWORD, 1);
    expect((await vault.status()).hardwareEnrolled).toBe(false);
    await errorCode(vault.hardwareCapsule(), "NOT_FOUND");
    expect((await stored(path)).hardwareCapsule).toBeUndefined();
  });

  it.each(["lock", "abort", "expiry"] as const)("does not commit enrollment if %s wins late crypto", async (winner) => {
    let now = 1000;
    const { vault, codec, path } = await lifecycle({ now: () => now, sessionMs: 180_000 });
    const epoch = (await vault.status()).epoch;
    const prep = await vault.prepareHardwareEnrollment(PASSWORD, epoch);
    const before = await readFile(path, "utf8");
    const gate = codec.pause("sealIdentity");
    const controller = new AbortController();
    const request = { enrollmentId: prep.enrollmentId, capsule: "opaque-unit-browser-ciphertext", expectedEpoch: epoch };
    const pending = vault.finishHardwareEnrollment(request, { signal: controller.signal });
    await gate.started;
    if (winner === "lock") await vault.lock();
    if (winner === "abort") controller.abort();
    if (winner === "expiry") now += 60_001;
    gate.release();
    await errorCode(pending, winner === "lock" ? "STALE_EPOCH" : winner === "abort" ? "ABORTED" : "ENROLLMENT_EXPIRED");
    expect(await readFile(path, "utf8")).toBe(before);
    expect((await vault.status()).hardwareEnrolled).toBe(false);
  });

  it("does not install an unlocked session after close during crypto", async () => {
    const { vault, codec } = await lifecycle();
    const locked = await vault.lock();
    const gate = codec.pause("openPassword");
    const pending = vault.unlockWithPassword(PASSWORD, locked.epoch);
    await gate.started;
    vault.close();
    gate.release();
    await errorCode(pending, "CLOSED");
    await errorCode(vault.status(), "CLOSED");
  });
});
