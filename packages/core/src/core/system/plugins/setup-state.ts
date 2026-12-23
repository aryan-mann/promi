import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync,
  readSync, renameSync, rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";
import { canonicalPrivateCredentialEndpoint } from "@promi/protocol";

import { writeSettingsFileDurably } from "../../config/settings-file.js";

const nativeMetadataSchema = z.object({
  sourceIdentity: z.string().min(1).max(2000), sourceRevision: z.string().min(1).max(2000),
  schemaDigest: z.string().regex(/^[0-9a-f]{64}$/u), settingsDigest: z.string().regex(/^[0-9a-f]{64}$/u),
  consumer: z.string().min(1).max(4000), endpoint: z.string().max(1000).refine(value => canonicalPrivateCredentialEndpoint(value) === value),
  slot: z.string().min(1).max(2000), managerRevision: z.number().int().nonnegative(),
  configRevision: z.number().int().nonnegative(),
  entryId: z.uuid().optional(), keyRevision: z.number().int().nonnegative().optional(),
}).strict();
export type NativeSetupJournalMetadata = z.infer<typeof nativeMetadataSchema>;
export type NativeSetupPhase = "prepared" | "approved" | "config-published" | "rebound" | "selection-published";
export type PluginSetupRecord = {
  operationId: string;
  phase: "pending" | "needs-attention" | "awaiting-reload" | NativeSetupPhase;
  credentialField?: string;
  /** Metadata only: no settings values, private scopes, callbacks, codes or saved values.
   * Consumer/destination MUST come from the actual prospective source owner, never args. */
  native?: NativeSetupJournalMetadata;
};

const MAX_BYTES = 64 * 1024;
const ERROR = "Plugin setup state is unavailable; explicit recovery is required.";
// Bounded metadata identifiers, including built-in promi: IDs. Never destinations or key refs.
const identifierSchema = z.string().min(1).max(120).regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/u);
const recordSchema = z.object({
  operationId: z.uuid(),
  phase: z.enum(["pending", "needs-attention", "awaiting-reload", "prepared", "approved", "config-published", "rebound", "selection-published"]),
  native: nativeMetadataSchema.optional(),
  credentialField: z.string().min(1).max(120).regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/u).optional(),
}).strict().refine(record => {
  const nativePhase = !["pending", "needs-attention", "awaiting-reload"].includes(record.phase);
  return record.native ? record.phase !== "pending" && record.phase !== "awaiting-reload" : !nativePhase;
});
const documentSchema = z.object({
  version: z.literal(1),
  entries: z.record(identifierSchema, recordSchema).refine(entries => Object.keys(entries).length <= 100),
}).strict();

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function rejectSymlink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error(ERROR);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

/** Non-secret recovery metadata, not a credential binding or model-use authorization.
 * The caller must hold the profile lock and supply a path in its private, trusted directory.
 */
export class PluginSetupStateStore {
  private entries = new Map<string, PluginSetupRecord>();
  private writeFailed = false;
  private epoch = 0;
  /** In-process ABA fence; restart has no retained native scopes. */
  revision(): number { if (this.writeFailed) throw new Error(ERROR); return this.epoch; }

  constructor(private readonly path: string) {
    try {
      rejectSymlink(path);
      let file: number;
      try {
        file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        if (missing(error)) return;
        throw error;
      }
      let contents: string;
      try {
        const stat = fstatSync(file);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(ERROR);
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
          const count = readSync(file, buffer, length, buffer.length - length, null);
          if (count === 0) break;
          length += count;
        }
        if (length > MAX_BYTES) throw new Error(ERROR);
        contents = buffer.subarray(0, length).toString("utf8");
      } finally {
        closeSync(file);
      }
      const document = documentSchema.parse(JSON.parse(contents));
      this.entries = new Map(Object.entries(document.entries));
    } catch {
      throw new Error(ERROR);
    }
  }

  /** Last-known DATA only, including after a poisoned write; never execution authority. */
  snapshot(): ReadonlyMap<string, PluginSetupRecord> {
    return new Map([...this.entries].map(([id, record]) => [id, structuredClone(record)]));
  }

  /** Last-known recovery DATA; use getForAuthority before code/credential publication. */
  get(id: string): PluginSetupRecord | undefined {
    const record = this.entries.get(id);
    return record ? structuredClone(record) : undefined;
  }

  /** A poisoned writer must never look like an absent journal to a native consumer. */
  getForAuthority(id: string): PluginSetupRecord | undefined {
    this.revision();
    return this.get(id);
  }

  set(id: string, record: PluginSetupRecord): void {
    try {
      if (record.native || this.entries.get(id)?.native) throw new Error(ERROR);
      const next = new Map(this.entries);
      next.set(identifierSchema.parse(id), recordSchema.parse(record));
      this.persist(next);
    } catch {
      throw new Error(ERROR);
    }
  }

  delete(id: string, expectedOperationId: string): void {
    if (this.entries.get(id)?.native) throw new Error(ERROR);
    if (this.entries.get(id)?.operationId !== expectedOperationId) return;
    const next = new Map(this.entries);
    next.delete(id);
    this.persist(next);
  }

  /** Host-only compare-and-transition under the real setup lease. This records effects;
   * it does not authorize a Vault grant or claim cross-store atomicity. Native publication
   * must never use unguarded set/delete to advance a reviewed operation. */
  transitionNative(id: string, expected: { operationId: string; phase: NativeSetupPhase },
    phase: NativeSetupPhase | "needs-attention", assertCurrent: () => void): void {
    assertCurrent();
    const old = this.entries.get(id);
    const order: readonly NativeSetupPhase[] = ["prepared", "approved", "config-published", "rebound", "selection-published"];
    if (!old?.native || old.operationId !== expected.operationId || old.phase !== expected.phase
      || (phase !== "needs-attention" && order.indexOf(phase) !== order.indexOf(expected.phase) + 1)) throw new Error(ERROR);
    const next = new Map(this.entries); next.set(id, { ...old, phase });
    this.persist(next, assertCurrent);
  }

  prepareNative(id: string, operationId: string, metadata: NativeSetupJournalMetadata, assertCurrent: () => void): void {
    assertCurrent();
    if (this.entries.has(id)) throw new Error(ERROR);
    const record = recordSchema.parse({ operationId, phase: "prepared", native: metadata });
    const next = new Map(this.entries); next.set(identifierSchema.parse(id), record);
    this.persist(next, assertCurrent);
  }

  /** Startup, under the profile lock and before native.resume(): never re-prompt, bind,
   * infer an interrupted authority, load code or dispatch network. Even selection-published
   * is incomplete until the actual owner has verified and cleared its journal. */
  recoverNativeInterrupted(): void {
    const next = new Map(this.entries); let changed = false;
    for (const [id, record] of next) if (record.native && record.phase !== "needs-attention") {
      next.set(id, { ...record, phase: "needs-attention" }); changed = true;
    }
    if (changed) this.persist(next);
  }

  completeNative(id: string, operationId: string, assertCurrent: () => void): void {
    assertCurrent();
    const record = this.entries.get(id);
    if (!record?.native || record.operationId !== operationId || record.phase !== "selection-published") throw new Error(ERROR);
    const next = new Map(this.entries); next.delete(id); this.persist(next, assertCurrent);
  }

  private persist(next: Map<string, PluginSetupRecord>, assertCurrent?: () => void): void {
    let staging: string | undefined;
    try {
      if (this.writeFailed) throw new Error(ERROR);
      const document = documentSchema.parse({ version: 1, entries: Object.fromEntries(next) });
      const contents = `${JSON.stringify(document, null, 2)}\n`;
      if (Buffer.byteLength(contents) > MAX_BYTES) throw new Error(ERROR);
      rejectSymlink(this.path);
      // A private staging directory avoids the shared writer's predictable .tmp path
      // following a stale symlink or retaining an existing file's permissive mode.
      staging = mkdtempSync(join(dirname(this.path), ".plugin-setup-"));
      const staged = join(staging, "state.json");
      writeSettingsFileDurably(staged, contents);
      rejectSymlink(this.path);
      assertCurrent?.();
      renameSync(staged, this.path);
      const directory = openSync(dirname(this.path), "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
      this.entries = next; this.epoch++;
    } catch {
      // Rename may already have committed. Never retry from possibly stale memory;
      // the owner must stop the operation and reopen/recover under its profile lock.
      this.writeFailed = true;
      throw new Error(ERROR);
    } finally {
      if (staging !== undefined) {
        try { rmSync(staging, { recursive: true, force: true }); } catch { /* Inert staging only. */ }
      }
    }
  }
}
