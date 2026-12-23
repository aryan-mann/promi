/** SOURCE ONLY / ALL UNRUN. Real age worker, actual Owner/ProfileLock and synthetic scratch DATA.
 * No app, model provider, network, account, device or host password UI is involved. */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAppPaths } from "@promi/config";
import { claimNativeProfile, assertNativeProfile, acquireNativeLauncherProfile } from "../src/core/prompts/profile.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { openNativeModelStorage, openNativeVaultConversion } from "../src/core/models/storage.js";
import { readNativeAdmission, VAULT_CONVERSION_FENCE, nativeV2Identity } from "../src/core/chats/admission.js";
import { CredentialVault, parseVaultEnvelope } from "../src/core/vault/store.js";
import { NativeVault } from "../src/core/vault/vault.js";
import { WorkerVaultCodec } from "../src/core/vault/codec.js";
const A = "synthetic-source-password-A";
const B = "synthetic-source-password-B";
const N = "synthetic-destination-password";
const N2 = "synthetic-new-destination-password";
const REF = "{{fixture.api_key}}", OLD = "synthetic-old-consumer", NEW = "synthetic-new-consumer";
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); for (const close of cleanups.splice(0).reverse()) close(); });
function track<T extends { close(): void }>(owner: T): T { cleanups.push(() => owner.close()); return owner; }
async function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "promi-conversion-")));
  cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
  const paths = createAppPaths({ home: join(base, "home"), env: { PROMI_PROFILE_HOME: join(base, "profile") } });
  const lock = claimNativeProfile(paths); let expectedClaimLoss = false;
  cleanups.push(() => { if (expectedClaimLoss) expect(() => lock.release()).toThrow(); else lock.release(); });
  fs.mkdirSync(paths.agentDir, { recursive: true, mode: 0o700 });
  const archive = join(paths.root, "private-legacy-archive", "profile");
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const source = join(archive, "credentials.age.json");
  const codec = new WorkerVaultCodec(new URL("./fixtures/vault-age-worker.mjs", import.meta.url));
  const old = track(new CredentialVault({ path: source, codec }));
  await old.setup(A);
  const entry = await old.create({ key: "fixture.api_key", value: "SYNTHETIC-ENTRY-NO-ACCOUNT", description: "synthetic metadata", hints: ["fixture"], expectedRevision: 0 });
  await old.bind(OLD, REF, 1);
  const prepared = await old.prepareHardwareEnrollment(A, (await old.status()).epoch);
  // Genuine authenticated old payload carrying synthetic opaque hardware DATA. No assertion
  // that this fixture is an enrollable PRF carrier or that a physical device was exercised.
  const env = parseVaultEnvelope(fs.readFileSync(source, "utf8"));
  const payload = JSON.parse(await codec.openWithIdentity(prepared.identity, env.dataCapsule));
  payload.hardware = { capsule: "synthetic-archived-opaque-hardware", credentialId: "synthetic-old-device" };
  env.hardwareCapsule = payload.hardware.capsule;
  env.dataCapsule = await codec.sealWithIdentity(prepared.identity, JSON.stringify(payload));
  fs.writeFileSync(source, JSON.stringify(env), { mode: 0o600 });
  const authenticA = fs.readFileSync(source);
  old.close();
  const changing = track(new CredentialVault({ path: source, codec: new WorkerVaultCodec(new URL("./fixtures/vault-age-worker.mjs", import.meta.url)) }));
  await changing.unlockWithPassword(A, (await changing.status()).epoch);
  await changing.changePassword(A, B, (await changing.status()).revision);
  const authenticB = fs.readFileSync(source);
  changing.close();
  expect(parseVaultEnvelope(authenticA.toString()).vaultId).toBe(parseVaultEnvelope(authenticB.toString()).vaultId);
  // Original references stay DATA byte-for-byte. No consumer/source digest translation here.
  const config = JSON.stringify({ version: 4, configs: { "core.private_credentials": {
    schemaVersion: 1, revision: 37, value: { references: { "model:openai": REF } },
  } } }) + "\n";
  fs.writeFileSync(paths.configFile, config, { mode: 0o600 });
  fs.writeFileSync(join(archive, "config.json"), config, { mode: 0o600 });
  const marker = join(paths.root, "native-profile.v1.json");
  const pending = join(paths.root, VAULT_CONVERSION_FENCE);
  return { paths, lock, source, entry, authenticA, authenticB, oldIdentity: prepared.identity, config, marker, pending,
    expectClaimLoss() { expectedClaimLoss = true; } }; 
}
function active(f: Awaited<ReturnType<typeof fixture>>) { return track(new NativeVault({ path: f.paths.vaultFile })); }
function converter(f: Awaited<ReturnType<typeof fixture>>, recover = false) {
  return track(openNativeVaultConversion({ paths: f.paths, lock: f.lock, recover }));
}

it("authenticates B, strips all old authority, changes ID/identity, preserves entries; new grants/password/restart survive and A/B rollback deny", async () => {
  const f = await fixture();
  const result = await converter(f).convert(B, N);
  expect(result.state).toBe("locked");
  const sanitized = fs.readFileSync(f.paths.vaultFile);
  expect(result.vaultId).not.toBe(parseVaultEnvelope(f.authenticA.toString()).vaultId);
  expect(fs.readFileSync(f.source)).toEqual(f.authenticB);
  expect(fs.readFileSync(f.paths.configFile, "utf8")).toBe(f.config);
  expect(fs.existsSync(f.pending)).toBe(false);
  expect(readNativeAdmission(f.paths.root)).toMatchObject({ version: 2, vaultId: result.vaultId });
  let v = active(f);
  expect((await v.status()).state).toBe("locked");
  await expect(v.unlockWithIdentity(f.oldIdentity, (await v.status()).epoch)).rejects.toMatchObject({ code: "INVALID_IDENTITY" });
  await v.unlockWithPassword(N, (await v.status()).epoch);
  expect((await v.list()).entries).toEqual([{ ...f.entry, usedBy: [] }]);
  const configOwner = track(new ProductConfigStore(f.paths));
  const slots = new PrivateCredentialSlots(configOwner); slots.attach(v);
  let legacyReads = 0;
  const auth = track(new NativeModelAuth(configOwner, slots, { checkLegacySources: () => { legacyReads++; } }));
  expect(auth.selected("openai")).toBe(true);
  await expect(auth.capture(auth.catalog("openai")[0]!)).rejects.toThrow();
  expect(legacyReads).toBe(0); // An original selected reference is denial, never legacy fallback.
  await expect(v.acquireBoundUse(OLD, REF)).rejects.toMatchObject({ code: "UNBOUND" });
  await expect(v.hardwareCapsule()).rejects.toMatchObject({ code: "NOT_FOUND" });
  await v.bind(NEW, REF, 0, { expectedEntryId: f.entry.id });
  await v.changePassword(N, N2, 1);
  const nativeBytes = fs.readFileSync(f.paths.vaultFile);
  v.close(); v = active(f);
  await v.unlockWithPassword(N2, (await v.status()).epoch);
  expect(await v.withBoundValue(NEW, REF, async x => x)).toBe("SYNTHETIC-ENTRY-NO-ACCOUNT");
  expect((await v.status()).vaultId).toBe(result.vaultId);
  for (const rollback of [f.authenticA, f.authenticB]) {
    fs.writeFileSync(f.paths.vaultFile, rollback);
    await expect(v.status()).rejects.toMatchObject({ code: "CORRUPT" });
    expect(() => active(f)).toThrow();
    expect(() => assertNativeProfile(f.paths)).toThrow();
    expect(() => openNativeModelStorage({ paths: f.paths, lock: f.lock, nativeModelsCacheFile: f.paths.nativeModelsCacheFile, onExternalChange: () => {} })).toThrow();
  }
  fs.writeFileSync(f.paths.vaultFile, nativeBytes);
  v.close(); v = active(f);
  await v.unlockWithPassword(N2, (await v.status()).epoch);
  expect(await v.checkBinding(NEW, REF)).toBe("ready");
  expect(sanitized).not.toEqual(f.authenticB);
}, 300_000);

it("converts authentic old hardware DATA without installing its session or hardware", async () => {
  const f = await fixture(); fs.writeFileSync(f.source, f.authenticA);
  await converter(f).convert(A, N);
  const v = active(f);
  await v.unlockWithPassword(N, (await v.status()).epoch);
  expect((await v.status()).hardwareEnrolled).toBe(false);
  expect((await v.list()).entries[0]!.usedBy).toEqual([]);
  await expect(v.unlockWithIdentity(f.oldIdentity, (await v.status()).epoch)).rejects.toMatchObject({ code: "INVALID_IDENTITY" });
  expect(fs.readFileSync(f.source)).toEqual(f.authenticA);
}, 300_000);

it("authenticates the actual payload/envelope tuple before emitting any ciphertext", async () => {
  const f = await fixture(), changed = parseVaultEnvelope(f.authenticB.toString());
  changed.revision++;
  const bytes = Buffer.from(JSON.stringify(changed)); fs.writeFileSync(f.source, bytes);
  await expect(converter(f).convert(B, N)).rejects.toMatchObject({ code: "CORRUPT" });
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(fs.existsSync(f.pending)).toBe(true);
  expect(fs.readFileSync(f.source)).toEqual(bytes);
}, 300_000);

it("recovery rejects authentic old ciphertext instead of accepting a non-original digest", async () => {
  const f = await fixture(), rename = fs.renameSync;
  const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    rename(from, to);
    if (to === f.paths.vaultFile) throw new Error("SYNTHETIC-POST-RENAME-INTERRUPTION");
  });
  syncBuiltinESMExports();
  await expect(converter(f).convert(B, N)).rejects.toThrow(); spy.mockRestore(); syncBuiltinESMExports();
  for (const old of [f.authenticA, f.authenticB]) {
    fs.writeFileSync(f.paths.vaultFile, old);
    const recovery = converter(f, true);
    expect(() => recovery.finishRecovery()).toThrow();
    expect(fs.existsSync(f.pending)).toBe(true);
    expect(() => active(f)).toThrow();
  }
}, 300_000);

it.each(["missing", "changed-reference", "changed-revision"] as const)("refuses %s original selection DATA before the first new write", async change => {
  const f = await fixture();
  if (change === "missing") fs.writeFileSync(f.paths.configFile, '{"version":4,"configs":{}}\n');
  else fs.writeFileSync(f.paths.configFile, change === "changed-reference" ? f.config.replace("fixture.api_key", "different.key") : f.config.replace('"revision":37', '"revision":38'));
  expect(() => converter(f)).toThrow();
  expect(fs.existsSync(f.pending)).toBe(false);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(fs.readFileSync(f.source)).toEqual(f.authenticB);
}, 300_000);

it("installs exact original selected denial DATA into an absent config under the durable conversion fence", async () => {
  const f = await fixture(); fs.unlinkSync(f.paths.configFile);
  await converter(f).convert(B, N);
  expect(fs.readFileSync(f.paths.configFile, "utf8")).toBe(f.config);
  const v = active(f); await v.unlockWithPassword(N, (await v.status()).epoch);
  const config = track(new ProductConfigStore(f.paths)), slots = new PrivateCredentialSlots(config); slots.attach(v);
  const auth = track(new NativeModelAuth(config, slots));
  expect(auth.selected("openai")).toBe(true);
  await expect(auth.capture(auth.catalog("openai")[0]!)).rejects.toThrow();
}, 300_000);

it("wrong password leaves a durable denial fence; explicit human retry retains the fence until successful publication", async () => {
  const f = await fixture();
  await expect(converter(f).convert("synthetic-wrong-password", N)).rejects.toMatchObject({ code: "INVALID_PASSWORD" });
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(() => assertNativeProfile(f.paths)).toThrow();
  expect(() => active(f)).toThrow();
  await converter(f, true).convert(B, N);
  expect(readNativeAdmission(f.paths.root).version).toBe(2);
  expect(fs.readFileSync(f.source)).toEqual(f.authenticB);
}, 300_000);

it.each(["before-vault", "after-vault", "after-marker"] as const)("injected interruption %s never admits v1/old grants; explicit genuine-owner recovery finishes", async seam => {
  const f = await fixture();
  const rename = fs.renameSync;
  let injected = false;
  const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (!injected && ((seam === "after-marker" && to === f.marker) || (seam !== "after-marker" && to === f.paths.vaultFile))) {
      injected = true;
      if (seam !== "before-vault") rename(from, to);
      throw new Error("SYNTHETIC-INTERRUPTION");
    }
    rename(from, to);
  });
  syncBuiltinESMExports();
  await expect(converter(f).convert(B, N)).rejects.toThrow();
  spy.mockRestore(); syncBuiltinESMExports(); expect(injected).toBe(true);
  expect(fs.existsSync(f.pending)).toBe(true);
  expect(() => assertNativeProfile(f.paths)).toThrow();
  expect(() => active(f)).toThrow();
  const recovery = converter(f, true);
  if (seam === "before-vault") await recovery.convert(B, N); else recovery.finishRecovery();
  expect(readNativeAdmission(f.paths.root).version).toBe(2);
  expect(fs.readFileSync(f.source)).toEqual(f.authenticB);
  const v = active(f); await v.unlockWithPassword(N, (await v.status()).epoch);
  expect(await v.checkBinding(OLD, REF)).toBe("approval-required");
}, 300_000);

it.each(Array.from({ length: 12 }, (_, i) => i + 1))("fsync failure at conversion durability boundary %i remains fenced or fully v2, never restored v1 authority", async boundary => {
  const f = await fixture();
  const sync = fs.fsyncSync;
  let calls = 0;
  const spy = vi.spyOn(fs, "fsyncSync").mockImplementation(fd => {
    calls++;
    if (calls === boundary) throw new Error("SYNTHETIC-FSYNC-FAILURE");
    sync(fd);
  });
  syncBuiltinESMExports();
  await expect(converter(f).convert(B, N)).rejects.toThrow();
  spy.mockRestore(); syncBuiltinESMExports(); expect(calls).toBeGreaterThanOrEqual(boundary);
  if (fs.existsSync(f.pending)) {
    expect(() => active(f)).toThrow(); expect(() => assertNativeProfile(f.paths)).toThrow();
    const recovery = converter(f, true);
    if (!fs.existsSync(f.paths.vaultFile)) await recovery.convert(B, N); else recovery.finishRecovery();
  }
  expect(readNativeAdmission(f.paths.root).version).toBe(2);
  expect(fs.readFileSync(f.source)).toEqual(f.authenticB);
  const v = active(f); await v.unlockWithPassword(N, (await v.status()).epoch);
  expect(await v.checkBinding(OLD, REF)).toBe("approval-required");
}, 300_000);

it.each(["cancel", "close", "source-aba", "lock-aba"] as const)("fences %s during actual password worker work without a fake codec", async kind => {
  const f = await fixture(), c = converter(f), abort = new AbortController();
  const original = WorkerVaultCodec.prototype.openWithPassword;
  let intercepted = false;
  vi.spyOn(WorkerVaultCodec.prototype, "openWithPassword").mockImplementation(function(this: WorkerVaultCodec, password, capsule) {
    const actual = original.call(this, password, capsule);
    if (!intercepted) {
      intercepted = true;
      if (kind === "cancel") abort.abort();
      if (kind === "close") c.close();
      if (kind === "source-aba" || kind === "lock-aba") {
        const path = kind === "source-aba" ? f.source : join(f.paths.coreLockDir, "owner.json");
        const bytes = fs.readFileSync(path), temp = path + ".synthetic-aba";
        fs.writeFileSync(temp, bytes, { mode: 0o600 }); fs.renameSync(temp, path);
        if (kind === "lock-aba") f.expectClaimLoss();
      }
    }
    return actual;
  });
  await expect(c.convert(B, N, { signal: abort.signal })).rejects.toThrow();
  expect(intercepted).toBe(true);
  expect(fs.existsSync(f.pending)).toBe(true);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(() => active(f)).toThrow();
  expect(fs.readFileSync(f.source)).toEqual(f.authenticB);
}, 300_000);

it("lock invalidates the real sealing primitive during password authentication, before any publication", async () => {
  const f = await fixture();
  const destination = track(new CredentialVault({ path: f.paths.vaultFile }));
  const original = WorkerVaultCodec.prototype.openWithPassword;
  let locked = false;
  vi.spyOn(WorkerVaultCodec.prototype, "openWithPassword").mockImplementation(function(this: WorkerVaultCodec, password, capsule) {
    const actual = original.call(this, password, capsule);
    if (!locked) { locked = true; void destination.lock(); }
    return actual;
  });
  await expect(destination.sealArchivedPassword(f.authenticB.toString(), B, N, { assertCurrent: () => {} }))
    .rejects.toMatchObject({ code: "STALE_EPOCH" });
  expect(locked).toBe(true);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect((await destination.status()).state).toBe("not-configured");
}, 300_000);

it("genuine launcher admission accepts complete v2 and refuses authentic source rollback", async () => {
  const f = await fixture(); await converter(f).convert(B, N);
  const native = fs.readFileSync(f.paths.vaultFile);
  f.lock.release();
  const launcher = acquireNativeLauncherProfile(f.paths); launcher.release();
  fs.writeFileSync(f.paths.vaultFile, f.authenticA);
  expect(() => acquireNativeLauncherProfile(f.paths)).toThrow();
  fs.writeFileSync(f.paths.vaultFile, native);
  const restarted = acquireNativeLauncherProfile(f.paths); restarted.release();
}, 300_000);

it("normal v1 native owners retain setup, wrong-password, rotation, restart and newly approved grants", async () => {
  const f = await fixture(), marker = fs.readFileSync(f.marker);
  let v = active(f);
  await v.setup(N);
  const id = (await v.status()).vaultId;
  const entry = await v.create({ key: "fixture.api_key", value: "SYNTHETIC-NATIVE", expectedRevision: 0 });
  await v.bind(NEW, REF, 1, { expectedEntryId: entry.id });
  await v.changePassword(N, N2, 2);
  v.close(); v = active(f);
  await expect(v.unlockWithPassword(N, (await v.status()).epoch)).rejects.toMatchObject({ code: "INVALID_PASSWORD" });
  await v.unlockWithPassword(N2, (await v.status()).epoch);
  expect((await v.status()).vaultId).toBe(id);
  expect(await v.withBoundValue(NEW, REF, async x => x)).toBe("SYNTHETIC-NATIVE");
  expect(fs.readFileSync(f.marker)).toEqual(marker);
}, 300_000);

it("strict primary v2 is mandatory, malformed/missing/extra-field admission never falls back", async () => {
  const f = await fixture(); await converter(f).convert(B, N);
  const marker = fs.readFileSync(f.marker), v = active(f);
  for (const bad of [undefined, "{}\n", marker.toString().replace('"version":2', '"version":1'), marker.toString().replace('}', ',"optional":true}')]) {
    if (bad === undefined) fs.unlinkSync(f.marker); else fs.writeFileSync(f.marker, bad, { mode: 0o600 });
    await expect(v.status()).rejects.toMatchObject({ code: "CORRUPT" });
    expect(() => active(f)).toThrow(); expect(() => assertNativeProfile(f.paths)).toThrow();
  }
  fs.writeFileSync(f.marker, marker, { mode: 0o600 });
  // Even byte-identical marker replacement invalidates the existing owner, but a new
  // genuinely admitted owner works. Normal Vault writes never replace the primary marker.
  await expect(v.status()).rejects.toMatchObject({ code: "CORRUPT" });
  expect(() => active(f)).not.toThrow();
  expect(marker.toString()).toBe(nativeV2Identity(readNativeAdmission(f.paths.root).vaultId!));
}, 300_000);
