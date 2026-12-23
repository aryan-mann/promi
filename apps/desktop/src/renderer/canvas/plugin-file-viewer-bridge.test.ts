import type { CanvasTextFileContent, PluginContribution } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { fileViewersFor } from "./plugin-contributions.js";
import { createFileViewerBridge, type HostMessage } from "./plugin-file-viewer-bridge.js";

const revision = (digit: string) => digit.repeat(64);

function textFile(content: string, rev: string, overrides: Partial<CanvasTextFileContent> = {}): CanvasTextFileContent {
  return {
    kind: "text",
    name: "table.csv",
    path: "/work/table.csv",
    size: content.length,
    writable: true,
    revision: rev,
    content,
    truncated: false,
    editable: true,
    ...overrides,
  } as CanvasTextFileContent;
}

function harness(initial: CanvasTextFileContent) {
  let disk = initial;
  const posted: HostMessage[] = [];
  const writes: Array<{ content: string; revision: string }> = [];
  const bridge = createFileViewerBridge({
    read: async () => disk,
    write: async (content, rev) => {
      writes.push({ content, revision: rev });
      if (rev !== disk.revision) throw new Error("File changed since it was opened");
      disk = textFile(content, revision("c"));
      return disk;
    },
    post: (message) => posted.push(message),
  });
  return {
    bridge,
    posted,
    writes,
    changeOnDisk(file: CanvasTextFileContent) { disk = file; },
  };
}

describe("plugin file viewer bridge", () => {
  it("sends the file when the viewer is ready and saves with its revision", async () => {
    const host = harness(textFile("a,b\n", revision("a")));
    await host.bridge.receive({ type: "promi:ready" });
    expect(host.posted[0]).toEqual({
      type: "promi:file",
      version: 1,
      capabilities: ["file.read", "file.save"],
      file: { path: "/work/table.csv", name: "table.csv", content: "a,b\n", revision: revision("a"), truncated: false, writable: true },
    });

    await host.bridge.receive({ type: "promi:save", requestId: 4, content: "a,c\n", revision: revision("a") });
    expect(host.writes).toEqual([{ content: "a,c\n", revision: revision("a") }]);
    expect(host.posted[1]).toMatchObject({ type: "promi:saved", requestId: 4, file: { content: "a,c\n", revision: revision("c") } });

    // The saved revision is already known to the viewer, so the following refetch is not resent.
    host.bridge.fileChanged(textFile("a,c\n", revision("c")));
    expect(host.posted).toHaveLength(2);
  });

  it("reports a conflict when the file changed elsewhere and never overwrites it", async () => {
    const host = harness(textFile("a,b\n", revision("a")));
    await host.bridge.receive({ type: "promi:ready" });
    host.changeOnDisk(textFile("x,y\n", revision("b")));
    host.bridge.fileChanged(textFile("x,y\n", revision("b")));
    expect(host.posted[1]).toMatchObject({ type: "promi:file", file: { content: "x,y\n", revision: revision("b") } });

    await host.bridge.receive({ type: "promi:save", requestId: 7, content: "mine\n", revision: revision("a") });
    expect(host.posted[2]).toEqual({
      type: "promi:error",
      requestId: 7,
      code: "conflict",
      message: "table.csv changed since it was opened, so it was not saved.",
    });
  });

  it("refuses saves for read-only or truncated files and ignores malformed messages", async () => {
    const host = harness(textFile("a\n", revision("a"), { truncated: true, editable: false }));
    await host.bridge.receive({ type: "promi:ready" });
    expect(host.posted[0]).toMatchObject({ capabilities: ["file.read"], file: { writable: false } });
    await host.bridge.receive({ type: "promi:save", requestId: 1, content: "b\n", revision: revision("a") });
    expect(host.writes).toEqual([]);
    expect(host.posted[1]).toMatchObject({ type: "promi:error", code: "read_only" });

    await host.bridge.receive({ type: "promi:save", requestId: 2, content: "b", revision: "not-a-revision" });
    await host.bridge.receive({ type: "promi:delete", path: "/etc/passwd" });
    await host.bridge.receive("promi:ready");
    expect(host.posted).toHaveLength(2);
  });

  it("tells a thread panel its file is absent, refuses saving over nothing, then sends the file once it exists", async () => {
    let disk: CanvasTextFileContent | { absent: true; path: string; name: string } = { absent: true, path: "/work/task-board.json", name: "task-board.json" };
    const posted: HostMessage[] = [];
    const bridge = createFileViewerBridge({
      read: async () => disk,
      write: async () => { throw new Error("must not write"); },
      post: (message) => posted.push(message),
    });
    await bridge.receive({ type: "promi:ready" });
    expect(posted[0]).toEqual({ type: "promi:absent", version: 1, file: { path: "/work/task-board.json", name: "task-board.json" } });
    await bridge.receive({ type: "promi:save", requestId: 1, content: "[]", revision: revision("a") });
    expect(posted[1]).toMatchObject({ type: "promi:error", code: "read_only", message: "task-board.json does not exist yet, so there is nothing to save over" });

    bridge.fileChanged(disk);
    expect(posted).toHaveLength(2);
    disk = textFile("[]\n", revision("b"), { name: "task-board.json", path: "/work/task-board.json" });
    bridge.fileChanged(disk);
    expect(posted[2]).toMatchObject({ type: "promi:file", file: { name: "task-board.json", revision: revision("b") } });
  });

  it("forwards window.tools calls only for pages approved for them, and always answers the page", async () => {
    const posted: HostMessage[] = [];
    const calls: unknown[] = [];
    const file = textFile("", revision("a"));
    const withTools = createFileViewerBridge({
      read: async () => file,
      write: async () => file,
      callTools: async (requested) => {
        calls.push(requested);
        if (requested[0]?.name === "broken") throw new Error("Tool policy blocked it");
        return requested.map((call) => ({ name: call.name, isError: false, text: "ok", truncated: false }));
      },
      post: (message) => posted.push(message),
    });
    await withTools.receive({ type: "promi:tools.call", callId: "tools-1", calls: [{ name: "todo_list" }, { name: "todo_add", arguments: { title: "Ship" } }] });
    expect(calls).toEqual([[{ name: "todo_list", arguments: {} }, { name: "todo_add", arguments: { title: "Ship" } }]]);
    expect(posted[0]).toEqual({ type: "promi:tools.result", callId: "tools-1", results: [
      { name: "todo_list", isError: false, text: "ok", truncated: false },
      { name: "todo_add", isError: false, text: "ok", truncated: false },
    ] });
    await withTools.receive({ type: "promi:tools.call", callId: "tools-2", calls: [{ name: "broken" }] });
    expect(posted[1]).toEqual({ type: "promi:tools.result", callId: "tools-2", error: "Tool policy blocked it" });
    await withTools.receive({ type: "promi:tools.call", callId: "tools-3", calls: [] });
    expect(posted[2]).toMatchObject({ type: "promi:tools.result", callId: "tools-3", error: expect.stringContaining("tool name") });
    expect(calls).toHaveLength(2);

    const withoutTools = createFileViewerBridge({ read: async () => file, write: async () => file, post: (message) => posted.push(message) });
    await withoutTools.receive({ type: "promi:tools.call", callId: "tools-4", calls: [{ name: "bash", arguments: { command: "id" } }] });
    expect(posted[3]).toEqual({ type: "promi:tools.result", callId: "tools-4", error: "This page was not approved to use tools" });
  });

  it("opens chats only for pages approved for tools, and reports chats that cannot be opened", async () => {
    const posted: HostMessage[] = [];
    const opened: string[] = [];
    const file = textFile("", revision("a"));
    const withTools = createFileViewerBridge({
      read: async () => file,
      write: async () => file,
      callTools: async () => [],
      openChat: async (chatId) => {
        if (chatId === "gone") throw new Error("That chat no longer exists");
        opened.push(chatId);
      },
      post: (message) => posted.push(message),
    });
    await withTools.receive({ type: "promi:chats.open", callId: "chats-1", chatId: "chat-7" });
    expect(opened).toEqual(["chat-7"]);
    expect(posted[0]).toEqual({ type: "promi:chats.result", callId: "chats-1" });
    await withTools.receive({ type: "promi:chats.open", callId: "chats-2", chatId: "gone" });
    expect(posted[1]).toEqual({ type: "promi:chats.result", callId: "chats-2", error: "That chat no longer exists" });
    await withTools.receive({ type: "promi:chats.open", callId: "chats-3", chatId: "" });
    expect(posted).toHaveLength(2);

    const withoutTools = createFileViewerBridge({ read: async () => file, write: async () => file, post: (message) => posted.push(message) });
    await withoutTools.receive({ type: "promi:chats.open", callId: "chats-4", chatId: "chat-7" });
    expect(posted[2]).toEqual({ type: "promi:chats.result", callId: "chats-4", error: "This page was not approved to open chats" });
    expect(opened).toEqual(["chat-7"]);
  });


});

describe("file viewer matching", () => {
  const viewer = (plugin: string, fileSuffixes: string[]): PluginContribution => ({
    plugin, id: "view", kind: "fileViewer", title: plugin, fileSuffixes, generation: "0123456789abcdef",
  });

  it("matches suffixes without case, prefers the most specific, and never matches a bare suffix", () => {
    const csv = viewer("csv", [".csv"]);
    const gzip = viewer("gz", [".csv.gz", ".gz"]);
    expect(fileViewersFor([csv, gzip], "/w/Data.CSV")).toEqual([csv]);
    expect(fileViewersFor([csv, gzip], "/w/data.csv.gz")).toEqual([gzip]);
    expect(fileViewersFor([csv], "/w/.csv")).toEqual([]);
    expect(fileViewersFor([csv], "C:\\w\\notes.txt")).toEqual([]);
  });
});
