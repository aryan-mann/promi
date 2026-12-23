/** UNRUN synthetic SQLite fixtures. Install at packages/runtime/test/history-destination-cwd.test.ts. */
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";
import { openPromiRuntime } from "../src/node";
import { AgentDoc, type Cursor } from "../src/native";
import { freezeLegacy, importLegacyBatch, IndexedLegacy, LegacyImport, LegacyMapping, readLegacyArchive, type LegacySourceIdentity } from "../src/history";

const headerCwd = "/synthetic-external-provenance/does-not-exist";
const stamp = "2020-01-01T00:00:00.000Z";
const shape = [["a", null], ["b", "a"], ["c", "a"], ["d", null], ["e", "d"]] as const;
async function fixture(selected: string | null = "a") {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-destination-cwd-"));
  const source = join(root, "source.jsonl");
  const bytes = Buffer.from([
    { type: "session", version: 3, id: "synthetic", cwd: headerCwd, timestamp: stamp },
    ...shape.map(([id, parentId]) => ({ type: "message", id, parentId, timestamp: stamp, message: { role: "user", content: id, timestamp: 1 } })),
  ].map(item => ` ${JSON.stringify(item)} `).join("\r\n\r\n"));
  await writeFile(source, bytes, { mode: 0o600 });
  const frozen = await freezeLegacy(source, selected);
  const intent: LegacySourceIdentity = { hash: frozen.hash, bytes: bytes.length, selected, destinationCwd: root };
  const open = () => openPromiRuntime({ databaseFile: join(root, "native.sqlite"), lockDirectory: join(root, "lock") }, {
    models: createModels(), extensions: [], policy: async () => ({ kind: "deny", revision: "synthetic-no-tools" }),
  });
  let opened = await open();
  return { root, source, bytes, frozen, intent,
    get runtime() { return opened.runtime; },
    async reopen() { await opened.close(); opened = await open(); },
    async close() { await opened.close(); await rm(root, { recursive: true, force: true }); },
  };
}

describe("genuine typed destination import context", () => {
  for (const selected of ["a", "c", "e", null]) it(`preserves external header bytes, all rewindable branch contexts, selection=${selected}`, async () => {
    const f = await fixture(selected);
    try {
      const original = await f.runtime.create("history");
      await f.runtime.beginLegacyImport("history", f.intent);
      await f.runtime.advanceLegacyImport("history", f.source, 1);
      await f.reopen();
      expect(await f.runtime.beginLegacyImport("history", f.intent)).toBe(original.id);
      for (;;) { if ((await f.runtime.advanceLegacyImport("history", f.source, 1)).sealed) break; }
      expect(f.frozen.cwd).toBe(headerCwd);
      const raw: Buffer[] = [];
      for await (const chunk of readLegacyArchive(f.runtime.engine, original.id, bg)) raw.push(Buffer.from(chunk));
      expect(Buffer.concat(raw)).toEqual(f.bytes);
      expect((await freezeLegacy(f.source, selected)).cwd).toBe(headerCwd);
      expect((await f.runtime.engine.snapshot(LegacyImport, original.id, bg))?.destinationCwd).toBe(f.root);
      // Native rewind/asOf and a real native fork at EVERY original record,
      // including the branch point before the selected tip. No patch to mappings.
      for (const [id] of shape) {
        const map = await f.runtime.engine.snapshot(LegacyMapping, original.id, `id:${id}`, bg);
        if (!map || map.conversation === null || map.entry === null) throw new Error("Missing genuine mapping");
        expect((await f.runtime.engine.snapshotAsOf(AgentDoc, map.conversation, map.entry, bg))?.cwd).toBe(f.root);
        const fork = await f.runtime.engine.commit(tx => tx.forkConversation(map.conversation!, map.entry!, { ownership: { kind: "ownerless" } }), bg);
        expect((await f.runtime.engine.snapshot(AgentDoc, fork.id, bg))?.cwd).toBe(f.root);
      }
      // Includes the raw archive, initial target, import forks, extra physical roots,
      // selected-before-tip fork and the selected-null fresh active root.
      let cursor: Cursor | undefined;
      do {
        const page = await f.runtime.engine.commit(tx => tx.scanConversations({}, 100, cursor), bg);
        for (const conversation of page.items) expect((await f.runtime.engine.snapshot(AgentDoc, conversation.id, bg))?.cwd).toBe(f.root);
        cursor = page.next;
      } while (cursor !== undefined);
      expect((await f.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toHaveLength(0);
      await f.reopen();
      expect((await f.runtime.advanceLegacyImport("history", f.source)).sealed).toBe(true);
    } finally { await f.close(); }
  });

  it("binds CWD presence/value in admission and checkpoint identity, including sealed retries", async () => {
    const f = await fixture();
    try {
      const target = await f.runtime.create("history");
      await f.runtime.beginLegacyImport("history", f.intent);
      await f.runtime.advanceLegacyImport("history", f.source, 1);
      await f.reopen();
      const { destinationCwd: _omitted, ...withoutCwd } = f.intent;
      for (const intent of [withoutCwd, { ...f.intent, destinationCwd: join(f.root, "different") }]) {
        await expect(f.runtime.beginLegacyImport("history", intent)).rejects.toThrow("intent conflicts");
        await expect(importLegacyBatch(f.runtime.engine, target.id, f.source, bg, { selected: intent.selected, expected: intent })).rejects.toThrow("cwd checkpoint conflict");
      }
      for (;;) { if ((await f.runtime.advanceLegacyImport("history", f.source)).sealed) break; }
      await expect(f.runtime.beginLegacyImport("history", withoutCwd)).rejects.toThrow("intent conflicts");
      await expect(importLegacyBatch(f.runtime.engine, target.id, f.source, bg, { selected: withoutCwd.selected, expected: withoutCwd })).rejects.toThrow("cwd checkpoint conflict");
      expect((await f.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toHaveLength(0);
    } finally { await f.close(); }
  });

  for (const mode of ["indexed", "browser"] as const) it(`binds destination intent through genuine ${mode} reader and begin path`, async () => {
    const f = await fixture();
    const reader = mode === "browser"
      ? await IndexedLegacy.openPromiBrowserData(f.source, { selected: "a", validate: () => {} })
      : await IndexedLegacy.open(f.source, { selected: "a" });
    try {
      const original = await f.runtime.create("history");
      const intent: LegacySourceIdentity = { ...f.intent, ...(mode === "browser" ? { codec: "promi-browser-data-v1" } : {}) };
      const begin = (identity: LegacySourceIdentity) => mode === "browser"
        ? f.runtime.beginPromiBrowserDataImport("history", identity)
        : f.runtime.beginIndexedLegacyImport("history", identity);
      await begin(intent);
      await expect(begin({ ...intent, destinationCwd: join(f.root, "different") })).rejects.toThrow("intent conflicts");
      for (;;) { if ((await f.runtime.advanceLegacyImport("history", f.source, 1, undefined, reader)).sealed) break; }
      for (const [id] of shape) {
        const map = await f.runtime.engine.snapshot(LegacyMapping, original.id, `id:${id}`, bg);
        if (!map || map.conversation === null || map.entry === null) throw new Error("Missing mapping");
        expect((await f.runtime.engine.snapshotAsOf(AgentDoc, map.conversation, map.entry, bg))?.cwd).toBe(f.root);
      }
      const raw: Buffer[] = []; for await (const chunk of readLegacyArchive(f.runtime.engine, original.id, bg)) raw.push(Buffer.from(chunk));
      expect(Buffer.concat(raw)).toEqual(f.bytes);
      expect(reader.cwd).toBe(headerCwd);
      expect((await f.runtime.engine.commit(tx => tx.scanTasks({}, 1), bg)).items).toHaveLength(0);
    } finally { await reader.close(); await f.close(); }
  });

  it("rejects noncanonical/unbounded destination intent before claiming the Directory target", async () => {
    const f = await fixture();
    try {
      await f.runtime.create("history");
      for (const destinationCwd of ["", "relative", `${f.root}/../other`, `${f.root}/`, `${f.root}\0x`, "/" + "x".repeat(4096)]) {
        await expect(f.runtime.beginLegacyImport("history", { ...f.intent, destinationCwd })).rejects.toThrow();
      }
      await f.runtime.beginLegacyImport("history", f.intent);
    } finally { await f.close(); }
  });

  it("keeps absent-option native contracts: original header is still the runtime CWD", async () => {
    const f = await fixture();
    try {
      const { destinationCwd: _omitted, ...intent } = f.intent;
      const target = await f.runtime.create("history");
      await f.runtime.beginLegacyImport("history", intent);
      for (;;) { if ((await f.runtime.advanceLegacyImport("history", f.source)).sealed) break; }
      expect((await f.runtime.engine.snapshot(LegacyImport, target.id, bg))?.destinationCwd).toBeUndefined();
      const active = await f.runtime.conversation("history");
      expect((await f.runtime.engine.snapshot(AgentDoc, active.id, bg))?.cwd).toBe(headerCwd);
    } finally { await f.close(); }
  });
});
