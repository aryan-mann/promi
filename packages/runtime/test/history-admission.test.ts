import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openPromiRuntime } from "../src/node";
import { freezeLegacy, type LegacySourceIdentity } from "../src/history";
import { createModels, fauxProvider, fauxAssistantMessage, nativeContext } from "../src/testing";
import { defineDoc, type ConversationId } from "../src/native";
const Publication = defineDoc<{ bound: boolean }>({ kind: "test.legacy-publication", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ bound: false }), checkpointWhen: () => true });

async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-legacy-admission-"));
  const databaseFile = join(root, "native", "session.sqlite"), lockDirectory = join(root, "native-lock");
  const provider = fauxProvider({ tokensPerSecond: Infinity }), models = createModels(); models.setProvider(provider.provider);
  const options = { models, extensions: [], policy: () => ({ kind: "deny" as const, revision: "no-executable-import-tools" }) };
  const open = () => openPromiRuntime({ databaseFile, lockDirectory }, options);
  let opened = await open();
  const source = join(root, "immutable-offline.jsonl");
  const timestamp = "2026-01-01T00:00:00.000Z";
  const bytes = Buffer.from([
    { type: "session", version: 3, id: "synthetic-legacy", cwd: root, timestamp },
    { type: "message", id: "root", parentId: null, timestamp, message: { role: "user", content: "Saved root", timestamp: 1 } },
    { type: "message", id: "first", parentId: "root", timestamp, message: { role: "user", content: "First branch", timestamp: 2 } },
    { type: "message", id: "selected", parentId: "root", timestamp, message: { role: "user", content: "Selected branch", timestamp: 3 } },
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
  await writeFile(source, bytes, { mode: 0o600 });
  const frozen = await freezeLegacy(source);
  const intent: LegacySourceIdentity = { hash: frozen.hash, bytes: frozen.bytes.length, selected: frozen.selected };
  return { root, source, bytes, intent, provider,
    get runtime() { return opened.runtime; },
    async reopen() { await opened.close(); opened = await open(); },
    async close() { await opened.close(); await rm(root, { recursive: true, force: true }); },
  };
}

describe("native legacy Directory admission / real SQLite", () => {
  it("fences partial imports across reopen and publishes only the sealed selected native branch", async () => {
    const f = await fixture();
    try {
      const original = await f.runtime.create("public-history");
      expect(await f.runtime.beginLegacyImport("public-history", f.intent)).toBe(original.id);
      const denied = () => f.runtime.submit("public-history", { requestId: "same-human-intent", type: "input", content: "Do not run before publication" });
      await expect(denied()).rejects.toThrow("fenced");
      await expect(f.runtime.configure("public-history", { cwd: f.root })).rejects.toThrow("fenced");
      await expect(f.runtime.editQueued("public-history", "absent", "new", "old")).rejects.toThrow("fenced");
      await expect(f.runtime.removeQueued("public-history", "absent")).rejects.toThrow("fenced");
      await expect(f.runtime.sendQueued("public-history", [])).rejects.toThrow("fenced");
      expect((await f.runtime.advanceLegacyImport("public-history", f.source, 1)).sealed).toBe(false);
      await f.reopen();
      await expect(denied()).rejects.toThrow("fenced");
      expect(await f.runtime.beginLegacyImport("public-history", f.intent)).toBe(original.id);
      let refused: ConversationId | undefined;
      for (;;) {
        try {
          await f.runtime.advanceLegacyImport("public-history", f.source, 1, async (tx, active) => {
            (await tx.doc(Publication, active)).bound = true; refused = active;
            throw new Error("Synthetic product publication refusal");
          });
        } catch (error) {
          expect(String(error)).toContain("Synthetic product publication refusal"); break;
        }
      }
      if (refused === undefined) throw new Error("Publication callback was not exercised");
      expect((await f.runtime.conversation("public-history")).id).toBe(original.id);
      expect((await f.runtime.engine.snapshot(Publication, refused, nativeContext))?.bound).not.toBe(true);
      await expect(denied()).rejects.toThrow("fenced");
      await f.reopen();
      const result = await f.runtime.advanceLegacyImport("public-history", f.source, 1, async (tx, active) => {
        (await tx.doc(Publication, active)).bound = true;
      });
      expect(result.sealed).toBe(true);
      const selected = await f.runtime.conversation("public-history");
      expect(result.active).toBe(selected.id); expect(selected.id).not.toBe(original.id);
      expect((await f.runtime.engine.snapshot(Publication, selected.id, nativeContext))?.bound).toBe(true);
      expect(await f.runtime.publicIdentity(selected.id)).toEqual({ publicId: "public-history", child: false });
      expect(await f.runtime.publicIdentity(original.id)).toBeUndefined();
      const history = (await selected.entries({ order: "ascending" }, 100, undefined, nativeContext)).items;
      const text = JSON.stringify(history.flatMap(entry => entry.model ?? []));
      expect(text).toContain("Selected branch"); expect(text).not.toContain("First branch");
      expect(history.some(entry => entry.model?.some(message => message.role === "assistant"))).toBe(false);
      await f.reopen();
      expect((await f.runtime.advanceLegacyImport("public-history", f.source)).active).toBe(selected.id);
      await f.runtime.configure("public-history", { model: { provider: "faux", modelId: "faux-1" } });
      f.provider.setResponses([fauxAssistantMessage("Fresh explicit request accepted")]);
      const next = await f.runtime.submit("public-history", { requestId: "same-human-intent", type: "input", content: "Do not run before publication" });
      expect((await next.wait(nativeContext)).status).toBe("done");
    } finally { await f.close(); }
  });

  it("pins source bytes before the first import checkpoint and cannot claim an already-used target", async () => {
    const f = await fixture();
    try {
      await f.runtime.create("fresh-target"); await f.runtime.beginLegacyImport("fresh-target", f.intent);
      const changed = Buffer.from(f.bytes.toString("utf8").replace("Saved root", "Changed root"));
      await writeFile(f.source, changed, { mode: 0o600 });
      await expect(f.runtime.advanceLegacyImport("fresh-target", f.source)).rejects.toThrow("immutable intent");
      expect((await f.runtime.history("fresh-target")).items).toHaveLength(0);
      await expect(f.runtime.beginLegacyImport("fresh-target", { ...f.intent, hash: createHash("sha256").update(changed).digest("hex") })).rejects.toThrow("intent conflicts");
      const used = await f.runtime.create("used-target");
      await used.commit(async tx => { await tx.appendEntry(used.id, { kind: "test.saved", model: [{ role: "user", content: "Do not overwrite", timestamp: 1 }] }); }, nativeContext);
      await expect(f.runtime.beginLegacyImport("used-target", f.intent)).rejects.toThrow("fresh idle");
      await writeFile(f.source, f.bytes, { mode: 0o600 });
      let result: Awaited<ReturnType<typeof f.runtime.advanceLegacyImport>>;
      do { result = await f.runtime.advanceLegacyImport("fresh-target", f.source); } while (!result.sealed);
      expect(result.active).not.toBeNull();
    } finally { await f.close(); }
  });
});
