// UNRUN. Owned synthetic fixture only. No provider, network, services or inference.
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LegacySessionWriter as SessionManager } from "./fixtures/legacy-session-writer.js";
import { createModels } from "@promi/runtime/models";
import { openPromiRuntime } from "@promi/runtime/node";
import { HistoricalGaps, IndexedLegacy, freezeLegacy, LegacyMapping, MAX_SOURCE_BYTES, readLegacyArchive, assertLegacySealed } from "@promi/runtime/history";
import { SessionStore } from "../src/core/chats/session-store.js";
import { HistoryImports } from "../src/core/chats/history-intent.js";
import { admitProduct, bg, configureProduct, forkProduct, ProductChat, ready, rowIdentity } from "../src/core/system/product-tools/state.js";
import { NativeChatObservation, productSnapshot } from "../src/core/chats/observation.js";
import { captureHistoricalGapRow, freshHistoricalGapContinuation, HistoricalFreshStart, importHistoricalGapChat, readableHistoricalGap } from "../src/core/chats/historical-gap.js";

const choice = "preserve-absent-message-parents-read-only" as const;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
async function fixture(large = false) {
  const root = await mkdtemp(join(tmpdir(), "promi-owned-history-gap-"));
  const sessions = join(root, "dev-writer"); await mkdir(sessions);
  // GENUINE DEV writer first. All positive records/IDs/parents originate here.
  const writer = SessionManager.create(root, sessions);
  const earlier = writer.appendMessage({ role: "user", content: "Owned earlier segment", timestamp: 1 });
  const absent = writer.appendMessage({ role: "user", content: "Deliberately removed ancestor", timestamp: 2 });
  const child = writer.appendMessage({ role: "user", content: [
    { type: "text", text: "Owned surviving image turn" },
    { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
  ], timestamp: 3 });
  const edited = writer.appendContextEdit(child, { content: [
    { type: "text", text: "Owned edited image turn" },
    { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
  ] });
  writer.branch(absent);
  const alternate = writer.appendMessage({ role: "user", content: "Owned alternate branch", timestamp: 4 });
  // Genuine writer-produced archive DATA makes the optional test >64MiB without
  // oversized lines, transcript truncation or hand-authored positive JSONL records.
  if (large) for (let n = 0; n < 75; n++) writer.appendCustomEntry("owned.synthetic.padding", { value: "p".repeat(950_000), n });
  const source = writer.getSessionFile()!;
  const healthy = await readFile(source);
  // Only NOW damage the owned writer-produced fixture. Preserve every other byte.
  const original = Buffer.from(healthy.toString("utf8").split(/(?<=\n)/).filter(line => {
    const entry = line.trim() ? JSON.parse(line) : undefined;
    return entry?.id !== absent;
  }).join(""));
  await writeFile(source, original);
  const archiveRoot = join(root, "private-archive"); await mkdir(archiveRoot);
  const archived = join(archiveRoot, "original.jsonl"); await writeFile(archived, original, { mode: 0o600 });
  const store = SessionStore.load(join(root, "product.sqlite"), undefined, { offlineMetadataOnly: true });
  store.upsert({ id: "owned-gap-chat", title: "Owned damaged fixture", kind: "chat", sessionFile: source, cwd: root, createdAt: 1, updatedAt: 4, messageCount: 4 });
  const opened = await openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "native.lock") }, {
    models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "owned-gap-test", reason: "No execution" }),
  });
  let nativeClosed = false;
  const request = { publicId: "owned-gap-chat", choice, archiveRoot, receipt: { path: archived, bytes: original.length, sha256: sha(original) }, selected: edited };
  return { root, source, archived, original, healthy, store, opened, request, earlier, absent, child, edited, alternate,
    async closeNative() { if (!nativeClosed) { nativeClosed = true; await opened.close(); } },
    async close() { if (!nativeClosed) await opened.close(); store.close(); await rm(root, { recursive: true, force: true }); } };
}

describe("explicit historical-gap slice (UNRUN)", () => {
  it("strict APIs still refuse; old branch/context semantics stop at the absent parent", async () => {
    const f = await fixture();
    try {
      await expect(freezeLegacy(f.source)).rejects.toThrow();
      await expect(IndexedLegacy.open(f.source)).rejects.toThrow("Orphan/forward parent");
      expect(await readFile(f.source)).toEqual(f.original);
      const indexed = await IndexedLegacy.openHistoricalGaps(f.archived, choice, { selected: f.edited });
      try {
        expect(indexed.historicalGaps).toEqual([{ child: f.child, missingParent: f.absent }, { child: f.alternate, missingParent: f.absent }]);
        expect(indexed.entries.findId(f.child)?.parentId).toBe(f.absent);
        expect(indexed.entries.findId(f.absent)).toBeUndefined();
        expect(indexed.hash).toBe(sha(f.original));
      } finally { await indexed.close(); }
    } finally { await f.close(); }
  });

  it("archives original bytes; creates genuine detached native roots; reads actual compiled product view without readiness", async () => {
    const f = await fixture();
    try {
      const { runtime } = f.opened;
      const result = await importHistoricalGapChat(runtime, f.store, f.request);
      const chunks: Buffer[] = [];
      for await (const chunk of readLegacyArchive(runtime.engine, result.root, bg)) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(f.original);
      expect(sha(Buffer.concat(chunks))).toBe(f.request.receipt.sha256);
      expect(await readFile(f.source)).toEqual(f.original);
      expect(await readFile(f.archived)).toEqual(f.original);
      const facts = await runtime.engine.snapshot(HistoricalGaps, result.root, bg);
      expect(facts?.hash).toBe(sha(f.original)); expect(facts?.gaps).toHaveLength(2);
      const early = await runtime.engine.snapshot(LegacyMapping, result.root, `id:${f.earlier}`, bg);
      const child = await runtime.engine.snapshot(LegacyMapping, result.root, `id:${f.child}`, bg);
      const alt = await runtime.engine.snapshot(LegacyMapping, result.root, `id:${f.alternate}`, bg);
      expect(early?.conversation).not.toBe(child?.conversation);
      expect(child?.conversation).not.toBe(alt?.conversation);
      expect((await runtime.engine.commit(tx => tx.conversation(child!.conversation!), bg))?.parent).toBeFalsy();
      expect((await runtime.engine.snapshot(LegacyMapping, result.root, `id:${f.absent}`, bg))?.entry ?? null).toBeNull();
      const row = f.store.get(f.request.publicId)!;
      expect(row.sessionFile).toBe("");
      const journal = (await runtime.engine.snapshot(HistoryImports, bg))!.items.find(i => i.publicId === row.id)!;
      expect(journal.sourceSessionFile).toBe(f.source);
      expect(journal.source).toBe(f.archived);
      expect(journal.phase).toBe("reconciled");
      expect(() => captureHistoricalGapRow(f.store, row.id)).toThrow("role refused");
      expect(await runtime.engine.commit(tx => readableHistoricalGap(tx, result.active!, row.id, rowIdentity(row), ""), bg)).toBe(true);
      expect(await runtime.engine.commit(tx => readableHistoricalGap(tx, result.active!, row.id, rowIdentity(row), f.source), bg)).toBe(true);
      await expect(runtime.engine.commit(tx => readableHistoricalGap(tx, result.active!, row.id, rowIdentity(row), f.archived), bg)).rejects.toThrow("incomplete or changed");
      await expect(runtime.engine.commit(tx => readableHistoricalGap(tx, result.active!, row.id, "wrong-identity", ""), bg)).rejects.toThrow("incomplete or changed");
      const conversation = await runtime.conversation(row.id);
      const watch = await conversation.watch(bg, { min: 80, max: 160 });
      const snapshot = productSnapshot(watch.value, row, 1, true);
      expect(snapshot.name).toContain("Historical gap — read only");
      expect(snapshot.pendingWork).toEqual([]);
      expect(JSON.stringify(snapshot.transcript)).toContain("image/png");
      const denied = async () => { throw new Error("Mutation command must not be invoked"); };
      const observation = new NativeChatObservation(row.id, watch, () => row, { submit: denied, steer: denied, stop: denied, configure: denied }, true);
      try {
        expect(() => observation.submitMessage({ text: "No continuation", images: [] })).toThrow("read-only");
        expect(() => observation.setModel({ provider: "no-provider", id: "no-model" })).toThrow("read-only");
      } finally { await observation.dispose(); }
      await expect(runtime.engine.commit(tx => ready(tx, conversation.id, row.id, rowIdentity(row)), bg)).rejects.toThrow("read-only");
      await expect(runtime.engine.commit(tx => assertLegacySealed(tx, conversation.id), bg)).rejects.toThrow("read-only");
      await expect(admitProduct(runtime, conversation, row.id, rowIdentity(row), { type: "input", content: "Denied", requestId: "denied" })).rejects.toThrow();
      await expect(configureProduct(runtime, row.id, rowIdentity(row), { thinkingLevel: "off" }, () => {})).rejects.toThrow();
      await expect(forkProduct(runtime, row.id, rowIdentity(row), { publicId: "ordinary-fork", rowIdentity: "not-a-grant", creation: "0".repeat(64) })).rejects.toThrow();
      await expect(runtime.configure(row.id, { thinkingLevel: "off" })).rejects.toThrow("read-only");
      expect((await runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
      expect((await runtime.engine.snapshot(ProductChat, conversation.id, bg))?.phase).toBe("preparing");
      await f.closeNative();
      const reopened = await openPromiRuntime({ databaseFile: join(f.root, "native.sqlite"), lockDirectory: join(f.root, "native.lock") }, { models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "reopen-no-execution", reason: "No execution" }) });
      try {
        const digest = createHash("sha256"); let bytes = 0;
        for await (const chunk of readLegacyArchive(reopened.runtime.engine, result.root, bg)) { digest.update(chunk); bytes += chunk.length; }
        expect(bytes).toBe(f.original.length); expect(digest.digest("hex")).toBe(sha(f.original));
        expect(await reopened.runtime.engine.commit(tx => readableHistoricalGap(tx, result.active!, row.id, rowIdentity(row), row.sessionFile), bg)).toBe(true);
        await expect(reopened.runtime.engine.commit(tx => assertLegacySealed(tx, result.active!), bg)).rejects.toThrow("read-only");
        expect((await reopened.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
      } finally { await reopened.close(); }
    } finally { await f.close(); }
  });

  it("guards actual source role, identity and SQL ABA, not just equal final row values", async () => {
    const f = await fixture();
    try {
      const pin = captureHistoricalGapRow(f.store, f.request.publicId);
      f.store.patch(f.request.publicId, { archived: true });
      f.store.patch(f.request.publicId, { archived: false });
      expect(() => pin.assertCurrent()).toThrow("changed");
      const other = captureHistoricalGapRow(f.store, f.request.publicId);
      f.store.upsert({ ...other.row, createdAt: other.row.createdAt + 1 });
      expect(() => other.assertCurrent()).toThrow("changed");
      f.store.upsert({ id: "owned-profile", title: "Not a chat source", kind: "profile", sessionFile: f.source, cwd: f.root, createdAt: 1, updatedAt: 1 });
      expect(() => captureHistoricalGapRow(f.store, "owned-profile")).toThrow("role refused");
      await expect(importHistoricalGapChat(f.opened.runtime, f.store, { ...f.request, receipt: { ...f.request.receipt, sha256: "0".repeat(64) } })).rejects.toThrow("receipt changed");
      expect(f.store.get(f.request.publicId)!.sessionFile).toBe(f.source); // failed receipt never detaches SQL
      expect(await readFile(f.source)).toEqual(f.original);
      expect((await f.opened.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
    } finally { await f.close(); }
  });

  it("refuses a source path replacement with identical bytes after the descriptor was captured", async () => {
    const f = await fixture();
    try {
      const indexed = await IndexedLegacy.openHistoricalGaps(f.archived, choice);
      try {
        const target = await f.opened.runtime.create("owned-identity-target");
        const replacement = join(f.root, "replacement.jsonl");
        await writeFile(replacement, f.original);
        await rename(replacement, f.archived);
        await expect(indexed.importBatch(f.opened.runtime.engine, target.id, bg)).rejects.toThrow("descriptor changed");
        expect((await f.opened.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
      } finally { await indexed.close(); }
    } finally { await f.close(); }
  });

  it("an explicit human fresh start creates EMPTY native context, without unfencing the old chat", async () => {
    const f = await fixture();
    try {
      const { runtime } = f.opened;
      const result = await importHistoricalGapChat(runtime, f.store, f.request);
      f.store.upsert({ id: "owned-fresh-chat", title: "Human reviewed empty start", kind: "chat", sessionFile: "", cwd: f.root, createdAt: 10, updatedAt: 10, messageCount: 0 });
      const id = await freshHistoricalGapContinuation(runtime, f.store, f.request.publicId, "owned-fresh-chat", "explicit-human-start-empty-without-old-context");
      const fresh = await runtime.engine.conversation(id, bg);
      expect((await fresh!.context(bg)).messages).toEqual([]);
      expect((await fresh!.agent(bg)).model).toBeUndefined(); // genuine configure(model:null) unsets the optional SDK field
      expect((await runtime.engine.snapshot(ProductChat, id, bg))?.phase).toBe("preparing");
      expect((await runtime.engine.snapshot(HistoricalFreshStart, id, bg))?.source).toBe(result.active);
      await expect(runtime.engine.commit(tx => ready(tx, id, "owned-fresh-chat", rowIdentity(f.store.get("owned-fresh-chat")!)), bg)).rejects.toThrow("not ready");
      await expect(runtime.engine.commit(tx => assertLegacySealed(tx, result.active!), bg)).rejects.toThrow("read-only");
      expect((await runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
    } finally { await f.close(); }
  });

  it("empty active SQL alone cannot authorize historical fresh start", async () => {
    const f = await fixture();
    try {
      const { runtime } = f.opened;
      // Deliberately insufficient SQL metadata, no import, archive, mapping or fence.
      f.store.patch(f.request.publicId, { sessionFile: "" });
      const source = await runtime.create(f.request.publicId, { cwd: f.root, model: null, thinkingLevel: "off" });
      f.store.upsert({ id: "owned-unproven-fresh", title: "Empty fixture", kind: "chat", sessionFile: "", cwd: f.root, createdAt: 10, updatedAt: 10, messageCount: 0 });
      await expect(freshHistoricalGapContinuation(runtime, f.store, f.request.publicId, "owned-unproven-fresh", "explicit-human-start-empty-without-old-context")).rejects.toThrow("Source is not a historical gap view");
      expect(await runtime.engine.commit(tx => readableHistoricalGap(tx, source.id, f.request.publicId, rowIdentity(f.store.get(f.request.publicId)!), ""), bg)).toBe(false);
      expect((await runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
      expect(await readFile(f.source)).toEqual(f.original);
    } finally { await f.close(); }
  });

  it("never mistakes forward parents, duplicate IDs, parentSession or header IDs for absent ancestors", async () => {
    const f = await fixture();
    try {
      const healthy = f.healthy.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
      const cases = [
        healthy.map(e => e.id === f.child ? { ...e, parentId: f.alternate } : e),
        [...healthy, healthy[1]],
        healthy.map((e, n) => n === 0 ? { ...e, parentSession: "unrelated-file-not-followed" } : e),
        healthy.map(e => e.id === f.child ? { ...e, parentId: healthy[0].id } : e),
      ];
      for (const data of cases) {
        const negative = join(f.root, "negative.jsonl"); await writeFile(negative, data.map(e => JSON.stringify(e)).join("\n") + "\n");
        await expect(IndexedLegacy.openHistoricalGaps(negative, choice)).rejects.toThrow();
      }
    } finally { await f.close(); }
  });

  it("uses the same bounded indexed recovery and whole native archive above 64MiB", async () => {
    const f = await fixture(true);
    try {
      expect(f.original.length).toBeGreaterThan(MAX_SOURCE_BYTES);
      await expect(freezeLegacy(f.archived)).rejects.toThrow();
      await expect(IndexedLegacy.open(f.archived)).rejects.toThrow("Orphan/forward parent");
      const result = await importHistoricalGapChat(f.opened.runtime, f.store, f.request);
      const digest = createHash("sha256"); let bytes = 0;
      for await (const chunk of readLegacyArchive(f.opened.runtime.engine, result.root, bg)) { bytes += chunk.length; digest.update(chunk); }
      expect(bytes).toBe(f.original.length); expect(digest.digest("hex")).toBe(sha(f.original));
      expect(sha(await readFile(f.archived))).toBe(sha(f.original));
      expect((await f.opened.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toEqual([]);
    } finally { await f.close(); }
  }, 240_000);
});
