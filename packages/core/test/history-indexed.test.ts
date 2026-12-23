// UNRUN. Genuine old writer is TEST ONLY. No createAgentSession/provider/tool work.
import { createHash } from "node:crypto";
import { mkdtemp, open, rm, stat, appendFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LegacySessionWriter as SessionManager } from "./fixtures/legacy-session-writer.js";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@promi/runtime/models";
import { Harness, createRegistry, context as nativeContext, type ConversationId } from "@promi/runtime/native";
import { openNodeSqliteStorage } from "@promi/runtime/node";
const context = nativeContext.BACKGROUND_CONTEXT;
import { expect, it } from "vitest";
import { IndexedLegacy, parseIndexedJSON, MAX_INDEXED_RECORD_BYTES } from "../../runtime/src/history-indexed";
import { freezeLegacy, importLegacyBatch, LegacyImport, LegacyMapping, assertLegacySealed, readLegacyArchive } from "../../runtime/src/history";

async function harness(path: string) {
  return Harness.open(await openNodeSqliteStorage(path), { models: createModels(), registry: createRegistry() }, context);
}
function writerFixture(root: string, large: boolean) {
  const writer = SessionManager.create(root, root);
  const rootId = writer.appendMessage({ role: "user", content: "root question", timestamp: 1 });
  writer.appendMessage({ ...fauxAssistantMessage("saved answer"), timestamp: 2 }); // flush real old writer
  if (large) for (let i = 0; i < 72; i++) writer.appendMessage({ role: "user", content: `padding-${i}:` + "x".repeat(1024 * 1024), timestamp: i + 3 });
  const image = writer.appendMessage({ role: "user", content: [{ type: "text", text: "retained image" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }], timestamp: 90 });
  const answer = writer.appendMessage({ ...fauxAssistantMessage("original small answer"), timestamp: 91 });
  writer.appendContextEdit(answer, { content: "first edit" });
  writer.appendCompaction("first checkpoint", image, 123);
  writer.appendContextEdit(answer, { content: "last edit" });
  const selected = writer.appendCompaction("second checkpoint", image, 234);
  writer.branch(rootId);
  const alternate = writer.appendMessage({ role: "user", content: "other branch only", timestamp: 99 });
  const source = writer.getSessionFile();
  if (!source) throw new Error("Writer failed to flush");
  return { source, selected, alternate, answer, image };
}
async function verifyArchive(h: Harness, target: ConversationId, source: string) {
  const fd = await open(source, "r"), hash = createHash("sha256"); let offset = 0;
  try {
    for await (const chunk of readLegacyArchive(h, target, context)) {
      const expected = Buffer.alloc(chunk.length); let got = 0;
      while (got < expected.length) { const r = await fd.read(expected, got, expected.length - got, offset + got); if (!r.bytesRead) throw new Error("Short source"); got += r.bytesRead; }
      expect(chunk.equals(expected)).toBe(true); hash.update(chunk); offset += chunk.length;
    }
    expect(offset).toBe((await fd.stat()).size);
    expect(hash.digest("hex")).toBe((await h.snapshot(LegacyImport, target, context))!.hash);
  } finally { await fd.close(); }
}

it("imports a genuine 72+MiB writer tree, rebuilds index across archive/record crashes, seals exact bytes and selected context", async () => {
  const dir = await mkdtemp(join(tmpdir(), "promi-large-history-test-"));
  const fixture = writerFixture(dir, true), sqlite = join(dir, "native.sqlite");
  let h = await harness(sqlite), indexed: IndexedLegacy | undefined;
  try {
    expect((await stat(fixture.source)).size).toBeGreaterThan(70 * 1024 * 1024);
    expect((await stat(fixture.source)).size).toBeLessThan(96 * 1024 * 1024);
    await expect(freezeLegacy(fixture.source)).rejects.toThrow();
    const target = (await h.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
    await expect(importLegacyBatch(h, target, fixture.source, context)).rejects.toThrow();
    indexed = await IndexedLegacy.open(fixture.source, { selected: fixture.selected });
    const expected = { hash: indexed.hash, bytes: indexed.bytes.length, selected: indexed.selected };
    await indexed.importBatch(h, target, context, { batchSize: 256, expected }); // claim
    await indexed.importBatch(h, target, context, { batchSize: 1, expected }); // partial archive
    const partial = (await h.snapshot(LegacyImport, target, context))!;
    expect(partial.offset).toBeGreaterThan(0); expect(partial.offset).toBeLessThan(expected.bytes);
    await expect(h.commit(tx => assertLegacySealed(tx, target), context)).rejects.toThrow("fenced");
    await indexed.close(); indexed = undefined; await h.close(context); h = await harness(sqlite);
    indexed = await IndexedLegacy.open(fixture.source, { selected: fixture.selected });
    while ((await h.snapshot(LegacyImport, target, context))!.next < 3) await indexed.importBatch(h, target, context, { batchSize: 256, expected });
    const checkpoint = await h.snapshot(LegacyImport, target, context);
    await indexed.close(); indexed = undefined; await h.close(context); h = await harness(sqlite);
    indexed = await IndexedLegacy.open(fixture.source, { selected: fixture.selected });
    expect(await h.snapshot(LegacyImport, target, context)).toEqual(checkpoint);
    let active: ConversationId | null = null;
    for (;;) { const r = await indexed.importBatch(h, target, context, { batchSize: 256, expected }); if (r.sealed) { active = r.active; break; } }
    if (!active) throw new Error("Missing seal");
    await h.commit(tx => assertLegacySealed(tx, active!), context);
    await verifyArchive(h, target, fixture.source);
    const messages = (await (await h.conversation(active, context))!.context(context)).messages;
    const serialized = JSON.stringify(messages);
    expect(serialized).toContain("second checkpoint"); expect(serialized).toContain("last edit");
    expect(serialized).toContain("iVBORw0KGgo=");
    for (const absent of ["first checkpoint", "original small answer", "first edit", "padding-", "other branch only"]) expect(serialized).not.toContain(absent);
    const alternate = (await h.snapshot(LegacyMapping, target, `id:${fixture.alternate}`, context))!;
    expect(alternate.conversation).not.toBe(active);
    expect(JSON.stringify((await (await h.conversation(alternate.conversation!, context))!.context(context)).messages)).toContain("other branch only");
    const sealed = await h.snapshot(LegacyImport, target, context);
    expect((await indexed.importBatch(h, target, context, { expected })).active).toBe(active);
    expect(await h.snapshot(LegacyImport, target, context)).toEqual(sealed);
    expect((await h.commit(tx => tx.scanTasks({}, 1), context)).items).toEqual([]);
    expect(h.wake().active).toBe(false);
  } finally { await indexed?.close(); await h.close(context); await rm(dir, { recursive: true, force: true }); }
}, 300_000);

it("matches buffered native context for every small writer branch, including edits and compactions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "promi-indexed-parity-"));
  const fixture = writerFixture(dir, false), h = await harness(join(dir, "native.sqlite"));
  try {
    const frozen = await freezeLegacy(fixture.source);
    for (const selected of [fixture.selected, fixture.alternate, fixture.image, null]) {
      const index = await IndexedLegacy.open(fixture.source, { selected });
      try {
        const a = (await h.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
        const b = (await h.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
        let aa: ConversationId | null = null, bb: ConversationId | null = null;
        for (;;) { const r = await index.importBatch(h, a, context); if (r.sealed) { aa = r.active; break; } }
        for (;;) { const r = await importLegacyBatch(h, b, fixture.source, context, { selected }); if (r.sealed) { bb = r.active; break; } }
        expect((await (await h.conversation(aa!, context))!.context(context)).messages).toEqual((await (await h.conversation(bb!, context))!.context(context)).messages);
        expect((await h.snapshot(LegacyImport, a, context))!.next).toBe(frozen.entries.length);
      } finally { await index.close(); }
    }
  } finally { await h.close(context); await rm(dir, { recursive: true, force: true }); }
}, 120_000);

it("refuses changed bytes/identity, cancellation, unsupported rows and native mutations without checkpoint progress", async () => {
  const dir = await mkdtemp(join(tmpdir(), "promi-indexed-refusal-"));
  const fixture = writerFixture(dir, false), h = await harness(join(dir, "native.sqlite"));
  const index = await IndexedLegacy.open(fixture.source, { selected: fixture.selected });
  try {
    const target = (await h.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
    const identity = { hash: index.hash, bytes: index.bytes.length, selected: index.selected };
    await expect(index.importBatch(h, target, context, { expected: { ...identity, selected: null } })).rejects.toThrow("immutable intent");
    await index.importBatch(h, target, context, { expected: identity });
    const before = await h.snapshot(LegacyImport, target, context);
    const cancelled = new AbortController(); cancelled.abort();
    await expect(index.importBatch(h, target, { ...context, abortSignal: cancelled.signal })).rejects.toThrow();
    expect(await h.snapshot(LegacyImport, target, context)).toEqual(before);
    await appendFile(fixture.source, "\n");
    await expect(index.importBatch(h, target, context)).rejects.toThrow("descriptor changed");
    expect(await h.snapshot(LegacyImport, target, context)).toEqual(before);
    // Fresh immutable source, different target: unexpected native archive writes fail idle fence.
    const second = writerFixture(dir, false), other = await IndexedLegacy.open(second.source);
    try {
      const dest = (await h.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      await other.importBatch(h, dest, context);
      const state = (await h.snapshot(LegacyImport, dest, context))!;
      await h.commit(tx => tx.appendEntry(state.archive!, { kind: "test.unexpected" }), context);
      await expect(other.importBatch(h, dest, context)).rejects.toThrow("conflict");
      expect(await h.snapshot(LegacyImport, dest, context)).toEqual(state);
    } finally { await other.close(); }
    const bad = join(dir, "bad.jsonl");
    const prefix = JSON.stringify({ type: "session", version: 3, id: "test", timestamp: new Date(0).toISOString(), cwd: dir }) + "\n";
    await writeFile(bad, prefix + JSON.stringify({ type: "unknown-record", id: "bad", parentId: null, timestamp: new Date(0).toISOString() }));
    await expect(IndexedLegacy.open(bad)).rejects.toThrow();
    await writeFile(bad, prefix + " ".repeat(MAX_INDEXED_RECORD_BYTES + 1));
    await expect(IndexedLegacy.open(bad)).rejects.toThrow("record byte limit");
    expect(() => parseIndexedJSON(Buffer.from("[".repeat(65) + "0" + "]".repeat(65)))).toThrow("depth limit");
    expect(() => parseIndexedJSON(Buffer.from('"{[}"'))).not.toThrow();
  } finally { await index.close(); await h.close(context); await rm(dir, { recursive: true, force: true }); }
}, 120_000);
