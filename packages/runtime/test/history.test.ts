import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import type { Message } from "@earendil-works/pi-ai";
import {
  AgentDoc, createRegistry, Harness, type ConversationId, type Cursor, type EntryRecord,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { describe, expect, it } from "vitest";
import {
  assertLegacySealed, decodeLegacyChunk, freezeLegacy, importLegacyBatch, readLegacyArchive,
  LegacyFence, LegacyImport, LegacyMapping, MAX_SOURCE_BYTES, MAX_EDITS_PER_COMMIT,
  parseLegacyBytes, projectLegacyContext, type LegacyEntry, type LegacyFileEntry,
} from "../src/history";

const context = BACKGROUND_CONTEXT;
const timestamp = "2026-01-02T03:04:05.000Z";
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const base = (id: string, parentId: string | null) => ({ id, parentId, timestamp });
function user(id: string, parentId: string | null, text: string): LegacyEntry {
  return { ...base(id, parentId), type: "message", message: { role: "user", content: text, timestamp: 1 } };
}
function fixture(): LegacyFileEntry[] {
  return [
    { type: "session", version: 3, id: "synthetic-import-only", cwd: "/synthetic/never-executed", timestamp },
    { ...base("model", null), type: "model_change", provider: "synthetic", modelId: "never-called" },
    { ...base("thinking", "model"), type: "thinking_level_change", thinkingLevel: "high" },
    user("u1", "thinking", "Read the synthetic file"),
    { ...base("call", "u1"), type: "message", message: {
      role: "assistant", api: "openai-completions", provider: "synthetic", model: "never-called", usage,
      stopReason: "toolUse", timestamp: 2,
      content: [{ type: "thinking", thinking: "saved reasoning" }, { type: "toolCall", id: "call-1", name: "read", arguments: { path: "/synthetic/file" } }],
    } },
    { ...base("result", "call"), type: "message", message: { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "synthetic result" }], isError: false, timestamp: 3 } },
    { ...base("answer", "result"), type: "message", message: { role: "assistant", api: "openai-completions", provider: "synthetic", model: "never-called", usage, stopReason: "stop", timestamp: 4, content: [{ type: "text", text: "Saved answer" }] } },
    user("kept", "answer", "Keep this turn"),
    { ...base("compact", "kept"), type: "compaction", summary: "Synthetic summary", firstKeptEntryId: "kept", tokensBefore: 42 },
    user("after", "compact", "After compaction"),
    // Physically newest branch returns to BEFORE the compaction and tool call.
    user("alternate", "u1", "Alternate branch only"),
    { ...base("archive-state", "alternate"), type: "custom", customType: "synthetic.state", data: { padding: "é".repeat(60_000), ignoredByRuntime: true } },
  ];
}
function bytes(entries: LegacyFileEntry[]): Buffer {
  // Exercise CRLF, whitespace, UTF-8, blank lines, and missing final newline.
  return Buffer.from(entries.map(entry => ` ${JSON.stringify(entry)} `).join("\r\n\r\n"));
}
async function openHarness(file: string): Promise<Harness> {
  // No provider, extension, environment, faux model, or executable tool installed.
  return Harness.open(await openNodeSqliteStorage(file), { models: createModels(), registry: createRegistry() }, context);
}
async function pageAll(harness: Harness, id: ConversationId): Promise<EntryRecord[]> {
  const conversation = await harness.conversation(id, context);
  if (!conversation) throw new Error("Missing native conversation");
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries({ order: "ascending" }, 2, cursor, context);
    entries.push(...page.items); cursor = page.next;
  } while (cursor !== undefined);
  return entries;
}
async function finish(harness: Harness, target: ConversationId, source: string, selected?: string | null): Promise<ConversationId> {
  // No count cap: stop only at the persisted seal.
  for (;;) {
    const result = await importLegacyBatch(harness, target, source, context, { selected, batchSize: 1 });
    if (result.sealed) {
      if (result.active === null) throw new Error("Sealed without active mapping");
      return result.active;
    }
  }
}
async function mapping(harness: Harness, target: ConversationId, legacy: string) {
  const value = await harness.snapshot(LegacyMapping, target, `id:${legacy}`, context);
  if (!value || value.entry === null || value.conversation === null) throw new Error("Missing legacy mapping");
  return { entry: value.entry, conversation: value.conversation };
}

const system0: Message = { role: "system", content: "", sections: { policy: "original policy" }, toolsAdded: [{ name: "read", description: "Synthetic read only", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }], timestamp: 10 };
const checkpoint1: Message = { role: "system", content: "", sections: { policy: "checkpoint one" }, toolsAdded: [{ name: "read", description: "Synthetic read only", parameters: { type: "object" } }], toolsRemoved: [{ name: "old_tool" }], timestamp: 11 };
const checkpoint2: Message = { role: "system", content: [{ type: "text", text: "Checkpoint two" }], sections: { policy: "checkpoint two", removed: null }, toolsAdded: [], timestamp: 12 };
// These independently specified expected messages are also the format oracle:
// 1.4 session-manager.js projectContextEntry/buildContextEntries + messages.js.
const toolAssistant: Message = { role: "assistant", api: "openai-completions", provider: "synthetic", model: "never-called", usage, stopReason: "toolUse", timestamp: 2, content: [{ type: "thinking", thinking: "old reasoning" }, { type: "toolCall", id: "tc", name: "read", arguments: { path: "/never-execute" } }] };
const toolResult: Message = { role: "toolResult", toolCallId: "tc", toolName: "read", content: [{ type: "text", text: "old result" }], details: { preserved: true }, isError: false, timestamp: 3 };
const finalAnswer: Message = { role: "assistant", api: "openai-completions", provider: "synthetic", model: "never-called", usage, stopReason: "stop", timestamp: 4, content: [{ type: "text", text: "saved final" }] };
function summaryMessage(summary: string): Message {
  return { role: "user", content: [{ type: "text", text: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>` }], timestamp: Date.parse(timestamp) };
}
function semanticFixture(): LegacyFileEntry[] {
  // Native Message is deliberately NOT used as a parser cast. The fixtures below
  // use literal schema-compatible records, checked by the legacy DATA types.
  return [
    fixture()[0]!,
    { ...base("s0", null), type: "message", message: { role: "system", content: "", sections: { policy: "original policy" }, toolsAdded: [{ name: "read", description: "Synthetic read only", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }], timestamp: 10 } },
    user("su", "s0", "original user"),
    { ...base("sa", "su"), type: "message", message: { role: "assistant", api: "openai-completions", provider: "synthetic", model: "never-called", usage, stopReason: "toolUse", timestamp: 2, content: [{ type: "thinking", thinking: "old reasoning" }, { type: "toolCall", id: "tc", name: "read", arguments: { path: "/never-execute" } }] } },
    { ...base("sr", "sa"), type: "message", message: { role: "toolResult", toolCallId: "tc", toolName: "read", content: [{ type: "text", text: "old result" }], details: { preserved: true }, isError: false, timestamp: 3 } },
    { ...base("sf", "sr"), type: "message", message: { role: "assistant", api: "openai-completions", provider: "synthetic", model: "never-called", usage, stopReason: "stop", timestamp: 4, content: [{ type: "text", text: "saved final" }] } },
    { ...base("old-edit", "sf"), type: "context_edit", targetId: "su", replacement: { content: "old edit" } },
    { ...base("cm", "old-edit"), type: "custom_message", customType: "notice", display: false, content: "private note" },
    { ...base("omit-cm", "cm"), type: "context_edit", targetId: "cm", replacement: null },
    { ...base("system-delta", "omit-cm"), type: "message", message: { role: "system", content: "", sections: { policy: "new policy" }, timestamp: 20 } },
    { ...base("c1", "system-delta"), type: "compaction", summary: "summary one", firstKeptEntryId: "su", tokensBefore: 100, systemMessage: { role: "system", content: "", sections: { policy: "checkpoint one" }, toolsAdded: [{ name: "read", description: "Synthetic read only", parameters: { type: "object" } }], toolsRemoved: [{ name: "old_tool" }], timestamp: 11 } },
    user("post", "c1", "post one"),
    { ...base("edit-u", "post"), type: "context_edit", targetId: "su", replacement: { content: "new edit" } },
    { ...base("edit-a", "edit-u"), type: "context_edit", targetId: "sa", replacement: { content: [{ type: "thinking", thinking: "new reasoning" }, { type: "toolCall", id: "tc", name: "read", arguments: { path: "/never-execute" } }] } },
    { ...base("edit-r", "edit-a"), type: "context_edit", targetId: "sr", replacement: { content: "new result" } },
    { ...base("restore-cm", "edit-r"), type: "context_edit", targetId: "cm", replacement: { content: "public note" } },
    { ...base("edit-final", "restore-cm"), type: "context_edit", targetId: "sf", replacement: { content: "rewritten final" } },
    // Retains an older compaction and its edit/reset effects, but not its summary.
    { ...base("c2", "edit-final"), type: "compaction", summary: "summary two", firstKeptEntryId: "su", tokensBefore: 200, systemMessage: { role: "system", content: [{ type: "text", text: "Checkpoint two" }], sections: { policy: "checkpoint two", removed: null }, toolsAdded: [], timestamp: 12 } },
    // v3's genuine no-kept-entries encoding is self, not null.
    { ...base("c3", "c2"), type: "compaction", summary: "summary three", firstKeptEntryId: "c3", tokensBefore: 300, systemMessage: { role: "system", content: [{ type: "text", text: "Checkpoint two" }], sections: { policy: "checkpoint two", removed: null }, toolsAdded: [], timestamp: 12 } },
    // Branch before all compactions: no omissions/replacements may leak backwards.
    { ...base("alternative-edit", "old-edit"), type: "context_edit", targetId: "su", replacement: { content: "alternate user" } },
  ];
}
async function contextAt(harness: Harness, target: ConversationId, legacy: string) {
  const mapped = await mapping(harness, target, legacy);
  return (await harness.conversation(mapped.conversation, context))!.context(context, { at: mapped.entry });
}

describe("one-way legacy history kernel on native SQLite", () => {
  it("resumes after close, seals exact byte archive, preserves branches and compaction context without generation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-kernel-"));
    const source = join(dir, "synthetic.jsonl"); const sqlite = join(dir, "native.sqlite");
    const original = bytes(fixture());
    await writeFile(source, original);
    let harness = await openHarness(sqlite);
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      await importLegacyBatch(harness, target, source, context, { batchSize: 1 }); // atomic claim
      const importing = (await harness.conversation(target, context))!;
      await expect(harness.commit(async tx => {
        await assertLegacySealed(tx, target);
        return importing.submit(tx, { type: "input", content: "Must not be admitted before seal" });
      }, context)).rejects.toThrow("fenced");
      expect((await harness.commit(tx => tx.scanTasks({}, 1), context)).items).toEqual([]);
      await importLegacyBatch(harness, target, source, context, { batchSize: 1 }); // one byte chunk
      const partial = await harness.snapshot(LegacyImport, target, context);
      expect(partial?.offset).toBeGreaterThan(0);
      expect(partial?.offset).toBeLessThan(original.length);
      await harness.close(context);
      harness = await openHarness(sqlite);
      // Finish archive and some records; then reopen with a partially persisted tree.
      while ((await harness.snapshot(LegacyImport, target, context))!.next < 6) {
        await importLegacyBatch(harness, target, source, context, { batchSize: 1 });
      }
      const before = await mapping(harness, target, "result");
      await harness.close(context);
      harness = await openHarness(sqlite);
      const active = await finish(harness, target, source);
      expect(await mapping(harness, target, "result")).toEqual(before);
      await harness.commit(tx => assertLegacySealed(tx, active), context);
      const state = await harness.snapshot(LegacyImport, target, context);
      expect(state?.sealed).toBe(true);
      expect(state?.next).toBe(fixture().length - 1);
      if (state?.archive == null) throw new Error("No archive");
      const chunks = (await pageAll(harness, state.archive)).map(entry => decodeLegacyChunk(entry.data));
      let offset = 0;
      for (const chunk of chunks) { expect(chunk.offset).toBe(offset); offset += chunk.bytes.length; }
      const recovered = Buffer.concat(chunks.map(chunk => chunk.bytes));
      expect(recovered).toEqual(original);
      const streamed: Buffer[] = [];
      for await (const chunk of readLegacyArchive(harness, target, context)) streamed.push(chunk);
      expect(Buffer.concat(streamed)).toEqual(original);
      expect(createHash("sha256").update(recovered).digest("hex")).toBe(state.hash);
      expect(await readFile(source)).toEqual(original);
      const frozen = await freezeLegacy(source);
      const activeConversation = (await harness.conversation(active, context))!;
      expect((await activeConversation.context(context)).messages).toEqual(projectLegacyContext(frozen.entries, frozen.selected).messages);
      expect(JSON.stringify((await activeConversation.context(context)).messages)).not.toContain("Synthetic summary");
      const compacted = await mapping(harness, target, "after");
      const compactedConversation = (await harness.conversation(compacted.conversation, context))!;
      expect((await compactedConversation.context(context)).messages).toEqual(projectLegacyContext(frozen.entries, "after").messages);
      expect(JSON.stringify((await compactedConversation.context(context)).messages)).not.toContain("Alternate branch only");
      const compaction = await mapping(harness, target, "compact");
      const kept = await mapping(harness, target, "kept");
      expect((await pageAll(harness, compacted.conversation)).find(entry => entry.id === compaction.entry)?.head).toBe(kept.entry);
      const alternateMap = await mapping(harness, target, "alternate");
      expect(alternateMap.conversation).not.toBe(compacted.conversation);
      expect(await harness.commit(tx => tx.conversation(alternateMap.conversation), context)).toMatchObject({ parent: { conversationId: target, at: (await mapping(harness, target, "u1")).entry } });
      expect(await harness.snapshot(AgentDoc, active, context)).toMatchObject({ model: { provider: "synthetic", modelId: "never-called" }, thinkingLevel: "high" });
      // Idempotent sealed retry creates no entry, task or extra branch.
      const entriesBefore = await pageAll(harness, active);
      expect(await finish(harness, target, source)).toBe(active);
      expect(await pageAll(harness, active)).toEqual(entriesBefore);
      expect((await harness.commit(tx => tx.scanTasks({}, 1), context)).items).toEqual([]);
      expect(harness.wake().active).toBe(false);
      await expect(harness.commit(tx => assertLegacySealed(tx, state.archive!), context)).rejects.toThrow("fenced");
      await harness.close(context);
      harness = await openHarness(sqlite);
      expect(await finish(harness, target, source)).toBe(active);
      expect((await (await harness.conversation(active, context))!.context(context)).messages).toEqual(projectLegacyContext(frozen.entries, frozen.selected).messages);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("rejects changed source and external native writes without advancing checkpoints", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-conflict-"));
    const source = join(dir, "synthetic.jsonl"); const sqlite = join(dir, "native.sqlite");
    const original = bytes(fixture()); await writeFile(source, original);
    let harness = await openHarness(sqlite);
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      await importLegacyBatch(harness, target, source, context);
      const checkpoint = await harness.snapshot(LegacyImport, target, context);
      await harness.close(context); harness = await openHarness(sqlite);
      // Valid JSONL with different frozen bytes, even just whitespace, is a conflict.
      await writeFile(source, Buffer.concat([original, Buffer.from("\n")]));
      await expect(importLegacyBatch(harness, target, source, context)).rejects.toThrow("hash/selection conflict");
      expect(await harness.snapshot(LegacyImport, target, context)).toEqual(checkpoint);
      await writeFile(source, original); // test-owned synthetic source only
      await importLegacyBatch(harness, target, source, context); // archive
      await harness.commit(tx => tx.appendEntry(target, { kind: "test.unauthorized-write" }), context);
      const before = await harness.snapshot(LegacyImport, target, context);
      await expect(importLegacyBatch(harness, target, source, context)).rejects.toThrow("conflict");
      expect(await harness.snapshot(LegacyImport, target, context)).toEqual(before);
      expect(await readFile(source)).toEqual(original);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("selects a non-tip or null leaf explicitly rather than accidentally exposing descendants", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-leaf-"));
    const source = join(dir, "synthetic.jsonl"); await writeFile(source, bytes(fixture()));
    const harness = await openHarness(join(dir, "native.sqlite"));
    try {
      for (const selected of ["u1", null]) {
        const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
        const active = await finish(harness, target, source, selected);
        const frozen = await freezeLegacy(source, selected);
        const native = (await harness.conversation(active, context))!;
        expect((await native.context(context)).messages).toEqual(projectLegacyContext(frozen.entries, selected).messages);
        await harness.commit(tx => assertLegacySealed(tx, active), context);
      }
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("fails closed on malformed/unsupported JSONL, orphaned parents and non-fresh targets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-invalid-"));
    const source = join(dir, "synthetic.jsonl");
    const harness = await openHarness(join(dir, "native.sqlite"));
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      for (const invalid of [
        Buffer.concat([bytes(fixture()), Buffer.from("\n{broken")]),
        bytes([...fixture(), { ...base("edit", "archive-state"), type: "context_edit", targetId: "archive-state", replacement: null }]),
        bytes([fixture()[0]!, user("orphan", "missing", "bad")]),
        bytes([fixture()[0]!, user("same", null, "a"), user("same", null, "b")]),
        Buffer.from(JSON.stringify({ type: "session", version: 4, id: "newer-format", cwd: "/synthetic", timestamp })),
        Buffer.concat([bytes(fixture()), Buffer.from(`\n${JSON.stringify({ ...base("unsupported", "archive-state"), type: "future_event", data: "never silently dropped" })}`)]),
      ]) {
        await writeFile(source, invalid);
        await expect(importLegacyBatch(harness, target, source, context)).rejects.toThrow();
        expect(await harness.snapshot(LegacyImport, target, context)).toBeUndefined();
        expect(await pageAll(harness, target)).toEqual([]);
        expect(await readFile(source)).toEqual(invalid);
      }
      await writeFile(source, bytes(fixture()));
      await harness.commit(tx => tx.appendEntry(target, { kind: "test.existing" }), context);
      await expect(importLegacyBatch(harness, target, source, context)).rejects.toThrow("fresh/idle");
      expect(await harness.snapshot(LegacyFence, target, context)).toBeUndefined();
      // Explicit byte ceiling, not silent message truncation.
      await writeFile(source, Buffer.alloc(MAX_SOURCE_BYTES + 1, 32));
      await expect(freezeLegacy(source)).rejects.toThrow("regular file <=");
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("imports more than a watch window without truncation and permits conflict-checked concurrent retries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-pages-"));
    const source = join(dir, "synthetic.jsonl");
    const entries: LegacyFileEntry[] = [fixture()[0]!];
    for (let i = 0; i < 111; i++) entries.push(user(`u${i}`, i ? `u${i - 1}` : null, `Historical ${i}`));
    await writeFile(source, bytes(entries));
    const harness = await openHarness(join(dir, "native.sqlite"));
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      await Promise.all([importLegacyBatch(harness, target, source, context), importLegacyBatch(harness, target, source, context)]);
      const active = await finish(harness, target, source);
      expect((await pageAll(harness, active)).length).toBe(111);
      expect((await (await harness.conversation(active, context))!.context(context)).messages.length).toBe(111);
      expect((await mapping(harness, target, "u110")).conversation).toBe(active);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("translates system checkpoints, nested compactions and branch-local omit/replace/restore edits exactly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-system-edits-"));
    const source = join(dir, "synthetic.jsonl"); const sqlite = join(dir, "native.sqlite");
    const original = bytes(semanticFixture()); await writeFile(source, original);
    let harness = await openHarness(sqlite);
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      const active = await finish(harness, target, source);
      const frozen = await freezeLegacy(source);
      const expectedOne: Message[] = [checkpoint1, summaryMessage("summary one"), { role: "user", content: "old edit", timestamp: 1 }, toolAssistant, toolResult, finalAnswer];
      const expectedTwo: Message[] = [
        checkpoint2, summaryMessage("summary two"), { role: "user", content: "new edit", timestamp: 1 },
        { ...toolAssistant, content: [{ type: "thinking", thinking: "new reasoning" }, { type: "toolCall", id: "tc", name: "read", arguments: { path: "/never-execute" } }] },
        { ...toolResult, content: [{ type: "text", text: "new result" }] }, { ...finalAnswer, content: [{ type: "text", text: "rewritten final" }] },
        { role: "user", content: [{ type: "text", text: "public note" }], timestamp: Date.parse(timestamp) },
        { role: "user", content: "post one", timestamp: 1 },
      ];
      const expectedThree: Message[] = [checkpoint2, summaryMessage("summary three")];
      const expectedAlternative: Message[] = [system0, { role: "user", content: "alternate user", timestamp: 1 }, toolAssistant, toolResult, finalAnswer];
      // Independent fixed expected messages, not importer-vs-itself only.
      for (const [leaf, expected] of [["c1", expectedOne], ["c2", expectedTwo], ["c3", expectedThree], ["alternative-edit", expectedAlternative]] satisfies Array<[string, Message[]]>) {
        expect(projectLegacyContext(frozen.entries, leaf).messages).toEqual(expected);
        expect((await contextAt(harness, target, leaf)).messages).toEqual(expected);
      }
      const firstCompaction = await mapping(harness, target, "c1");
      const delta = await mapping(harness, target, "system-delta");
      const rawMain = await pageAll(harness, firstCompaction.conversation);
      expect(rawMain.find(entry => entry.id === delta.entry)?.model).toEqual([{ role: "system", content: "", sections: { policy: "new policy" }, timestamp: 20 }]);
      expect(rawMain.find(entry => entry.id === firstCompaction.entry)?.model).toEqual([checkpoint1, summaryMessage("summary one")]);
      expect(rawMain.find(entry => entry.id === firstCompaction.entry)?.edits).toContainEqual({ target: delta.entry, action: "omit" });
      const edited = await mapping(harness, target, "edit-r");
      const result = await mapping(harness, target, "sr");
      const editRecord = (await pageAll(harness, edited.conversation)).find(entry => entry.id === edited.entry)!;
      expect(editRecord.edits).toEqual([{ target: result.entry, action: "replace", messages: [{ ...toolResult, content: [{ type: "text", text: "new result" }] }] }]);
      const omit = await mapping(harness, target, "omit-cm");
      expect((await pageAll(harness, omit.conversation)).find(entry => entry.id === omit.entry)?.edits).toEqual([{ target: (await mapping(harness, target, "cm")).entry, action: "omit" }]);
      const parent = await mapping(harness, target, "old-edit");
      expect(await harness.commit(tx => tx.conversation(active), context)).toMatchObject({ parent: { conversationId: parent.conversation, at: parent.entry } });
      expect((await harness.commit(tx => tx.scanTasks({}, 1), context)).items).toEqual([]);
      await harness.close(context); harness = await openHarness(sqlite);
      // Closed history + archive DATA are readable using native packages only.
      const archive: Buffer[] = [];
      for await (const chunk of readLegacyArchive(harness, target, context)) archive.push(chunk);
      expect(Buffer.concat(archive)).toEqual(original);
      const reopenedData = parseLegacyBytes(Buffer.concat(archive));
      expect(projectLegacyContext(reopenedData.entries, "c2").messages).toEqual(expectedTwo);
      expect((await contextAt(harness, target, "c2")).messages).toEqual(expectedTwo);
      expect((await (await harness.conversation(active, context))!.context(context)).messages).toEqual(expectedAlternative);
      expect(await readFile(source)).toEqual(original);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("accepts an initial system checkpoint after a user while preserving raw order and native leading-system normalization", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-system-order-"));
    const source = join(dir, "synthetic.jsonl");
    const original = bytes([fixture()[0]!, user("first-user", null, "before system"), { ...base("late-system", "first-user"), type: "message", message: { role: "system", content: "initial checkpoint", timestamp: 22 } }]);
    await writeFile(source, original);
    const harness = await openHarness(join(dir, "native.sqlite"));
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      const active = await finish(harness, target, source);
      const view = await (await harness.conversation(active, context))!.context(context);
      const userMessage: Message = { role: "user", content: "before system", timestamp: 1 };
      const systemMessage: Message = { role: "system", content: "initial checkpoint", timestamp: 22 };
      expect(projectLegacyContext((await freezeLegacy(source)).entries).messages).toEqual([userMessage, systemMessage]);
      expect(view.contributions.flat()).toEqual([userMessage, systemMessage]);
      expect(view.messages).toEqual([systemMessage, userMessage]);
      expect(await readFile(source)).toEqual(original);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("archives a historical deferred response as data without resuming its provider request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-deferred-data-"));
    const source = join(dir, "synthetic.jsonl"); const sqlite = join(dir, "native.sqlite");
    const historical: LegacyEntry = { ...base("deferred-data", "deferred-user"), type: "message", message: { role: "assistant", content: [], api: "openai-completions", provider: "synthetic", model: "never-called", usage, stopReason: "deferred", deferred: { provider: "synthetic", modelId: "never-called", api: "openai-completions", id: "synthetic-do-not-poll", data: { frozen: true } }, timestamp: 2 } };
    const original = bytes([fixture()[0]!, user("deferred-user", null, "historical input"), historical]);
    await writeFile(source, original);
    let harness = await openHarness(sqlite);
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      const active = await finish(harness, target, source);
      await harness.close(context); harness = await openHarness(sqlite);
      const view = await (await harness.conversation(active, context))!.context(context);
      expect(view.messages).toEqual([{ role: "user", content: "historical input", timestamp: 1 }]);
      const raw = (await pageAll(harness, active)).flatMap(entry => entry.model ?? []);
      expect(raw.at(-1)).toEqual(historical.message);
      expect(projectLegacyContext(parseLegacyBytes(original).entries).messages).toEqual(raw);
      expect((await harness.commit(tx => tx.scanTasks({}, 1), context)).items).toEqual([]);
      expect(harness.wake().active).toBe(false);
      expect(await readFile(source)).toEqual(original);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  });

  it("cold-reads more than ten thousand messages with no legacy SDK or arbitrary record cap", () => {
    const records: LegacyFileEntry[] = [fixture()[0]!];
    for (let i = 0; i < 10_037; i++) records.push(user(`m-${i}`, i ? `m-${i - 1}` : null, `message ${i}`));
    const frozen = parseLegacyBytes(bytes(records));
    expect(frozen.entries.length).toBe(10_037);
    const projected = projectLegacyContext(frozen.entries);
    expect(projected.messages.length).toBe(10_037);
    expect(projected.messages.at(-1)).toEqual({ role: "user", content: "message 10036", timestamp: 1 });
  });

  it("checkpoints bounded compaction repair pages, closes/reopens mid-marker, and refuses a changed source", async () => {
    const dir = await mkdtemp(join(tmpdir(), "promi-legacy-repair-pages-"));
    const source = join(dir, "synthetic.jsonl"); const sqlite = join(dir, "native.sqlite");
    const records: LegacyFileEntry[] = [fixture()[0]!, user("root-user", null, "retained user")];
    let parent = "root-user";
    for (let i = 0; i < MAX_EDITS_PER_COMMIT * 2 + 5; i++) {
      const id = `delta-${i}`;
      records.push({ ...base(id, parent), type: "message", message: { role: "system", content: "", sections: { policy: `old-${i}` }, timestamp: i + 1 } });
      parent = id;
    }
    records.push({ ...base("paged-compaction", parent), type: "compaction", summary: "paged summary", firstKeptEntryId: "root-user", tokensBefore: 1000, systemMessage: { role: "system", content: "frozen checkpoint", timestamp: 999 } });
    const original = bytes(records); await writeFile(source, original);
    let harness = await openHarness(sqlite);
    try {
      const target = (await harness.createConversation({ ownership: { kind: "ownerless" } }, context)).id;
      for (;;) {
        await importLegacyBatch(harness, target, source, context);
        if ((await harness.snapshot(LegacyImport, target, context))?.pending != null) break;
      }
      const partial = (await harness.snapshot(LegacyImport, target, context))!;
      expect(partial.pending?.offset).toBe(MAX_EDITS_PER_COMMIT);
      expect(partial.next).toBe(records.length - 2);
      expect((await harness.snapshot(LegacyMapping, target, "id:paged-compaction", context))?.entry).toBeNull();
      await expect(harness.commit(tx => assertLegacySealed(tx, target), context)).rejects.toThrow("fenced");
      await harness.close(context); harness = await openHarness(sqlite);
      await writeFile(source, Buffer.concat([original, Buffer.from("\n")]));
      await expect(importLegacyBatch(harness, target, source, context)).rejects.toThrow("hash/selection conflict");
      expect(await harness.snapshot(LegacyImport, target, context)).toEqual(partial);
      await writeFile(source, original);
      const active = await finish(harness, target, source);
      const map = (await harness.snapshot(LegacyMapping, target, "id:paged-compaction", context))!;
      expect(map.marker).not.toBe(map.entry);
      const entries = await pageAll(harness, active);
      const repairEntries = entries.filter(entry => entry.kind === "promi.legacy-compaction" || entry.kind === "promi.legacy-compaction-repair");
      expect(repairEntries.map(entry => entry.edits?.length)).toEqual([MAX_EDITS_PER_COMMIT, MAX_EDITS_PER_COMMIT, 5]);
      expect(repairEntries[0]?.id).toBe(map.marker);
      expect(repairEntries.at(-1)?.id).toBe(map.entry);
      expect((await (await harness.conversation(active, context))!.context(context)).messages).toEqual([
        { role: "system", content: "frozen checkpoint", timestamp: 999 }, summaryMessage("paged summary"), { role: "user", content: "retained user", timestamp: 1 },
      ]);
      expect((await harness.snapshot(LegacyImport, target, context))?.pending).toBeNull();
      expect((await harness.commit(tx => tx.scanTasks({}, 1), context)).items).toEqual([]);
      expect(await readFile(source)).toEqual(original);
    } finally { await harness.close(context); await rm(dir, { recursive: true, force: true }); }
  }, 30_000);
});
