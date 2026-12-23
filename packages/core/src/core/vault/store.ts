import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  parseVaultReference, vaultKeySchema, vaultReferenceSchema, vaultDescriptionSchema, vaultKeyHintsSchema, vaultKeyHostsSchema,
  type VaultEntryMetadata, type VaultKeyList, type VaultStatus,
} from "@promi/protocol";

import { WorkerVaultCodec, type VaultCodec } from "./codec.js";
import { VaultError, safeError, type VaultErrorCode } from "./errors.js";
import { readPrivateFile, writePrivateFile } from "./private-file.js";
import { parseVaultEnvelope as envelope, parseVaultEnvelopeValue, type VaultEnvelope as Envelope } from "./envelope.js";
export { parseVaultEnvelope } from "./envelope.js";

export { VaultError } from "./errors.js";
export type { VaultErrorCode } from "./errors.js";
export type { VaultCodec } from "./codec.js";

const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const MAX_BINDINGS = 1000;
const ENROLLMENT_MS = 60_000;
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
const uuid = z.string().uuid();
const passwordInput = z.string().min(1).max(1024);
const setupPassword = z.string().min(12).max(1024);
const identityInput = z.string().min(1).max(512);
const valueInput = z.string().min(1).max(32768);
const consumerInput = z.string().min(1).max(300);
const hardwareInput = z.string().min(1).max(16384);
const keyCapsuleSchema = z.object({ version: z.literal(1), vaultId: uuid, identity: identityInput }).strict();
const entrySchema = z.object({ id: uuid, key: vaultKeySchema, value: valueInput, description: vaultDescriptionSchema.default(""), hints: vaultKeyHintsSchema.default([]), hosts: vaultKeyHostsSchema.default([]), updatedAt: integer }).strict();
const bindingSchema = z.object({ consumer: consumerInput, reference: vaultReferenceSchema, entryId: uuid, label: z.string().min(1).max(2048).optional() }).strict();
const payloadSchema = z.object({
  version: z.literal(1), vaultId: uuid, revision: integer, epoch: integer,
  entries: z.array(entrySchema).max(MAX_ENTRIES),
  bindings: z.array(bindingSchema).max(MAX_BINDINGS),
  hardware: z.object({ capsule: hardwareInput, credentialId: z.string().max(2048).optional() }).strict().optional(),
}).strict().superRefine((data, context) => {
  if (new Set(data.entries.map((e) => e.id)).size !== data.entries.length
    || new Set(data.entries.map((e) => e.key)).size !== data.entries.length
    || new Set(data.bindings.map((b) => JSON.stringify([b.consumer, b.reference]))).size !== data.bindings.length) {
    context.addIssue({ code: "custom", message: "CORRUPT" });
  }
  // Dangling UUIDs are intentional tombstones. A name must never reconnect them automatically.
  for (const binding of data.bindings) {
    const entry = data.entries.find((e) => e.id === binding.entryId);
    if (entry && parseVaultReference(binding.reference) !== entry.key) {
      context.addIssue({ code: "custom", message: "CORRUPT" });
    }
  }
});

type Payload = z.infer<typeof payloadSchema>;
type Entry = z.infer<typeof entrySchema>;
type Session = { identity: string; data: Payload; expiresAt: number };
type Lease = { id: string; vaultId: string; revision: number; epoch: number; expiresAt: number };
type Operation = { generation: number; signal?: AbortSignal };

/** Host-only authority. Keep this and all secret-taking callbacks inside trusted Core. */
export interface VaultBoundUse {
  /** One independent source-only borrow, while this original authorized use is live. */
  borrowSourceProof(): import("./private-publication-proof.js").PrivateSourceProof;
  readonly signal: AbortSignal;
  /** Synchronous local fence; never renews the session. */
  assertCurrent(): void;
  /** Refresh ciphertext through the storage queue, then assert the captured authority. */
  assertFresh(): Promise<void>;
  /** No getter: only a trusted closure may use the captured secret. Does not hold the writer queue. */
  withSecret<T>(use: (value: string) => T | Promise<T>): Promise<T>;
  /** The key's allowed hosts when this use was acquired. Any Vault change ends the use. */
  readonly hosts: readonly string[];
  dispose(): void;
}

/** Host-only cancellation. Never transport this as a JSON input field. */
export interface VaultOperationOptions { signal?: AbortSignal }
/** Private host save authority; never accepted from a serialized request. */
export interface VaultKeyWriteOptions extends VaultOperationOptions { assertCurrent?: () => void }
export interface VaultBindingOptions extends VaultOperationOptions {
  /** Current metadata identity selected by the person; prevents delete/recreate ABA. */
  expectedEntryId?: string;
  /** Host-only invocation/source fence, checked again immediately before ciphertext publication. */
  assertCurrent?: () => void;
  /** Revoke this source-owned slot across destinations in the same atomic binding commit. */
  replacePrefix?: string;
  /** Non-secret host-derived display name, stored encrypted with the binding. */
  label?: string;
}

export interface VaultBindingSetOptions extends VaultOperationOptions {
  expectedEntryId: string;
  assertCurrent?: () => void;
}

export interface CredentialVaultOptions {
  /** Absolute, symlink-free path under an existing owner-only directory. Parent owns the profile lock. */
  path: string;
  now?: () => number;
  sessionMs?: number;
  /** No-argument invalidation signal only. Listener failures never enter diagnostics or abort storage. */
  onChange?: () => void;
  /** For isolated units only; never inject from transport or configuration. */
  codec?: VaultCodec;
}

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new VaultError("INVALID_INPUT");
  return parsed.data;
}
function json(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new VaultError("CORRUPT"); }
}

function metadata(entry: Entry, data: Payload): VaultEntryMetadata {
  return { id: entry.id, key: entry.key, description: entry.description, hints: [...entry.hints], hosts: [...entry.hosts], updatedAt: entry.updatedAt,
    usedBy: [...new Set(data.bindings.filter((b) => b.entryId === entry.id).map((b) => b.label ?? b.consumer))].sort() };
}

// Coordinates multiple owners of the same lexical path within this process. Cross-process ownership
// remains the host's existing profile lock; this is not a replacement filesystem lock protocol.
const paths = new Map<string, Promise<void>>();

export class CredentialVault {
  private readonly path: string;
  private readonly now: () => number;
  private readonly sessionMs: number;
  private readonly codec: VaultCodec;
  private readonly onChange: (() => void) | undefined;
  private initialized: Promise<void> | undefined;
  private loaded = false;
  private raw: string | undefined;
  private file: Envelope | undefined;
  private session: Session | undefined;
  private lease: Lease | undefined;
  private epoch = 0;
  private generation = 0;
  private closed = false;
  private timer: NodeJS.Timeout | undefined;
  private queued = 0;
  private notificationPending = false;
  private faulted = false;
  private readonly boundUses = new Set<AbortController>();

  private abortBoundUses(): void {
    const uses = [...this.boundUses];
    this.boundUses.clear();
    for (const use of uses) use.abort();
  }

  constructor(options: CredentialVaultOptions) {
    this.path = options.path;
    this.now = options.now ?? Date.now;
    this.onChange = options.onChange;
    this.sessionMs = options.sessionMs ?? 5 * 60_000;
    if (!Number.isSafeInteger(this.sessionMs) || this.sessionMs < 1 || this.sessionMs > 24 * 60 * 60_000) {
      throw new VaultError("INVALID_INPUT");
    }
    this.codec = options.codec ?? new WorkerVaultCodec();
  }

  private time(): number {
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - 24 * 60 * 60_000) {
      throw new VaultError("INVALID_INPUT");
    }
    return now;
  }
  private notify(): void {
    if (!this.onChange || this.notificationPending) return;
    this.notificationPending = true;
    queueMicrotask(() => {
      this.notificationPending = false;
      try { void Promise.resolve(this.onChange?.()).catch(() => undefined); }
      catch { /* Never leak a listener diagnostic. */ }
    });
  }
  private invalidate(): void {
    this.epoch += 1;
    this.generation += 1;
    this.abortBoundUses();
    this.session = undefined;
    this.lease = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.notify();
  }
  private failClosed(code: VaultErrorCode): void {
    if (!["CORRUPT", "UNSUPPORTED_VERSION", "UNSAFE_PATH", "IO", "CRYPTO", "LIMIT_EXCEEDED"].includes(code)) return;
    if (!this.faulted || this.session || this.lease) {
      this.faulted = true;
      this.invalidate();
    }
  }
  private expire(): void {
    if (this.session && this.time() >= this.session.expiresAt) this.invalidate();
    if (this.lease && this.time() >= this.lease.expiresAt) this.lease = undefined;
  }
  private guard(operation: Operation): void {
    if (this.closed) throw new VaultError("CLOSED");
    this.expire();
    if (operation.generation !== this.generation) throw new VaultError("STALE_EPOCH");
    if (operation.signal?.aborted) throw new VaultError("ABORTED");
  }
  private touch(session: Session): void {
    session.expiresAt = this.time() + this.sessionMs;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.expire();
      if (this.session) this.armRemaining();
    }, this.sessionMs);
    this.timer.unref();
  }
  private armRemaining(): void {
    if (!this.session) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.expire();
      if (this.session) this.armRemaining();
    }, Math.max(1, this.session.expiresAt - this.time()));
    this.timer.unref();
  }
  private active(generation: Operation, renew = true): Session {
    this.guard(generation);
    const session = this.session;
    if (!session) throw new VaultError("LOCKED");
    if (renew) this.touch(session);
    this.guard(generation);
    return session;
  }
  private requireFile(): Envelope {
    if (!this.file) throw new VaultError("NOT_CONFIGURED");
    return this.file;
  }
  private revision(expected: number): void {
    input(integer, expected);
    if (expected !== this.requireFile().revision) throw new VaultError("STALE_REVISION");
  }
  private expectedEpoch(expected: number): void {
    input(integer, expected);
    if (expected !== this.epoch) throw new VaultError("STALE_EPOCH");
  }
  /** Native subclass checks mandatory primary admission on every disk observation. */
  protected assertFileAdmission(_vaultId: string | undefined): void {}

  private async initialize(): Promise<void> {
    this.initialized ??= (async () => {
      const raw = await readPrivateFile(this.path);
      const file = raw === undefined ? undefined : envelope(raw);
      this.assertFileAdmission(file?.vaultId);
      this.raw = raw;
      this.file = file;
      this.epoch = Math.max(this.epoch, file?.epoch ?? 0);
      this.loaded = true;
      this.notify();
    })();
    await this.initialized;
  }
  private async refresh(): Promise<void> {
    const raw = await readPrivateFile(this.path);
    const file = raw === undefined ? undefined : envelope(raw);
    this.assertFileAdmission(file?.vaultId);
    if (raw === this.raw) { this.faulted = false; return; }
    this.invalidate();
    this.raw = raw;
    this.file = file;
    this.faulted = false;
    this.epoch = Math.max(this.epoch, file?.epoch ?? 0);
    this.notify();
    throw new VaultError("STALE_REVISION");
  }
  private run<T>(work: (generation: Operation) => Promise<T>, options?: VaultOperationOptions): Promise<T> {
    if (this.closed) return Promise.reject(new VaultError("CLOSED"));
    if (options?.signal?.aborted) return Promise.reject(new VaultError("ABORTED"));
    if (this.queued >= 64) return Promise.reject(new VaultError("LIMIT_EXCEEDED"));
    const generation: Operation = { generation: this.generation, signal: options?.signal };
    this.queued += 1;
    const previous = paths.get(this.path) ?? Promise.resolve();
    const result = previous.then(async () => {
      try {
        this.guard(generation);
        await this.initialize();
        this.guard(generation);
        await this.refresh();
        this.guard(generation);
        const result = await work(generation);
        this.guard(generation);
        return result;
      } catch (error) {
        const safe = safeError(error, "IO");
        this.failClosed(safe.code);
        throw safe;
      } finally { this.queued -= 1; }
    });
    const tail = result.then(() => undefined, () => undefined);
    paths.set(this.path, tail);
    void tail.then(() => { if (paths.get(this.path) === tail) paths.delete(this.path); });
    return result;
  }
  private snapshot(): VaultStatus {
    return { state: !this.file ? "not-configured" : this.session ? "unlocked" : "locked",
      ...(this.file ? { vaultId: this.file.vaultId } : {}), revision: this.file?.revision ?? 0,
      epoch: this.epoch, ...(this.session ? { expiresAt: this.session.expiresAt } : {}),
      hardwareEnrolled: this.file?.hardwareCapsule !== undefined };
  }

  async status(): Promise<VaultStatus> {
    // Disk reads/publication share the writer queue: an old inode cannot roll back a local commit.
    const read = () => this.run(async () => this.snapshot());
    try { return await read(); }
    catch (error) {
      // Expiry/lock can invalidate a queued read. Status carries no decrypted entry data, so
      // retry once against the new epoch rather than returning a stale unlocked UI snapshot.
      if (error instanceof VaultError && error.code === "STALE_EPOCH") return read();
      throw error;
    }
  }

  /** Invalidation is synchronous, including while a worker KDF or an atomic write is pending. */
  lock(): Promise<VaultStatus> {
    if (this.closed) return Promise.reject(new VaultError("CLOSED"));
    this.invalidate();
    // Do not wait behind a KDF or writer to acknowledge this synchronous revocation.
    return this.loaded ? Promise.resolve(this.snapshot()) : this.status();
  }

  private async crypto<T>(operation: () => Promise<T>, code: VaultErrorCode = "CRYPTO"): Promise<T> {
    try { return await operation(); } catch { throw new VaultError(code); }
  }
  private async identityFromPassword(password: string, file: Envelope): Promise<string> {
    const text = await this.crypto(() => this.codec.openWithPassword(password, file.keyCapsule), "INVALID_PASSWORD");
    const parsed = keyCapsuleSchema.safeParse(json(text));
    if (!parsed.success || parsed.data.vaultId !== file.vaultId) throw new VaultError("CORRUPT");
    return parsed.data.identity;
  }
  private async dataFromIdentity(identity: string, file: Envelope, code: VaultErrorCode): Promise<Payload> {
    const text = await this.crypto(() => this.codec.openWithIdentity(identity, file.dataCapsule), code);
    if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new VaultError("LIMIT_EXCEEDED");
    const parsed = payloadSchema.safeParse(json(text));
    if (!parsed.success || parsed.data.vaultId !== file.vaultId || parsed.data.revision !== file.revision
      || parsed.data.epoch !== file.epoch || parsed.data.hardware?.capsule !== file.hardwareCapsule) {
      throw new VaultError("CORRUPT");
    }
    return parsed.data;
  }
  private install(identity: string, data: Payload): void {
    this.session = { identity, data, expiresAt: 0 };
    this.touch(this.session);
    this.notify();
  }
  private async commit(
    generation: Operation, identity: string, data: Payload, keyCapsule: string,
    rotate = false, extraGuard: () => void = () => undefined,
  ): Promise<void> {
    this.guard(generation);
    extraGuard();
    const parsed = payloadSchema.safeParse(data);
    if (!parsed.success) throw new VaultError("LIMIT_EXCEEDED");
    const text = JSON.stringify(parsed.data);
    if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new VaultError("LIMIT_EXCEEDED");
    const encrypted = await this.crypto(() => this.codec.sealWithIdentity(identity, text));
    this.guard(generation);
    extraGuard();
    const next: Envelope = { version: 1, vaultId: data.vaultId, revision: data.revision, epoch: data.epoch,
      keyCapsule, dataCapsule: encrypted, ...(data.hardware ? { hardwareCapsule: data.hardware.capsule } : {}) };
    parseVaultEnvelopeValue(next, "LIMIT_EXCEEDED");
    const raw = JSON.stringify(next);
    await writePrivateFile(this.path, raw, this.raw, () => { this.guard(generation); extraGuard(); this.assertFileAdmission(this.file?.vaultId); }, () => {
      if (rotate) {
        this.invalidate();
        generation.generation = this.generation;
      }
      // Publication is the revocation point, including unrelated metadata/binding commits.
      this.abortBoundUses();
      this.raw = raw;
      this.file = next;
      this.install(identity, parsed.data);
    });
    // A lock during asynchronous temp-file cleanup cannot publish new session state.
    this.guard(generation);
  }

  /** Host-only conversion primitive. No source session, lease, identity or hardware is ever
   * installed. Only the genuine fixed-path Owner may publish this result under its fence.
   * Password arguments must come from host-private human entry, never model tools/forms.
   */
  sealArchivedPassword(
    sourceText: string, sourcePassword: string, destinationPassword: string,
    options: VaultKeyWriteOptions,
  ): Promise<{ vaultId: string; ciphertext: string }> {
    const assertCurrent = () => {
      try { options.assertCurrent?.(); } catch { throw new VaultError("ABORTED"); }
    };
    return this.run(async operation => {
      assertCurrent();
      if (this.file) throw new VaultError("ALREADY_CONFIGURED");
      input(passwordInput, sourcePassword); input(setupPassword, destinationPassword);
      if (Buffer.byteLength(sourceText) > 16 * 1024 * 1024) throw new VaultError("LIMIT_EXCEEDED");
      const source = envelope(sourceText);
      const oldIdentity = await this.identityFromPassword(sourcePassword, source);
      this.guard(operation); assertCurrent();
      const authenticated = await this.dataFromIdentity(oldIdentity, source, "CORRUPT");
      this.guard(operation); assertCurrent();
      const identity = await this.crypto(() => this.codec.generateIdentity());
      this.guard(operation); assertCurrent();
      const vaultId = randomUUID();
      if (identity === oldIdentity || vaultId === source.vaultId) throw new VaultError("CRYPTO");
      // Explicit construction, not a spread: no old grants, hardware, counters or identity.
      const data: Payload = { version: 1, vaultId, revision: 0, epoch: 0,
        entries: authenticated.entries, bindings: [] };
      const text = JSON.stringify(payloadSchema.parse(data));
      if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new VaultError("LIMIT_EXCEEDED");
      const keyCapsule = await this.crypto(() => this.codec.sealWithPassword(destinationPassword,
        JSON.stringify({ version: 1, vaultId, identity })));
      this.guard(operation); assertCurrent();
      const dataCapsule = await this.crypto(() => this.codec.sealWithIdentity(identity, text));
      this.guard(operation); assertCurrent();
      const next = parseVaultEnvelopeValue({ version: 1, vaultId, revision: 0, epoch: 0, keyCapsule, dataCapsule }, "IO");
      // Authenticate the newly sealed envelope using the SAME real parsers/worker before
      // returning ciphertext. This is not a digest-based or structurally inferred proof.
      const verifiedIdentity = await this.identityFromPassword(destinationPassword, next);
      this.guard(operation); assertCurrent();
      const verified = await this.dataFromIdentity(verifiedIdentity, next, "CORRUPT");
      this.guard(operation); assertCurrent();
      if (verifiedIdentity !== identity || verified.bindings.length || verified.hardware) throw new VaultError("CORRUPT");
      return { vaultId, ciphertext: JSON.stringify(next) };
    }, options);
  }


  setup(password: string, options?: VaultOperationOptions): Promise<VaultStatus> {
    return this.run(async (generation) => {
      input(setupPassword, password);
      if (this.file) throw new VaultError("ALREADY_CONFIGURED");
      const identity = await this.crypto(() => this.codec.generateIdentity());
      this.guard(generation);
      const vaultId = randomUUID();
      const key = await this.crypto(() => this.codec.sealWithPassword(password, JSON.stringify({ version: 1, vaultId, identity })));
      this.guard(generation);
      const data: Payload = { version: 1, vaultId, revision: 0, epoch: this.epoch, entries: [], bindings: [] };
      await this.commit(generation, identity, data, key);
      return this.snapshot();
    }, options);
  }

  unlockWithPassword(password: string, expectedEpoch: number, options?: VaultOperationOptions): Promise<VaultStatus> {
    return this.run(async (generation) => {
      input(passwordInput, password);
      this.expectedEpoch(expectedEpoch);
      const file = this.requireFile();
      const identity = await this.identityFromPassword(password, file);
      this.guard(generation);
      const data = await this.dataFromIdentity(identity, file, "CORRUPT");
      this.guard(generation);
      await this.refresh();
      this.guard(generation);
      this.expectedEpoch(expectedEpoch);
      this.install(identity, data);
      this.guard(generation);
      return this.snapshot();
    }, options);
  }

  unlockWithIdentity(identity: string, expectedEpoch: number, options?: VaultOperationOptions): Promise<VaultStatus> {
    return this.run(async (generation) => {
      input(identityInput, identity);
      this.expectedEpoch(expectedEpoch);
      const data = await this.dataFromIdentity(identity, this.requireFile(), "INVALID_IDENTITY");
      this.guard(generation);
      await this.refresh();
      this.guard(generation);
      this.expectedEpoch(expectedEpoch);
      this.install(identity, data);
      this.guard(generation);
      return this.snapshot();
    }, options);
  }

  list(): Promise<VaultKeyList> {
    return this.run(async (generation) => {
      const { data } = this.active(generation, false);
      return { revision: data.revision, entries: data.entries.map((entry) => metadata(entry, data)) };
    });
  }
  private next(data: Payload): Payload {
    if (data.revision >= Number.MAX_SAFE_INTEGER - 2) throw new VaultError("LIMIT_EXCEEDED");
    return { ...structuredClone(data), revision: data.revision + 1, epoch: this.epoch };
  }

  create(request: { key: string; value: string; description?: string; hints?: string[]; hosts?: string[]; expectedRevision: number }, options?: VaultKeyWriteOptions): Promise<VaultEntryMetadata> {
    const assertCurrent = options?.assertCurrent;
    const guardScope = () => { try { assertCurrent?.(); } catch { throw new VaultError("ABORTED"); } };
    request = { ...request, ...(request.hints ? { hints: [...request.hints] } : {}), ...(request.hosts ? { hosts: [...request.hosts] } : {}) };
    return this.run(async (generation) => {
      guardScope();
      input(vaultKeySchema, request.key); input(valueInput, request.value);
      const description = input(vaultDescriptionSchema, request.description ?? "");
      const hints = input(vaultKeyHintsSchema, request.hints ?? []);
      const hosts = [...new Set(input(vaultKeyHostsSchema, request.hosts ?? []))];
      const session = this.active(generation);
      this.revision(request.expectedRevision);
      if (session.data.entries.some((entry) => entry.key === request.key)) throw new VaultError("ALREADY_EXISTS");
      if (session.data.entries.length >= MAX_ENTRIES) throw new VaultError("LIMIT_EXCEEDED");
      const data = this.next(session.data);
      const entry = { id: randomUUID(), key: request.key, value: request.value, description, hints, hosts, updatedAt: this.time() };
      data.entries.push(entry);
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
      return metadata(entry, data);
    }, options);
  }

  replace(id: string, request: { value: string; expectedRevision: number }, options?: VaultKeyWriteOptions): Promise<VaultEntryMetadata> {
    const assertCurrent = options?.assertCurrent;
    const guardScope = () => { try { assertCurrent?.(); } catch { throw new VaultError("ABORTED"); } };
    request = { ...request };
    return this.run(async (generation) => {
      guardScope();
      input(uuid, id); input(valueInput, request.value);
      const session = this.active(generation);
      this.revision(request.expectedRevision);
      const data = this.next(session.data);
      const entry = data.entries.find((entry) => entry.id === id);
      if (!entry) throw new VaultError("NOT_FOUND");
      entry.value = request.value;
      entry.updatedAt = this.time();
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
      return metadata(entry, data);
    }, options);
  }

  remove(id: string, request: { expectedRevision: number }, options?: VaultOperationOptions): Promise<void> {
    request = { ...request };
    return this.run(async (generation) => {
      input(uuid, id);
      const session = this.active(generation);
      this.revision(request.expectedRevision);
      if (!session.data.entries.some((entry) => entry.id === id)) throw new VaultError("NOT_FOUND");
      const data = this.next(session.data);
      data.entries = data.entries.filter((entry) => entry.id !== id);
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
    }, options);
  }

  bind(consumer: string, reference: string, expectedRevision: number, options?: VaultBindingOptions): Promise<void> {
    const prefix = options?.replacePrefix;
    const label = options?.label;
    const expectedEntryId = options?.expectedEntryId;
    const assertCurrent = options?.assertCurrent;
    const guardScope = () => {
      try { assertCurrent?.(); } catch { throw new VaultError("ABORTED"); }
    };
    return this.run(async (generation) => {
      guardScope();
      input(consumerInput, consumer); input(vaultReferenceSchema, reference);
      if (label !== undefined) input(z.string().min(1).max(2048), label);
      if (expectedEntryId !== undefined) input(uuid, expectedEntryId);
      if (prefix !== undefined) {
        input(consumerInput, prefix);
        if (!consumer.startsWith(prefix)) throw new VaultError("INVALID_INPUT");
      }
      const session = this.active(generation);
      this.revision(expectedRevision);
      const key = parseVaultReference(reference);
      const entry = session.data.entries.find((entry) => entry.key === key);
      if (!entry) throw new VaultError("NOT_FOUND");
      if (expectedEntryId !== undefined && entry.id !== expectedEntryId) throw new VaultError("STALE_REVISION");
      const data = this.next(session.data);
      // A newly approved slot selects one current reference, never a growing set of old keys.
      data.bindings = data.bindings.filter((binding) => prefix !== undefined
        ? !binding.consumer.startsWith(prefix) : binding.consumer !== consumer || binding.reference === reference);
      const binding = data.bindings.find((binding) => binding.consumer === consumer && binding.reference === reference);
      if (binding) {
        binding.entryId = entry.id; // Explicit host approval can replace a tombstoned binding.
        if (label !== undefined) binding.label = label;
      } else {
        if (data.bindings.length >= MAX_BINDINGS) throw new VaultError("LIMIT_EXCEEDED");
        data.bindings.push({ consumer, reference, entryId: entry.id, ...(label === undefined ? {} : { label }) });
      }
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
    }, options);
  }

  /** Host-only atomic approval of one selected UUID for a bounded set of exact destinations. */
  bindAll(
    prefix: string, consumers: readonly { consumer: string; label?: string }[], reference: string,
    expectedRevision: number, options: VaultBindingSetOptions,
  ): Promise<void> {
    const selected = consumers.map(item => ({ ...item }));
    const expectedEntryId = options.expectedEntryId;
    const assertCurrent = options.assertCurrent;
    const guardScope = () => {
      try { assertCurrent?.(); } catch { throw new VaultError("ABORTED"); }
    };
    return this.run(async operation => {
      guardScope();
      input(consumerInput, prefix); input(vaultReferenceSchema, reference); input(uuid, expectedEntryId);
      if (!selected.length || selected.length > MAX_BINDINGS
        || new Set(selected.map(item => item.consumer)).size !== selected.length) throw new VaultError("INVALID_INPUT");
      for (const item of selected) {
        input(consumerInput, item.consumer);
        if (!item.consumer.startsWith(prefix)) throw new VaultError("INVALID_INPUT");
        if (item.label !== undefined) input(z.string().min(1).max(2048), item.label);
      }
      const session = this.active(operation);
      this.revision(expectedRevision);
      const entry = session.data.entries.find(item => item.key === parseVaultReference(reference));
      if (!entry) throw new VaultError("NOT_FOUND");
      if (entry.id !== expectedEntryId) throw new VaultError("STALE_REVISION");
      const data = this.next(session.data);
      data.bindings = data.bindings.filter(binding => !binding.consumer.startsWith(prefix));
      if (data.bindings.length + selected.length > MAX_BINDINGS) throw new VaultError("LIMIT_EXCEEDED");
      for (const item of selected) data.bindings.push({ ...item, reference, entryId: entry.id });
      await this.commit(operation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
    }, options);
  }

  /** Omitting `hosts` keeps the key's current hosts. */
  updateMetadata(id: string, request: { description: string; hints: string[]; hosts?: string[]; expectedRevision: number }, options?: VaultOperationOptions): Promise<VaultEntryMetadata> {
    request = { ...request, hints: [...request.hints], ...(request.hosts ? { hosts: [...request.hosts] } : {}) };
    return this.run(async (generation) => {
      input(uuid, id);
      const description = input(vaultDescriptionSchema, request.description);
      const hints = input(vaultKeyHintsSchema, request.hints);
      const hosts = request.hosts === undefined ? undefined : [...new Set(input(vaultKeyHostsSchema, request.hosts))];
      const session = this.active(generation);
      this.revision(request.expectedRevision);
      const data = this.next(session.data);
      const entry = data.entries.find((entry) => entry.id === id);
      if (!entry) throw new VaultError("NOT_FOUND");
      entry.description = description;
      entry.hints = hints;
      if (hosts) entry.hosts = hosts;
      entry.updatedAt = this.time();
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
      return metadata(entry, data);
    }, options);
  }

  /** Revoke approvals, not compatibility hints. */
  revokeUses(id: string, expectedRevision: number, options?: VaultOperationOptions): Promise<void> {
    return this.run(async (generation) => {
      input(uuid, id);
      const session = this.active(generation);
      this.revision(expectedRevision);
      if (!session.data.entries.some((entry) => entry.id === id)) throw new VaultError("NOT_FOUND");
      if (!session.data.bindings.some((binding) => binding.entryId === id)) return;
      const data = this.next(session.data);
      data.bindings = data.bindings.filter((binding) => binding.entryId !== id);
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
    }, options);
  }

  /** Passive metadata check: never releases values or renews the unlocked lease. */
  checkBinding(consumer: string, reference: string): Promise<"ready" | "locked" | "approval-required" | "not-configured"> {
    const check = () => this.run(async (generation) => {
      input(consumerInput, consumer); input(vaultReferenceSchema, reference);
      if (!this.file) return "not-configured" as const;
      if (!this.session) return "locked" as const;
      const { data } = this.active(generation, false);
      const binding = data.bindings.find((binding) => binding.consumer === consumer && binding.reference === reference);
      const entry = binding && data.entries.find((entry) => entry.id === binding.entryId);
      return entry?.key === parseVaultReference(reference) ? "ready" as const : "approval-required" as const;
    });
    return check().catch((error: unknown) => {
      if (error instanceof VaultError && error.code === "STALE_EPOCH") return check();
      throw error;
    });
  }

  /** Host-only revocation of one source-owned slot, across destination fingerprints. */
  unbind(prefix: string, expectedRevision: number, options?: VaultOperationOptions): Promise<void> {
    return this.run(async (generation) => {
      input(consumerInput, prefix);
      const session = this.active(generation);
      this.revision(expectedRevision);
      if (!session.data.bindings.some((binding) => binding.consumer.startsWith(prefix))) return;
      const data = this.next(session.data);
      data.bindings = data.bindings.filter((binding) => !binding.consumer.startsWith(prefix));
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
    }, options);
  }

  /** Mint once per host operation; never pass this authority to wire/config/plugin input. */
  acquireBoundUse(consumer: string, reference: string, options?: VaultOperationOptions): Promise<VaultBoundUse> {
    let capability: VaultBoundUse | undefined;
    return this.run(async (operation) => {
      input(consumerInput, consumer); input(vaultReferenceSchema, reference);
      const session = this.active(operation);
      const binding = session.data.bindings.find(b => b.consumer === consumer && b.reference === reference);
      const entry = binding && session.data.entries.find(e => e.id === binding.entryId);
      if (!entry || entry.key !== parseVaultReference(reference)) throw new VaultError("UNBOUND");
      capability = this.makeBoundUse(operation, consumer, reference, session.data.vaultId,
        session.data.revision, entry.id, options?.signal, Object.freeze([...entry.hosts]));
      return capability;
    }, options).catch(error => { capability?.dispose(); throw error; });
  }

  // Separate lexical environment: retained capabilities capture IDs/fences, NEVER decrypted entries/sessions.
  private makeBoundUse(
    operation: Operation, consumer: string, reference: string, vaultId: string,
    revision: number, entryId: string, source: AbortSignal | undefined, hosts: readonly string[] = Object.freeze([]),
  ): VaultBoundUse {
    if (this.boundUses.size >= 64) throw new VaultError("LIMIT_EXCEEDED");
    const controller = new AbortController();
    const dispose = () => {
      this.boundUses.delete(controller);
      source?.removeEventListener("abort", dispose);
      controller.abort();
    };
    const assertCurrent = () => {
      this.guard(operation);
      if (controller.signal.aborted) throw new VaultError("ABORTED");
      const current = this.active(operation, false).data;
      if (current.vaultId !== vaultId || current.revision !== revision
        || current.bindings.find(b => b.consumer === consumer && b.reference === reference)?.entryId !== entryId
        || !current.entries.some(e => e.id === entryId)) {
        dispose();
        throw new VaultError("STALE_REVISION");
      }
    };
    const assertFresh = async () => {
      assertCurrent();
      try { await this.run(async () => { assertCurrent(); }); }
      catch (error) { dispose(); throw error; }
      assertCurrent();
    };
    let borrowed = false;
    const borrowSourceProof = () => {
      assertCurrent();
      if (borrowed) throw new VaultError("ABORTED");
      borrowed = true;
      // Copy the ORIGINAL generation, not the mutable operation or its I/O signal.
      return this.makeBoundSourceProof(operation.generation, consumer, reference, vaultId, revision, entryId);
    };
    try {
      this.boundUses.add(controller);
      source?.addEventListener("abort", dispose, { once: true });
      // Store-driven revocation also releases the source listener.
      controller.signal.addEventListener("abort", () => {
        this.boundUses.delete(controller);
        source?.removeEventListener("abort", dispose);
      }, { once: true });
      assertCurrent();
      return Object.freeze({
        signal: controller.signal, assertCurrent, assertFresh, dispose, borrowSourceProof, hosts,
        withSecret: async <T>(use: (value: string) => T | Promise<T>): Promise<T> => {
          await assertFresh();
          try {
            assertCurrent();
            // Resolve only for this invocation; no entry/session in the capability environment.
            // No await separates the checked lookup from invoking the trusted callback.
            const result = await use(this.active(operation, false).data.entries.find(e => e.id === entryId)!.value);
            await assertFresh();
            return result;
          } catch (error) {
            if (error instanceof VaultError) throw error;
            throw new VaultError("USE_FAILED");
          }
        },
      });
    } catch (error) { dispose(); throw error; }
  }

  /** Separate lexical environment: original nonsecret IDs/fences + actual source owner ONLY.
   * No use object, I/O signal, entry, session, secret callback or unlock renewal. */
  private makeBoundSourceProof(generation: number, consumer: string, reference: string, vaultId: string,
    revision: number, entryId: string): import("./private-publication-proof.js").PrivateSourceProof {
    if (this.boundUses.size >= 64) throw new VaultError("LIMIT_EXCEEDED");
    const operation: Operation = { generation };
    const controller = new AbortController();
    const dispose = () => { this.boundUses.delete(controller); controller.abort(); };
    const assertCurrent = () => {
      try {
        if (controller.signal.aborted) throw new VaultError("ABORTED");
        const data = this.active(operation, false).data;
        if (data.vaultId !== vaultId || data.revision !== revision
          || data.bindings.find(b => b.consumer === consumer && b.reference === reference)?.entryId !== entryId
          || !data.entries.some(e => e.id === entryId && e.key === parseVaultReference(reference))) {
          throw new VaultError("STALE_REVISION");
        }
      } catch (error) { dispose(); throw error; }
    };
    this.boundUses.add(controller);
    controller.signal.addEventListener("abort", () => this.boundUses.delete(controller), { once: true });
    assertCurrent();
    return Object.freeze({ signal: controller.signal, assertCurrent, dispose,
      assertFresh: async () => {
        try { assertCurrent(); await this.run(async () => { assertCurrent(); }); assertCurrent(); }
        catch (error) { dispose(); throw error; }
      } });
  }

  /** Trusted host/plugin closure only. Never expose this as an HTTP/model read-value operation. */
  async withBoundValue<T>(consumer: string, reference: string, use: (value: string) => Promise<T>): Promise<T> {
    const released = await this.run(async (generation) => {
      input(consumerInput, consumer); input(vaultReferenceSchema, reference);
      const session = this.active(generation);
      const revision = this.requireFile().revision;
      const binding = session.data.bindings.find((b) => b.consumer === consumer && b.reference === reference);
      const entry = binding && session.data.entries.find((e) => e.id === binding.entryId);
      if (!entry || entry.key !== parseVaultReference(reference)) throw new VaultError("UNBOUND");
      this.guard(generation);
      if (this.session !== session || session.data.revision !== revision || this.requireFile().revision !== revision) {
        throw new VaultError("STALE_REVISION");
      }
      // Invoke immediately after checks, without an intervening await or holding the writer queue
      // until plugin I/O completes. An already-started external effect cannot be revoked by lock().
      let result: Promise<T>;
      try { result = Promise.resolve(use(entry.value)); }
      catch { throw new VaultError("USE_FAILED"); }
      // Attach a rejection handler now, even if lock closes the scope before the caller awaits it.
      const safeResult = result.catch(() => { throw new VaultError("USE_FAILED"); });
      void safeResult.catch(() => undefined);
      return { result: safeResult, generation, revision, entryId: entry.id };
    });
    const result = await released.result;
    // Conservative per-use authority fence: any private mutation invalidates an old
    // result, even if a later reapproval makes the same name/consumer ready again.
    // A queued read also notices an external owner's changed ciphertext.
    await this.run(async (generation) => {
      this.guard(released.generation);
      const { data } = this.active(generation, false);
      this.revision(released.revision);
      const binding = data.bindings.find(b => b.consumer === consumer && b.reference === reference);
      if (binding?.entryId !== released.entryId) throw new VaultError("UNBOUND");
    });
    this.guard(released.generation);
    this.revision(released.revision);
    return result;
  }

  prepareHardwareEnrollment(password: string, expectedEpoch: number, options?: VaultOperationOptions): Promise<{ enrollmentId: string; identity: string; vaultId: string; epoch: number }> {
    return this.run(async (generation) => {
      input(passwordInput, password);
      this.expectedEpoch(expectedEpoch);
      const session = this.active(generation);
      const file = this.requireFile();
      this.lease = undefined;
      const identity = await this.identityFromPassword(password, file);
      this.guard(generation);
      const data = await this.dataFromIdentity(identity, file, "CORRUPT");
      this.guard(generation);
      await this.refresh();
      this.guard(generation);
      this.expectedEpoch(expectedEpoch);
      if (identity !== session.identity || data.revision !== session.data.revision) throw new VaultError("CORRUPT");
      const id = randomUUID();
      this.lease = { id, vaultId: file.vaultId, revision: file.revision, epoch: this.epoch, expiresAt: this.time() + ENROLLMENT_MS };
      return { enrollmentId: id, identity, vaultId: file.vaultId, epoch: this.epoch };
    }, options);
  }

  finishHardwareEnrollment(request: { enrollmentId: string; capsule: string; credentialId?: string; expectedEpoch: number }, options?: VaultOperationOptions): Promise<VaultStatus> {
    request = { ...request };
    return this.run(async (generation) => {
      this.expectedEpoch(request.expectedEpoch);
      const session = this.active(generation);
      const lease = this.lease;
      this.lease = undefined; // Consume even on invalid ciphertext, stale revision, or worker failure.
      input(uuid, request.enrollmentId); input(hardwareInput, request.capsule);
      if (request.credentialId !== undefined) input(z.string().max(2048), request.credentialId);
      if (!lease || lease.id !== request.enrollmentId || lease.epoch !== this.epoch
        || lease.vaultId !== this.requireFile().vaultId || this.time() >= lease.expiresAt) throw new VaultError("ENROLLMENT_EXPIRED");
      this.revision(lease.revision);
      await this.crypto(() => this.codec.validateHardwareCapsule(request.capsule), "INVALID_INPUT");
      this.guard(generation);
      this.expectedEpoch(request.expectedEpoch);
      if (this.time() >= lease.expiresAt) throw new VaultError("ENROLLMENT_EXPIRED");
      const data = this.next(session.data);
      data.hardware = { capsule: request.capsule, ...(request.credentialId === undefined ? {} : { credentialId: request.credentialId }) };
      await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, () => {
        this.expectedEpoch(request.expectedEpoch);
        if (this.time() >= lease.expiresAt) throw new VaultError("ENROLLMENT_EXPIRED");
      });
      return this.snapshot();
    }, options);
  }

  hardwareCapsule(): Promise<{ capsule: string; vaultId: string; epoch: number }> {
    return this.run(async (generation) => {
      const file = this.requireFile();
      const capsule = file.hardwareCapsule;
      if (!capsule) throw new VaultError("NOT_FOUND");
      await this.crypto(() => this.codec.validateHardwareCapsule(capsule), "CORRUPT");
      this.guard(generation);
      return { capsule, vaultId: file.vaultId, epoch: this.epoch };
    });
  }

  /** Optional private-host extension: reauth, new master identity, and hardware invalidation. */
  changePassword(currentPassword: string, newPassword: string, expectedRevision: number, options?: VaultOperationOptions): Promise<VaultStatus> {
    return this.run(async (generation) => {
      input(passwordInput, currentPassword); input(setupPassword, newPassword);
      const session = this.active(generation);
      this.revision(expectedRevision);
      const oldIdentity = await this.identityFromPassword(currentPassword, this.requireFile());
      this.guard(generation);
      if (oldIdentity !== session.identity) throw new VaultError("CORRUPT");
      const identity = await this.crypto(() => this.codec.generateIdentity());
      this.guard(generation);
      const key = await this.crypto(() => this.codec.sealWithPassword(newPassword, JSON.stringify({ version: 1, vaultId: session.data.vaultId, identity })));
      this.guard(generation);
      const data = this.next(session.data);
      data.epoch = this.epoch + 1;
      delete data.hardware;
      await this.commit(generation, identity, data, key, true);
      return this.snapshot();
    }, options);
  }

  close(): void {
    if (this.closed) return;
    this.invalidate();
    this.closed = true;
    try { this.codec.close(); } catch { /* Never emit shutdown diagnostics containing private material. */ }
  }
}
