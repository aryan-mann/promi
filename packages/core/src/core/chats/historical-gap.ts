/** Reviewed gap-candidate adapter + narrow clone source pin/cwd composition. ALL UNRUN.
 * Offline DATA only; deliberately no tool, UI, HTTP route or human authority owner. */
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { ConversationDirectory, type PromiRuntime } from "@promi/runtime";
import { configure, defineDoc, type ConversationId, type Tx } from "@promi/runtime/native";
import { HistoricalGaps, IndexedLegacy, LegacyFence, LegacyImport, legacyDestinationCwdSchema, readLegacyArchive } from "@promi/runtime/history";
import { HistoryImports } from "./history-intent.js";
import { bg, hash, ProductChat, rowIdentity } from "../system/product-tools/state.js";
import { assertSupportedLegacyCustom } from "../../scripts/migration/offline-legacy-custom.js";
import { canonicalDirectory, inside, type CopyReceipt } from "../../scripts/migration/offline-legacy-files.js";
import type { SessionStore } from "./session-store.js";

/** Capture actual SQL source pointer/identity and role tombstones BEFORE any await. */
export function captureHistoricalGapRow(store: SessionStore, publicId: string) {
  const row = store.get(publicId);
  if (!row || row.kind !== "chat" || !row.sessionFile || row.temporary || row.archived) throw new Error("Historical gap source role refused");
  const identity = rowIdentity(row), epoch = store.productRoleEpoch(publicId), pointer = row.sessionFile;
  return Object.freeze({ row, identity, assertCurrent() {
    const actual = store.get(publicId);
    if (!actual || rowIdentity(actual) !== identity || actual.sessionFile !== pointer || store.productRoleEpoch(publicId) !== epoch) throw new Error("Historical gap source role/identity changed");
  } });
}

/** Published SQL pin, NOT source preflight or native admission. Empty pointers are
 * accepted only here; the caller must prove readableHistoricalGap in its native tx.
 * Capture synchronously before any await, retaining the same role/identity/ABA guards. */
function capturePublishedHistoricalGapRow(store: SessionStore, publicId: string) {
  const row = store.get(publicId);
  if (!row || row.surface || row.kind !== "chat" || row.sessionFile !== "" || row.temporary || row.archived) throw new Error("Historical gap published role refused");
  const identity = rowIdentity(row), epoch = store.productRoleEpoch(publicId);
  return Object.freeze({ row, identity, assertCurrent() {
    const actual = store.get(publicId);
    if (!actual || rowIdentity(actual) !== identity || actual.sessionFile !== "" || store.productRoleEpoch(publicId) !== epoch) throw new Error("Historical gap source role/identity changed");
  } });
}

/** Read admission is NOT ready() and grants no mutation or continuation. */
export async function readableHistoricalGap(tx: Tx, conversation: ConversationId, publicId: string, identity: string, sourceSessionFile?: string): Promise<boolean> {
  const fence = await tx.doc(LegacyFence, conversation);
  if (fence.target === null) return false;
  const gaps = await tx.doc(HistoricalGaps, fence.target);
  if (!gaps.hash) return false;
  const imported = await tx.doc(LegacyImport, fence.target);
  const journal = (await tx.doc(HistoryImports)).items.find(i => i.publicId === publicId);
  const mapping = (await tx.doc(ConversationDirectory)).chats.find(i => i.publicId === publicId);
  const state = await tx.doc(ProductChat, conversation);
  if (!gaps.gaps.length || !imported.sealed || imported.hash !== gaps.hash || imported.active !== conversation ||
      !journal || journal.phase !== "reconciled" || journal.hash !== gaps.hash || journal.root !== fence.target || journal.active !== conversation || journal.rowIdentity !== identity || !journal.sourceSessionFile || !journal.source || journal.source === journal.sourceSessionFile || (sourceSessionFile !== undefined && sourceSessionFile !== "" && journal.sourceSessionFile !== sourceSessionFile) ||
      mapping?.id !== conversation || mapping.legacy?.target !== fence.target || mapping.legacy.status !== "ready" || mapping.legacy.hash !== imported.hash || mapping.legacy.bytes !== imported.bytes || mapping.legacy.selected !== imported.selected || journal.bytes !== imported.bytes || journal.selected !== imported.selected || mapping.legacy.destinationCwd !== imported.destinationCwd || journal.destinationCwd !== imported.destinationCwd ||
      state.publicId !== publicId || state.rowIdentity !== identity || state.phase !== "preparing" || !state.legacy) throw new Error("Historical gap view is incomplete or changed");
  return true;
}

/** Parent supplies its owned byte-receipted private archive, never the source profile.
 * Whole-profile pending fence/lifecycle remain with the clone driver. */
export async function importHistoricalGapChat(runtime: PromiRuntime, store: SessionStore, request: {
  publicId: string;
  choice: "preserve-absent-message-parents-read-only";
  archiveRoot: string;
  receipt: CopyReceipt;
  selected?: string | null;
  /** Explicit current product cwd for every imported branch; absent preserves prior behavior. */
  destinationCwd?: string;
  /** Earlier actual source SQL role/ABA pin, retained across every batch/commit. */
  assertSourceCurrent?: () => void;
}) {
  const captured = captureHistoricalGapRow(store, request.publicId), sourceCheck = request.assertSourceCurrent;
  const pin = { ...captured, assertCurrent() { captured.assertCurrent(); sourceCheck?.(); } };
  if (request.choice !== "preserve-absent-message-parents-read-only") throw new Error("Explicit historical gap choice required");
  const receipt = { ...request.receipt }, selected = request.selected, archiveRoot = request.archiveRoot;
  const destinationCwd = request.destinationCwd === undefined ? undefined : legacyDestinationCwdSchema.parse(request.destinationCwd);
  if (destinationCwd !== undefined && (destinationCwd !== pin.row.cwd || await canonicalDirectory(destinationCwd) !== destinationCwd)) throw new Error("Historical gap destination cwd refused");
  const root = await canonicalDirectory(archiveRoot);
  const path = receipt.path;
  if (!isAbsolute(path) || resolve(path) !== path || !inside(root, path) || path === pin.row.sessionFile) throw new Error("Owned archive path required");
  const frozen = await IndexedLegacy.openHistoricalGaps(path, request.choice, {
    selected,
    validate: entry => assertSupportedLegacyCustom([entry]),
    validateEdit: (target, edit) => assertSupportedLegacyCustom([target, edit]),
  });
  try {
    pin.assertCurrent();
    if (frozen.hash !== receipt.sha256 || frozen.bytes.length !== receipt.bytes) throw new Error("Original archive receipt changed");
    const intent = { hash: frozen.hash, bytes: frozen.bytes.length, selected: frozen.selected, ...(destinationCwd === undefined ? {} : { destinationCwd }) };
    const original = await runtime.create(pin.row.id, { cwd: pin.row.cwd, model: null, thinkingLevel: "off" }, hash({ historicalGap: intent, identity: pin.identity }), pin.assertCurrent);
    await runtime.engine.commit(async tx => {
      pin.assertCurrent();
      const directory = await tx.doc(ConversationDirectory);
      const mapping = directory.chats.find(i => i.publicId === pin.row.id);
      if (!mapping || mapping.id !== original.id) throw new Error("Historical gap target changed");
      const journal = await tx.doc(HistoryImports);
      const prior = journal.items.find(i => i.publicId === pin.row.id);
      if (prior) {
        if (prior.root !== original.id || prior.rowIdentity !== pin.identity || prior.source !== path || prior.sourceSessionFile !== pin.row.sessionFile || prior.hash !== intent.hash || prior.bytes !== intent.bytes || prior.selected !== intent.selected || prior.destinationCwd !== destinationCwd) throw new Error("Historical gap intent changed");
      } else journal.items.push({ publicId: pin.row.id, rowIdentity: pin.identity, ...intent, source: path, sourceSessionFile: pin.row.sessionFile, root: original.id, active: null, phase: "importing" });
      if (mapping.legacy && (mapping.legacy.target !== original.id || mapping.legacy.hash !== intent.hash || mapping.legacy.bytes !== intent.bytes || mapping.legacy.selected !== intent.selected || mapping.legacy.destinationCwd !== destinationCwd)) throw new Error("Historical gap directory intent changed");
      if (!mapping.legacy) mapping.legacy = { ...intent, target: original.id, status: "importing" };
    }, bg, { beforeCommit: pin.assertCurrent });
    let active: ConversationId | null = null;
    for (;;) {
      const result = await frozen.importBatch(runtime.engine, original.id, bg, { expected: intent, batchSize: 64, beforeCommit: pin.assertCurrent });
      if (result.sealed) { active = result.active; break; }
    }
    if (active === null) throw new Error("Historical gap has no selected native view");
    const digest = createHash("sha256"); let bytes = 0;
    for await (const chunk of readLegacyArchive(runtime.engine, original.id, bg)) { digest.update(chunk); bytes += chunk.length; }
    if (bytes !== intent.bytes || digest.digest("hex") !== intent.hash) throw new Error("Historical gap native archive mismatch");
    await runtime.engine.commit(async tx => {
      pin.assertCurrent();
      const directory = await tx.doc(ConversationDirectory);
      const mapping = directory.chats.find(i => i.publicId === pin.row.id);
      const journal = (await tx.doc(HistoryImports)).items.find(i => i.publicId === pin.row.id);
      if (!mapping || !mapping.legacy || mapping.legacy.target !== original.id || ![original.id, active].includes(mapping.id) || !journal || journal.root !== original.id || journal.rowIdentity !== pin.identity || journal.hash !== intent.hash || journal.bytes !== intent.bytes || journal.selected !== intent.selected || journal.source !== path || journal.sourceSessionFile !== pin.row.sessionFile || mapping.legacy.hash !== intent.hash || mapping.legacy.bytes !== intent.bytes || mapping.legacy.selected !== intent.selected || journal.destinationCwd !== destinationCwd || mapping.legacy.destinationCwd !== destinationCwd) throw new Error("Historical gap publication changed");
      // Frozen cwd is ORIGINAL archived DATA. Product cwd is the actual remapped
      // target row directory; never install the old absolute execution directory.
      await configure(tx, active!, { cwd: pin.row.cwd });
      const state = await tx.doc(ProductChat, active!);
      if (!["unbound", "preparing"].includes(state.phase)) throw new Error("Historical gap target not inert");
      state.publicId = pin.row.id; state.rowIdentity = pin.identity; state.phase = "preparing"; state.legacy = true;
      mapping.id = active!; mapping.legacy.status = "ready"; // ARCHIVE ready, not product mutation-ready.
      journal.active = active!; journal.phase = "reconciled";
    }, bg, { beforeCommit: pin.assertCurrent });
    // SQL and native storage are NOT one transaction. Only detach the ACTIVE
    // target pointer after sealing, whole native archive verification and genuine
    // publication above. A failed check/patch leaves the driver's pending fence;
    // startup must continue rejecting every nonempty SQL sessionFile unchanged.
    await runtime.engine.commit(async tx => {
      pin.assertCurrent();
      if (!await readableHistoricalGap(tx, active!, pin.row.id, pin.identity, pin.row.sessionFile)) throw new Error("Historical gap publication missing");
    }, bg, { beforeCommit: pin.assertCurrent });
    pin.assertCurrent();
    // No await between the final SQL/source pin and its actual metadata owner.
    // HistoryImports.sourceSessionFile and native archived bytes stay untouched.
    const detached = store.patch(pin.row.id, { sessionFile: "" });
    if (!detached || detached.sessionFile !== "" || rowIdentity(detached) !== pin.identity) throw new Error("Historical gap pointer detachment failed");
    sourceCheck?.();
    return { root: original.id, active, readOnly: true as const, gaps: frozen.historicalGaps.map(g => ({ ...g })) };
  } finally { await frozen.close(); }
}

export const HistoricalFreshStart = defineDoc<{ source: ConversationId | null; sourceHash: string; choice: "explicit-empty-start" | null }>({
  kind: "promi.historical-fresh-start", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ source: null, sourceHash: "", choice: null }), checkpointWhen: () => true,
});

/** Existing explicit offline fresh-start owner. NO new human admission route.
 * NEW row + native conversation, ZERO copied context/model/work. Normal host resource
 * reconciliation still owns preparing -> ready. This function supplies no permission. */
export async function freshHistoricalGapContinuation(runtime: PromiRuntime, store: SessionStore, sourceId: string, targetId: string,
  choice: "explicit-human-start-empty-without-old-context") {
  if (choice !== "explicit-human-start-empty-without-old-context") throw new Error("Explicit human fresh-start choice required");
  const pin = capturePublishedHistoricalGapRow(store, sourceId), target = store.get(targetId);
  if (!target || target.surface || target.id === sourceId || target.kind !== "chat" || target.sessionFile || target.messageCount !== 0 || target.temporary || target.archived) throw new Error("Fresh empty target row required");
  const identity = rowIdentity(target), epoch = store.productRoleEpoch(targetId);
  const check = () => { pin.assertCurrent(); if (!store.get(targetId) || rowIdentity(store.get(targetId)!) !== identity || store.productRoleEpoch(targetId) !== epoch) throw new Error("Fresh target identity changed"); };
  const source = await runtime.conversation(sourceId);
  const id = await runtime.engine.commit(async tx => {
    check();
    if (!await readableHistoricalGap(tx, source.id, sourceId, pin.identity, pin.row.sessionFile)) throw new Error("Source is not a historical gap view");
    const directory = await tx.doc(ConversationDirectory);
    if (directory.chats.some(i => i.publicId === targetId)) throw new Error("Fresh target already exists");
    const fence = await tx.doc(LegacyFence, source.id);
    const gaps = await tx.doc(HistoricalGaps, fence.target!);
    const fresh = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await configure(tx, fresh.id, { cwd: target.cwd, model: null, thinkingLevel: "off" });
    const state = await tx.doc(ProductChat, fresh.id);
    state.publicId = targetId; state.rowIdentity = identity; state.phase = "preparing"; state.legacy = false;
    const provenance = await tx.doc(HistoricalFreshStart, fresh.id);
    provenance.source = source.id; provenance.sourceHash = gaps.hash; provenance.choice = "explicit-empty-start";
    directory.chats.push({ publicId: targetId, id: fresh.id, creation: hash({ freshHistoricalStart: source.id, sourceHash: gaps.hash, identity }) });
    return fresh.id;
  }, bg, { beforeCommit: check });
  return id;
}
