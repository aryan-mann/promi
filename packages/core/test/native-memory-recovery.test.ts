import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@promi/runtime/models";
import { context, defineExtension, defineTask, type EntryId } from "@promi/runtime/native";
import { openPromiRuntime } from "@promi/runtime/node";
import { expect, it } from "vitest";
import { restoreNativeMemoryRestartDefinition } from "../src/core/chats/memory-recovery.js";

it("settles a pending v1 memory task when a profile reopens without the plugin", async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "promi-retired-memory-"));
  const paths = { databaseFile: join(directory, "conversations.sqlite"), lockDirectory: join(directory, "runtime.lock") };
  const bg = context.BACKGROUND_CONTEXT;
  const legacy = defineTask<{ revision: string; tail: EntryId; boundary: EntryId | null }, { phase: "prepare" }, null>({
    name: "promi.conversation-memory.work", version: 1, initial: () => ({ phase: "prepare" }),
    phases: { prepare: () => { throw new Error("The original runtime must stay paused"); } },
    abort: () => { throw new Error("The original runtime must stay paused"); },
  });
  const options = { models: createModels(), policy: () => ({ kind: "deny" as const, revision: "test" }) };
  let opened: Awaited<ReturnType<typeof openPromiRuntime>> | undefined;
  try {
    opened = await openPromiRuntime(paths, { ...options, extensions: [defineExtension({ name: "promi.conversation-memory", tasks: [legacy] })] });
    const chat = await opened.runtime.create("memory-upgrade");
    const { taskId, input } = await chat.commit(async tx => {
      const entry = await tx.appendEntry(chat.id, { kind: "promi.memory-checkpoint", data: { through: null } });
      const input = { revision: "previous-install", tail: entry.id, boundary: null };
      const taskId = await tx.createTask(legacy, input, { ownership: { kind: "conversation" } });
      return { taskId, input };
    }, bg);
    await opened.close();
    opened = await openPromiRuntime(paths, { ...options, extensions: [] });
    await restoreNativeMemoryRestartDefinition(opened.runtime);
    opened.runtime.resume();
    await opened.runtime.engine.waitForTask(taskId, bg);
    expect(await opened.runtime.engine.getTask(taskId, bg)).toMatchObject({
      input, conversationId: chat.id, state: { status: "terminal", outcome: { status: "aborted" } },
    });
  } finally {
    await opened?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
