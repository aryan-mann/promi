import { randomUUID, createHash } from "node:crypto";
import { PasswordGate, type PasswordVerifier } from "../../../../../apps/desktop/scripts/password-auth.mjs";
import { spawn } from "node:child_process";
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AppPaths } from "@promi/config";
import {
  parseNativeStoredModel,
  type AuthOperationOptions, type Credential, type CredentialInfo, type CredentialStore,
  type ModelsStore, type ModelsStoreEntry, type ModelsStoreOperationOptions,
} from "@promi/runtime/models";
import type { ProfileLock } from "../lifecycle/profile-lock.js";
import { readNativeAdmission, nativeV2Identity, VAULT_CONVERSION_FENCE, type NativeAdmission } from "../chats/admission.js";
import { CredentialVault, parseVaultEnvelope } from "../vault/store.js";
import { nativeVaultSelectionData } from "../vault/selection-data.js";
import { assertAcquiredProfileLock } from "../lifecycle/profile-lock.js";

const fail = () => new Error("Private model storage unavailable or changed. Review the private profile files before retrying.");
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const stringMap = (value: unknown): value is Record<string, string> => object(value) && Object.values(value).every(item => typeof item === "string");
function providerId(id: string): void { if (!id || id.length > 240 || /[\u0000-\u001f\u007f]/u.test(id) || ["__proto__", "constructor", "prototype"].includes(id)) throw fail(); }
function json(value: unknown, depth = 0): void {
  if (depth > 40) throw fail();
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) { for (const entry of value) json(entry, depth + 1); return; }
  if (!object(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw fail();
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) throw fail();
    json(descriptor.value, depth + 1);
  }
  if (Object.getOwnPropertySymbols(value).length) throw fail();
}
function parse(bytes: Buffer | undefined): Record<string, unknown> {
  if (!bytes) return {};
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/u, "");
    const value: unknown = JSON.parse(text);
    if (!object(value)) throw fail(); json(value); return value;
  } catch { throw fail(); }
}
function encode(value: unknown, limit: number): Buffer {
  json(value);
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n");
  if (bytes.length > limit) throw fail(); return bytes;
}
function absent(error: unknown): boolean { return object(error) && error.code === "ENOENT"; }

/** Signal cancels queue admission only. Once a modify callback starts, persistence owns settlement. */
class Serial {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(signal: AbortSignal | undefined, work: () => Promise<T> | T): Promise<T> {
    if (signal?.aborted) throw fail();
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(done => { release = done; });
    let aborted = false;
    const wait = new Promise<void>((resolveWait, reject) => {
      const abort = () => { aborted = true; signal?.removeEventListener("abort", abort); reject(fail()); };
      signal?.addEventListener("abort", abort, { once: true });
      void previous.then(() => { signal?.removeEventListener("abort", abort); resolveWait(); });
      if (signal?.aborted) abort();
    });
    try {
      await wait; if (aborted || signal?.aborted) throw fail();
      return await work();
    } catch { throw fail(); } finally {
      // A cancelled queued ticket cannot allow its successor to overtake an active writer.
      if (aborted) void previous.then(release); else release();
    }
  }
}
interface Snapshot { bytes?: Buffer; stamp: string }
const opened = new Set<string>();

/** Trust is the real profile owner + canonical private paths, not a caller's arbitrary auth path. */
class Owner {
  private readonly token: string;
  private readonly stamp: string;
  private closed = false;
  private hostVerifier: Snapshot | undefined;
  private readonly admission: NativeAdmission | undefined;
  constructor(readonly paths: AppPaths, private readonly lock: ProfileLock, private readonly conversion: boolean | "offline-copy" = false) {
    try { assertAcquiredProfileLock(lock); } catch { throw fail(); }
    if (process.platform === "win32" || !process.getuid || !isAbsolute(paths.root) || realpathSync(paths.root) !== resolve(paths.root)
      || paths.agentDir !== join(paths.root, "agent") || paths.authFile !== join(paths.agentDir, "auth.json")
      || lock.path !== paths.coreLockDir || lock.path !== join(paths.root, "core.lock")) throw fail();
    this.directory(paths.root, true); this.directory(paths.agentDir);
    const state = this.lockState(); this.token = state.token; this.stamp = state.stamp;
    this.admission = conversion === true ? undefined : readNativeAdmission(paths.root, conversion === "offline-copy");
    if (opened.has(paths.root)) throw fail(); opened.add(paths.root);
  }
  private directory(path: string, root = false): void {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & (root ? 0o077 : 0o022)) !== 0) throw fail();
  }
  private lockState(): { token: string; stamp: string } {
    this.directory(this.lock.path);
    const file = this.read(join(this.lock.path, "owner.json"), 4096, false);
    const value = parse(file.bytes);
    if (value.version !== 1 || value.pid !== process.pid || typeof value.token !== "string" || !value.token) throw fail();
    return { token: value.token, stamp: file.stamp };
  }
  /** Actual fixed-path private leaf, no caller-supplied stamp/proof or alternate path. */
  bindHostVerifier(): Buffer {
    if (this.conversion !== true || this.hostVerifier) throw fail();
    this.assert();
    const snapshot = this.read(join(this.paths.root, "password-verifier.json"), 2048);
    if (!snapshot.bytes) throw fail();
    this.hostVerifier = snapshot;
    return Buffer.from(snapshot.bytes);
  }
  assert(): void {
    if (this.closed) throw fail();
    try { assertAcquiredProfileLock(this.lock); } catch { throw fail(); }
    this.directory(this.paths.root, true); this.directory(this.paths.agentDir);
    const state = this.lockState(); if (state.token !== this.token || state.stamp !== this.stamp) throw fail();
    if (this.admission && readNativeAdmission(this.paths.root, this.conversion === "offline-copy").stamp !== this.admission.stamp) throw fail();
    if (this.hostVerifier) {
      try {
        const current = this.read(join(this.paths.root, "password-verifier.json"), 2048, false);
        if (current.stamp !== this.hostVerifier.stamp) throw fail();
      } catch { this.close(); throw fail(); }
    }
  }
  read(path: string, limit: number, checkOwner = true): Snapshot {
    if (checkOwner) this.assert();
    const rel = relative(this.paths.root, path);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw fail();
    let parent = dirname(path);
    while (parent !== this.paths.root) { this.directory(parent); parent = dirname(parent); }
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (absent(error)) return { stamp: "missing" }; throw fail(); }
    try {
      const before = fstatSync(fd, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid!()) || (before.mode & 0o077n) !== 0n || before.size > BigInt(limit)) throw fail();
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = readSync(fd, buffer, length, buffer.length - length, length);
        if (!count) break; length += count;
      }
      if (length !== Number(before.size)) throw fail();
      const bytes = buffer.subarray(0, length);
      const after = fstatSync(fd, { bigint: true });
      const stamp = (stat: typeof before) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
      if (stamp(before) !== stamp(after) || bytes.length > limit) throw fail();
      // Detect path replacement while the no-follow descriptor was being read.
      const leaf = lstatSync(path, { bigint: true });
      if (leaf.isSymbolicLink() || stamp(leaf) !== stamp(after)) throw fail();
      return { bytes, stamp: stamp(after) + ":" + createHash("sha256").update(bytes).digest("hex") };
    } catch { throw fail(); } finally { closeSync(fd); }
  }
  write(path: string, bytes: Buffer, before: Snapshot, limit: number): Snapshot {
    this.assert();
    const temp = join(dirname(path), `.native-model-${randomUUID()}.tmp`);
    let fd: number | undefined;
    let renamed = false;
    try {
      fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      writeFileSync(fd, bytes); fsyncSync(fd); closeSync(fd); fd = undefined;
      this.assert();
      if (this.read(path, limit).stamp !== before.stamp) throw fail();
      // No await between exact old-file/owner check and rename.
      renameSync(temp, path); renamed = true;
      const directory = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fsyncSync(directory); } finally { closeSync(directory); }
      return this.read(path, limit);
    } catch { if (renamed) this.close(); throw fail(); }
    finally { if (fd !== undefined) closeSync(fd); if (!renamed) { try { unlinkSync(temp); } catch { /* No private path/error diagnostics. */ } } }
  }
  close(): void { if (!this.closed) { this.closed = true; opened.delete(this.paths.root); } }
}

/** Explicit host-human stage AFTER offline copy/publication. Not exported through tools or HTTP.
 * Uses the actual Owner, held profile lock and WorkerVaultCodec; no injected owner/codec/proof.
 * Close ordinary model storage before acquiring this exclusive owner. */
export function openNativeVaultConversion(input: { paths: AppPaths; lock: ProfileLock; recover?: boolean;
  hostPrivateAuth?: "fixed-verifier" }) {
  const { paths, lock } = input;
  const root = paths.root;
  if (paths.vaultFile !== join(root, "credentials.age.json") || paths.configFile !== join(root, "config.json")) throw fail();
  const owner = new Owner(paths, lock, true);
  const files = {
    marker: join(root, "native-profile.v1.json"), pending: join(root, VAULT_CONVERSION_FENCE),
    offline: join(root, "offline-migration.pending"), source: join(root, "private-legacy-archive", "profile", "credentials.age.json"),
    config: paths.configFile, sourceConfig: join(root, "private-legacy-archive", "profile", "config.json"),
    vault: paths.vaultFile, oldPolicy: paths.vaultFile + ".opaque-import.v1.json",
  } as const;
  type Name = keyof typeof files;
  const states = new Map<Name, Snapshot>();
  const directories = new Map<string, string>();
  const digest = (bytes: Buffer | undefined): string | null => bytes === undefined ? null : createHash("sha256").update(bytes).digest("hex");
  const directoryIdentity = (path: string) => {
    const s = lstatSync(path, { bigint: true });
    if (!process.getuid || !s.isDirectory() || s.isSymbolicLink() || realpathSync(path) !== path
      || (s.uid !== 0n && s.uid !== BigInt(process.getuid()))
      || ((s.mode & 0o022n) !== 0n && !(s.uid === 0n && (s.mode & 0o1000n) !== 0n))) throw fail();
    return [s.dev, s.ino, s.uid, s.mode].join(":");
  };
  let vault: CredentialVault | undefined;
  let hostGate: PasswordGate | undefined;
  let closed = false, used = false, canConvert = false;
  let selectionToInstall: string | undefined;
  let recoveryReceipt: Receipt | undefined;
  const close = () => { if (!closed) { closed = true; hostGate = undefined; vault?.close(); owner.close(); } };
  const guard = (signal?: AbortSignal) => {
    if (closed || signal?.aborted) throw fail();
    try { owner.assert(); }
    catch { if (input.hostPrivateAuth === "fixed-verifier") close(); throw fail(); }
    for (const [path, stamp] of directories) if (directoryIdentity(path) !== stamp) throw fail();
    for (const [name, before] of states) if (owner.read(files[name], 16 * 1024 * 1024).stamp !== before.stamp) throw fail();
  };
  const write = (name: "pending" | "vault" | "marker" | "config", text: string, signal?: AbortSignal) => {
    guard(signal);
    states.set(name, owner.write(files[name], Buffer.from(text), states.get(name)!, 16 * 1024 * 1024));
    guard(signal);
  };
  const syncRoot = () => {
    const fd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  };
  type Receipt = { version: 1; stage: "sealed"; vaultId: string; ciphertextSha256: string; sourceSha256: string; sourceConfigSha256: string | null; configSha256: string | null };
  const receipt = (text: string): Receipt => {
    const r = JSON.parse(text);
    if (!object(r) || r.version !== 1 || r.stage !== "sealed" || typeof r.vaultId !== "string"
      || typeof r.ciphertextSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(r.ciphertextSha256)
      || typeof r.sourceSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(r.sourceSha256)
      || !(r.configSha256 === null || typeof r.configSha256 === "string" && /^[0-9a-f]{64}$/u.test(r.configSha256))
      || !(r.sourceConfigSha256 === null || typeof r.sourceConfigSha256 === "string" && /^[0-9a-f]{64}$/u.test(r.sourceConfigSha256))
      || Object.keys(r).sort().join() !== "ciphertextSha256,configSha256,sourceConfigSha256,sourceSha256,stage,vaultId,version") throw fail();
    nativeV2Identity(r.vaultId);
    return { version: 1, stage: "sealed", vaultId: r.vaultId, ciphertextSha256: r.ciphertextSha256,
      sourceSha256: r.sourceSha256, sourceConfigSha256: r.sourceConfigSha256, configSha256: r.configSha256 };
  };
  const finish = (r: Receipt, signal?: AbortSignal) => {
    guard(signal);
    const raw = states.get("vault")!.bytes;
    if (!raw || digest(raw) !== r.ciphertextSha256 || digest(states.get("source")!.bytes) !== r.sourceSha256
      || digest(states.get("sourceConfig")!.bytes) !== r.sourceConfigSha256
      || digest(states.get("config")!.bytes) !== r.configSha256) throw fail();
    const file = parseVaultEnvelope(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (file.vaultId !== r.vaultId || file.hardwareCapsule !== undefined) throw fail();
    // Flush the exact verified ciphertext inode AGAIN before publishing mandatory admission.
    const fd = openSync(files.vault, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { fsyncSync(fd); } finally { closeSync(fd); }
    syncRoot(); guard(signal);
    const marker = nativeV2Identity(r.vaultId);
    if (states.get("marker")!.bytes?.toString("utf8") !== marker) write("marker", marker, signal);
    guard(signal); syncRoot(); guard(signal);
    // Nothing may become ordinary trusted v1 again. Failure never restores/removes marker/Vault.
    unlinkSync(files.pending); syncRoot();
    // Publication may already be complete on error; never restore/remove v2/output.
    if (input.hostPrivateAuth === "fixed-verifier") owner.assert();
    if (readNativeAdmission(root).vaultId !== r.vaultId) throw fail();
    close();
    return { state: "locked" as const, vaultId: r.vaultId };
  };
  try {
    if (input.hostPrivateAuth === "fixed-verifier") {
      const bytes = owner.bindHostVerifier();
      try {
        const value = parse(bytes);
        if (Object.keys(value).sort().join() !== "hash,salt,version" || value.version !== 1
          || typeof value.salt !== "string" || !/^[0-9a-f]{32}$/u.test(value.salt)
          || typeof value.hash !== "string" || !/^[0-9a-f]{64}$/u.test(value.hash)) throw fail();
        const verifier: PasswordVerifier = { version: 1, salt: value.salt, hash: value.hash };
        hostGate = new PasswordGate(verifier); // New sessions, never inherited authority.
      } finally { bytes.fill(0); }
    }
    for (const file of Object.values(files)) for (let p = dirname(file);; p = dirname(p)) {
      directories.set(p, directoryIdentity(p)); if (dirname(p) === p) break;
    }
    for (const name of Object.keys(files) as Name[]) states.set(name, owner.read(files[name], 16 * 1024 * 1024));
    if (states.get("offline")!.bytes || states.get("oldPolicy")!.bytes || !states.get("source")!.bytes) throw fail();
    const originalSelection = nativeVaultSelectionData(states.get("sourceConfig")!.bytes);
    const destinationSelection = nativeVaultSelectionData(states.get("config")!.bytes);
    // No conversion may expose legacy fallback by omitting an archived selected reference.
    // Only a wholly absent destination config can be populated here; an existing config
    // must already retain the EXACT entry. Never clear/merge/replace a competing selection.
    if (originalSelection !== undefined && originalSelection !== destinationSelection) {
      if (states.get("config")!.bytes !== undefined) throw fail();
      selectionToInstall = '{"version":4,"configs":{"core.private_credentials":' + originalSelection + '}}\n';
    }
    const pending = states.get("pending")!.bytes;
    const marker = states.get("marker")!.bytes?.toString("utf8");
    if (!pending) {
      if (input.recover || readNativeAdmission(root).version !== 1 || states.get("vault")!.bytes) throw fail();
      canConvert = true;
    } else {
      if (!input.recover) throw fail();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(pending);
      const v1 = '{"format":"promi-native-sqlite","version":1}\n';
      if (text === '{"version":1,"stage":"preparing"}\n') {
        if (marker !== v1 || states.get("vault")!.bytes) throw fail();
        canConvert = true; // Explicit human retry, with the durable fence continuously present.
      } else {
        let r: Receipt | undefined;
        try { r = receipt(text); }
        catch {
          // A torn FIRST fence cannot have published ciphertext. Explicit recovery may
          // reauthenticate/reseal only while exact v1 + absent active Vault remain true.
          if (marker !== v1 || states.get("vault")!.bytes !== undefined) throw fail();
          canConvert = true;
        }
        if (r) {
          if (marker !== v1 && marker !== nativeV2Identity(r.vaultId)) throw fail();
          if (digest(states.get("source")!.bytes) !== r.sourceSha256 || digest(states.get("sourceConfig")!.bytes) !== r.sourceConfigSha256
            || digest(states.get("config")!.bytes) !== r.configSha256) throw fail();
          recoveryReceipt = r;
          canConvert = marker === v1 && states.get("vault")!.bytes === undefined;
        }
      }
    }
    return Object.freeze({
      /** Private auth stays inside the actual guarded converter, never in review metadata. */
      authenticateHost(password: string) {
        guard();
        if (!hostGate) throw fail();
        const token = hostGate.authenticate(password, "private-stage");
        guard();
        return token;
      },
      hostAuthorized(token: string | undefined) {
        guard();
        if (!hostGate) throw fail();
        return hostGate.authorized(token);
      },
      availableActions(): Array<"convert" | "finish-sealed-recovery"> {
        guard();
        const actions: Array<"convert" | "finish-sealed-recovery"> = [];
        if (canConvert) actions.push("convert");
        if (input.recover && recoveryReceipt) {
          const r = recoveryReceipt, raw = states.get("vault")!.bytes;
          if (raw && digest(raw) === r.ciphertextSha256) {
            const file = parseVaultEnvelope(new TextDecoder("utf-8", { fatal: true }).decode(raw));
            if (file.vaultId === r.vaultId && file.hardwareCapsule === undefined) actions.push("finish-sealed-recovery");
          }
        }
        return actions;
      },
      /** Exact retained byte hashes, excluding ALL verifier data/incarnation evidence. */
      reviewSnapshot() {
        guard();
        return { profile: root, source: files.source,
          snapshot: Object.fromEntries([...states].map(([name, state]) => [files[name], digest(state.bytes)])) };
      },

      /** Synthetic source passwords in tests only; live caller must be a host-private human UI. */
      async convert(sourcePassword: string, destinationPassword: string, options: { signal?: AbortSignal } = {}) {
        if (used || !canConvert) throw fail(); used = true;
        try {
          guard(options.signal);
          // Durable fence BEFORE any worker/output file or new ciphertext. An interrupted
          // preparing fence requires explicit private recovery; never auto-remove it.
          if (states.get("pending")!.bytes === undefined) {
            guard(options.signal);
            // The first new leaf IS the fence, not an unadmitted temp output.
            const fd = openSync(files.pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
            try { writeFileSync(fd, '{"version":1,"stage":"preparing"}\n'); fsyncSync(fd); }
            finally { closeSync(fd); }
            syncRoot();
            states.set("pending", owner.read(files.pending, 16 * 1024 * 1024));
            guard(options.signal);
          } else {
            write("pending", '{"version":1,"stage":"preparing"}\n', options.signal);
          }
          vault = new CredentialVault({ path: paths.vaultFile });
          const sealed = await vault.sealArchivedPassword(
            new TextDecoder("utf-8", { fatal: true }).decode(states.get("source")!.bytes!),
            sourcePassword, destinationPassword, { signal: options.signal, assertCurrent: () => guard(options.signal) });
          guard(options.signal);
          if (selectionToInstall !== undefined) write("config", selectionToInstall, options.signal);
          const r: Receipt = { version: 1, stage: "sealed", vaultId: sealed.vaultId,
            ciphertextSha256: digest(Buffer.from(sealed.ciphertext))!, sourceSha256: digest(states.get("source")!.bytes)!,
            sourceConfigSha256: digest(states.get("sourceConfig")!.bytes), configSha256: digest(states.get("config")!.bytes) };
          write("pending", JSON.stringify(r) + "\n", options.signal);
          write("vault", sealed.ciphertext, options.signal);
          return finish(r, options.signal);
        } catch (error) { close(); throw error; }
      },
      /** Explicit host recovery ONLY for a previously authenticated, sealed and durable output.
       * Digest is a positive receipt minted here, never != original and never source identity. */
      finishRecovery(options: { signal?: AbortSignal } = {}) {
        if (used || !input.recover || !recoveryReceipt) throw fail(); used = true;
        try { return finish(recoveryReceipt, options.signal); }
        catch (error) { close(); throw error; }
      },
      // Synchronous cancellation also invalidates an in-flight genuine worker generation.
      close,
    });
  } catch { close(); throw fail(); }
}


export interface PrivateCredentialResolver {
  /** Host-only configuration value, never model arguments. No callbacks receive resolved output. */
  resolve(config: string, env: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>;
}
/** The resolver's raw execution discriminator. Templates are expanded only AFTER this decision. */
function isPrivateCredentialCommand(config: string): boolean { return config.startsWith("!"); }

/** Offline migration copies credential DATA, never an old command execution grant.
 * Pure syntax check shared with the actual resolver: no environment lookup or expansion.
 * $! / $$ / environment output cannot become commands: the resolver never redispatches them.
 * This is NOT a restriction on newly, explicitly configured native credentials.
 */
export function isOfflineMigrationCredentialData(config: string): boolean {
  return !isPrivateCredentialCommand(config);
}

/** Bounded POSIX command resolver. No shell/profile discovery, command cache, stdout/stderr logs or fallback. */
export function createPrivateCredentialResolver(options: {
  env?: Readonly<NodeJS.ProcessEnv>; shell?: string; timeoutMs?: number; maxBytes?: number;
} = {}): PrivateCredentialResolver {
  const environment = { ...(options.env ?? process.env) };
  const shell = options.shell ?? "/bin/sh", timeoutMs = options.timeoutMs ?? 10_000, maxBytes = options.maxBytes ?? 8192;
  if (!isAbsolute(shell) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 65_536) throw fail();
  const template = (config: string, env: Readonly<Record<string, string>>): string => {
    let result = "";
    for (let i = 0; i < config.length;) {
      if (config[i] !== "$") { result += config[i++]; continue; }
      const next = config[i + 1];
      if (next === "$" || next === "!") { result += next; i += 2; continue; }
      const match = config.slice(i).match(/^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/u);
      if (!match) { result += "$"; i++; continue; }
      const name = match[1] ?? match[2]!;
      const value = env[name] || environment[name]; if (value === undefined) throw fail();
      result += value; i += match[0].length;
    }
    return result;
  };
  return {
    async resolve(config, env, signal) {
      if (signal?.aborted) throw fail();
      if (!isPrivateCredentialCommand(config)) {
        const result = template(config, env);
        if (!result || Buffer.byteLength(result) > maxBytes || /[\r\n\u0000]/u.test(result)) throw fail();
        return result;
      }
      if (process.platform === "win32" || config.length > 16_384 || config.length < 2) throw fail();
      return new Promise<string>((resolveResult, reject) => {
        const child = spawn(shell, ["-c", config.slice(1)], { env: { ...environment, ...env }, detached: true, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
        let settled = false, length = 0;
        const chunks: Buffer[] = [];
        const kill = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* Group may already have exited. */ } };
        const finish = (success: boolean) => {
          if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", abort);
          if (!success) { kill(); reject(fail()); return; }
          try {
            const result = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)).trim();
            if (!result || /[\r\n\u0000]/u.test(result)) throw fail();
            resolveResult(result);
          } catch { reject(fail()); }
        };
        const abort = () => finish(false);
        const timer = setTimeout(abort, timeoutMs);
        signal?.addEventListener("abort", abort, { once: true });
        child.stdout.on("data", (chunk: Buffer) => { length += chunk.length; if (length > maxBytes) finish(false); else if (!settled) chunks.push(chunk); });
        child.on("error", abort); child.on("close", code => finish(code === 0));
        if (signal?.aborted) abort();
      });
    },
  };
}

function rawCredential(value: unknown): Credential | undefined {
  if (value === undefined) return undefined;
  if (!object(value)) throw fail();
  if (value.type === "api_key" && (value.key === undefined || typeof value.key === "string") && (value.env === undefined || stringMap(value.env))) {
    return { ...value, type: "api_key", ...(value.key !== undefined ? { key: value.key } : {}), ...(value.env !== undefined ? { env: value.env } : {}) };
  }
  if (value.type === "oauth" && typeof value.access === "string" && typeof value.refresh === "string" && typeof value.expires === "number" && Number.isFinite(value.expires)) {
    return { ...value, type: "oauth", access: value.access, refresh: value.refresh, expires: value.expires };
  }
  throw fail();
}
function authDocument(bytes: Buffer | undefined): Record<string, unknown> {
  const value = parse(bytes);
  if (Object.keys(value).length > 1000) throw fail();
  for (const [id, record] of Object.entries(value)) {
    providerId(id);
    if (!object(record) || typeof record.type !== "string") throw fail();
    // Future per-provider records remain recoverable and inert. Known malformed records poison the file.
    if (record.type === "api_key" || record.type === "oauth") rawCredential(record);
  }
  return value;
}

class FileCredentials implements CredentialStore {
  private readonly queue = new Serial();
  private seen: Snapshot;
  private document: Record<string, unknown>;
  private poisoned = false;
  private readonly resolvedFingerprints = new Map<string, string>();
  constructor(private readonly owner: Owner, private readonly resolver: PrivateCredentialResolver, private readonly onExternalChange: (id: string) => void) {
    this.seen = owner.read(owner.paths.authFile, 1_048_576);
    this.document = authDocument(this.seen.bytes);
  }
  /** Synchronous host pre-use hook: no watcher and no secret/command resolution. */
  checkExternalChanges = (): void => { try { this.latest(); } catch { throw fail(); } };
  private latest(): Snapshot {
    if (this.poisoned) throw fail();
    let next: Snapshot;
    try { next = this.owner.read(this.owner.paths.authFile, 1_048_576); }
    catch {
      // A permission/symlink/corruption failure cannot leave old logical owners usable.
      this.poisoned = true;
      for (const id of Object.keys(this.document)) this.onExternalChange(id);
      throw fail();
    }
    if (next.stamp === this.seen.stamp) return next;
    let document: Record<string, unknown>;
    try { document = authDocument(next.bytes); }
    catch {
      this.poisoned = true;
      for (const id of Object.keys(this.document)) this.onExternalChange(id);
      throw fail();
    }
    const ids = new Set([...Object.keys(this.document), ...Object.keys(document)]);
    const bytesChanged = !next.bytes?.equals(this.seen.bytes ?? Buffer.alloc(0));
    // Metadata-only replacement/touch also fences an observed A→B→A back to identical bytes.
    for (const id of ids) if (!bytesChanged || JSON.stringify(this.document[id]) !== JSON.stringify(document[id])) {
      this.resolvedFingerprints.delete(id); this.onExternalChange(id);
    }
    this.seen = next; this.document = document;
    return next;
  }
  async read(id: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    providerId(id);
    return this.queue.run(options?.signal, async () => {
      const before = this.latest(); options?.signal?.throwIfAborted();
      const credential = structuredClone(rawCredential(this.document[id]));
      if (credential?.type !== "api_key" || credential.key === undefined) return credential;
      let key: string;
      try { key = await this.resolver.resolve(credential.key, credential.env ?? {}, options?.signal); }
      catch { throw fail(); }
      this.latest(); options?.signal?.throwIfAborted();
      if (this.seen.stamp !== before.stamp) throw fail();
      const fingerprint = createHash("sha256").update(key).digest("hex");
      const previous = this.resolvedFingerprints.get(id);
      this.resolvedFingerprints.set(id, fingerprint);
      if (previous !== undefined && previous !== fingerprint) this.onExternalChange(id);
      return { ...credential, key };
    });
  }
  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    return this.queue.run(options?.signal, () => {
      this.latest(); options?.signal?.throwIfAborted();
      return Object.entries(this.document).flatMap(([providerId, value]) => {
        if (!object(value) || (value.type !== "api_key" && value.type !== "oauth")) return [];
        return [{ providerId, type: value.type }];
      });
    });
  }
  async modify(id: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions): Promise<Credential | undefined> {
    providerId(id);
    return this.queue.run(options?.signal, async () => {
      const before = this.latest(); options?.signal?.throwIfAborted();
      const current = structuredClone(rawCredential(this.document[id]));
      let next: Credential | undefined;
      try { next = await fn(current); } catch { throw fail(); }
      // Signal intentionally not checked after fn starts: preserve completed native OAuth rotation.
      // Never resolve configured keys in this callback or copy a read() result into its current value.
      if (next === undefined) { this.latest(); if (this.seen.stamp !== before.stamp) throw fail(); return structuredClone(rawCredential(this.document[id])); }
      json(next); rawCredential(next);
      const document = { ...this.document, [id]: structuredClone(next) };
      const bytes = encode(document, 1_048_576);
      try { this.seen = this.owner.write(this.owner.paths.authFile, bytes, before, 1_048_576); this.document = document; }
      catch { this.latest(); throw fail(); }
      this.resolvedFingerprints.delete(id);
      return structuredClone(next);
    });
  }
  async delete(id: string, options?: AuthOperationOptions): Promise<void> {
    providerId(id);
    return this.queue.run(options?.signal, () => {
      const before = this.latest(); options?.signal?.throwIfAborted();
      if (!Object.hasOwn(this.document, id)) return;
      rawCredential(this.document[id]); // Unknown forward records cannot be deleted as implicit repair.
      const document = { ...this.document }; delete document[id];
      const bytes = encode(document, 1_048_576);
      try { this.seen = this.owner.write(this.owner.paths.authFile, bytes, before, 1_048_576); this.document = document; }
      catch { this.latest(); throw fail(); }
      this.resolvedFingerprints.delete(id);
    });
  }
}

interface Cache { version: 1; providers: Record<string, ModelsStoreEntry> }
function cacheDocument(bytes: Buffer | undefined): Cache {
  if (!bytes) return { version: 1, providers: {} };
  const root = parse(bytes);
  if (root.version !== 1 || !object(root.providers) || Object.keys(root).some(key => key !== "version" && key !== "providers") || Object.keys(root.providers).length > 1000) throw fail();
  const providers: Record<string, ModelsStoreEntry> = {};
  for (const [id, entry] of Object.entries(root.providers)) {
    providerId(id);
    if (!object(entry) || !Array.isArray(entry.models) || entry.models.length > 50_000 || Object.keys(entry).some(key => !["models", "checkedAt", "lastModified", "etag"].includes(key))) throw fail();
    if ((entry.etag !== undefined && (typeof entry.etag !== "string" || entry.etag.length > 8192))
      || (entry.checkedAt !== undefined && (typeof entry.checkedAt !== "number" || !Number.isFinite(entry.checkedAt)))
      || (entry.lastModified !== undefined && (typeof entry.lastModified !== "number" || !Number.isFinite(entry.lastModified)))) throw fail();
    const models = entry.models.map(value => {
      const model = parseNativeStoredModel(value);
      if (model.provider !== id) throw fail(); return model;
    });
    const identities = models.map(model => `${model.type ?? "chat"}/${model.id}`);
    if (new Set(identities).size !== identities.length) throw fail();
    providers[id] = { models,
      ...(typeof entry.etag === "string" ? { etag: entry.etag } : {}),
      ...(typeof entry.checkedAt === "number" ? { checkedAt: entry.checkedAt } : {}),
      ...(typeof entry.lastModified === "number" ? { lastModified: entry.lastModified } : {}),
    };
  }
  return { version: 1, providers };
}
class FileModels implements ModelsStore {
  private readonly queue = new Serial();
  constructor(private readonly owner: Owner, readonly path: string) { cacheDocument(owner.read(path, 33_554_432).bytes); }
  async read(id: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined> {
    providerId(id);
    return this.queue.run(options?.signal, () => {
      const document = cacheDocument(this.owner.read(this.path, 33_554_432).bytes);
      options?.signal?.throwIfAborted(); return structuredClone(document.providers[id]);
    });
  }
  async write(id: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void> {
    providerId(id); json(entry);
    // Validate the original value, not JSON.stringify's lossy conversion of unsupported fields.
    const copy = structuredClone(entry);
    return this.queue.run(options?.signal, () => {
      const before = this.owner.read(this.path, 33_554_432), document = cacheDocument(before.bytes);
      document.providers[id] = copy;
      const bytes = encode(document, 33_554_432); cacheDocument(bytes);
      options?.signal?.throwIfAborted(); this.owner.write(this.path, bytes, before, 33_554_432);
    });
  }
  async delete(id: string, options?: ModelsStoreOperationOptions): Promise<void> {
    providerId(id);
    return this.queue.run(options?.signal, () => {
      const before = this.owner.read(this.path, 33_554_432), document = cacheDocument(before.bytes);
      if (!Object.hasOwn(document.providers, id)) return;
      delete document.providers[id]; const bytes = encode(document, 33_554_432);
      options?.signal?.throwIfAborted(); this.owner.write(this.path, bytes, before, 33_554_432);
    });
  }
}

export interface NativeModelStorage {
  readonly credentials: CredentialStore;
  readonly modelsStore: ModelsStore;
  /** Bind to the auth worker's beforeUse hook AND normal resource Reload. No commands or writes. */
  checkExternalChanges(): void;
  /** Host-private raw configuration DATA for the bounded config loader; never publish/log. */
  readModelConfiguration(): string | undefined;
  close(): void;
}
export function openNativeModelStorage(input: NativeModelStorageInput): NativeModelStorage { return openModelStorage(input, false); }
/** DATA-only offline factory: exact v1 + durable offline fence required on every owner read. */
export function openOfflineNativeModelStorage(input: NativeModelStorageInput): NativeModelStorage { return openModelStorage(input, true); }
interface NativeModelStorageInput {
  paths: AppPaths; lock: ProfileLock;
  /** Adopt as AppPaths.nativeModelsCacheFile; never pass paths.modelsFile here. */
  nativeModelsCacheFile: string;
  onExternalChange(id: string): void;
  resolver?: PrivateCredentialResolver;
}
function openModelStorage(input: NativeModelStorageInput, offlineCopy: boolean): NativeModelStorage {
  let owner: Owner | undefined;
  try {
    if (input.nativeModelsCacheFile !== join(input.paths.agentDir, "model-catalogue.v1.json")) throw fail();
    owner = new Owner(input.paths, input.lock, offlineCopy ? "offline-copy" : false);
    const credentials = new FileCredentials(owner, input.resolver ?? createPrivateCredentialResolver(), input.onExternalChange);
    const modelsStore = new FileModels(owner, input.nativeModelsCacheFile);
    const currentOwner = owner;
    return Object.freeze({ credentials, modelsStore, checkExternalChanges: credentials.checkExternalChanges,
      readModelConfiguration: () => {
        try {
          if (input.paths.modelsFile !== join(input.paths.agentDir, "models.json")) throw fail();
          const bytes = currentOwner.read(input.paths.modelsFile, 1_048_576).bytes;
          return bytes && new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch { throw fail(); }
      },
      close: () => currentOwner.close() });
  } catch { owner?.close(); throw fail(); }
}
