import type { CanvasTextFileContent, PluginPageToolCall, PluginPageToolResult } from "@promi/protocol";
import { MAX_CANVAS_FILE_EDIT_BYTES, PLUGIN_PAGE_MAX_TOOL_CALLS, pluginPageToolCallSchema } from "@promi/protocol";
import { z } from "zod";

/**
 * Host side of the Promi file viewer bridge (version 1).
 *
 * A plugin's file viewer runs in a sandboxed iframe with an opaque origin, no network access and no
 * Promi credentials. It can only ask the host to save or reload the one file it was opened for; the
 * host does the I/O through the same trusted-file routes as the built-in editor, so trust checks and
 * revision-safe writes apply unchanged. Nothing is replayed after a remount: a new viewer starts
 * with `promi:ready` and receives the current file.
 */
export const FILE_VIEWER_BRIDGE_VERSION = 1;

const requestId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** `window.tools.call()` from a page approved for `tools.call`; see the core's tools helper. */
const toolCallMessageSchema = z.object({
  type: z.literal("promi:tools.call"),
  callId: z.string().min(1).max(64),
  calls: z.array(pluginPageToolCallSchema).min(1).max(PLUGIN_PAGE_MAX_TOOL_CALLS),
});
/** `window.chats.open()` from a page approved for `tools.call`; see the core's tools helper. */
const openChatMessageSchema = z.object({
  type: z.literal("promi:chats.open"),
  callId: z.string().min(1).max(64),
  chatId: z.string().min(1).max(256),
});
/** Calls one page may have waiting at once; more are refused rather than queued without bound. */
const MAX_PENDING_TOOL_CALLS = 8;
const viewerMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("promi:ready"), requestId: requestId.optional() }),
  z.object({ type: z.literal("promi:reload"), requestId: requestId.optional() }),
  z.object({
    type: z.literal("promi:save"),
    requestId,
    content: z.string().max(MAX_CANVAS_FILE_EDIT_BYTES),
    revision: z.string().regex(/^[a-f\d]{64}$/),
  }),
]);

export interface ViewerFile {
  readonly path: string;
  readonly name: string;
  readonly content: string;
  readonly revision: string;
  readonly truncated: boolean;
  /** False when the file is too large or not writable here; `promi:save` is then refused. */
  readonly writable: boolean;
}

/** A thread panel's file that does not exist yet (for example before the first task is added). */
export interface AbsentFile {
  readonly absent: true;
  readonly path: string;
  readonly name: string;
}

export type HostMessage =
  | { type: "promi:file"; version: number; capabilities: readonly string[]; file: ViewerFile }
  | { type: "promi:absent"; version: number; file: { path: string; name: string } }
  | { type: "promi:saved"; requestId: number; file: ViewerFile }
  | { type: "promi:error"; requestId?: number; code: "conflict" | "failed" | "busy" | "read_only"; message: string }
  | { type: "promi:tools.result"; callId: string; results: PluginPageToolResult[] }
  | { type: "promi:tools.result"; callId: string; error: string }
  | { type: "promi:chats.result"; callId: string; error?: string };

export interface FileViewerBridgeOptions {
  /** The file now; thread panels may get `AbsentFile` when the file is not there yet. */
  read(): Promise<CanvasTextFileContent | AbsentFile>;
  write(content: string, revision: string): Promise<CanvasTextFileContent>;
  /** Present only for pages approved for `tools.call`. */
  callTools?(calls: readonly PluginPageToolCall[]): Promise<PluginPageToolResult[]>;
  /** Present only for pages approved for `tools.call`: open another chat, or throw why not. */
  openChat?(chatId: string): Promise<void>;
  post(message: HostMessage): void;
}

export interface FileViewerBridge {
  /** Handle one message from the viewer. Unknown or malformed messages are ignored. */
  receive(data: unknown): Promise<void>;
  /** The file changed (for example after a refetch); tell the viewer if its revision is new. */
  fileChanged(file: CanvasTextFileContent | AbsentFile): void;
}

export function viewerFile(file: CanvasTextFileContent): ViewerFile {
  return {
    path: file.path,
    name: file.name,
    content: file.content,
    revision: file.revision,
    truncated: file.truncated,
    writable: file.editable,
  };
}

const ABSENT = "absent";

export function createFileViewerBridge(options: FileViewerBridgeOptions): FileViewerBridge {
  let sent: string | undefined;
  let saving = false;
  let pendingToolCalls = 0;
  const callTools = async (callId: string, calls: readonly PluginPageToolCall[]): Promise<void> => {
    if (!options.callTools) {
      options.post({ type: "promi:tools.result", callId, error: "This page was not approved to use tools" });
      return;
    }
    if (pendingToolCalls >= MAX_PENDING_TOOL_CALLS) {
      options.post({ type: "promi:tools.result", callId, error: "Too many tool calls are already running; wait for one to finish" });
      return;
    }
    pendingToolCalls += 1;
    try {
      options.post({ type: "promi:tools.result", callId, results: await options.callTools(calls) });
    } catch (error) {
      options.post({ type: "promi:tools.result", callId, error: error instanceof Error ? error.message : "The tools could not run" });
    } finally {
      pendingToolCalls -= 1;
    }
  };
  const sendFile = (file: CanvasTextFileContent | AbsentFile): void => {
    if ("absent" in file) {
      sent = ABSENT;
      options.post({ type: "promi:absent", version: FILE_VIEWER_BRIDGE_VERSION, file: { path: file.path, name: file.name } });
      return;
    }
    sent = file.revision;
    options.post({
      type: "promi:file",
      version: FILE_VIEWER_BRIDGE_VERSION,
      capabilities: file.editable ? ["file.read", "file.save"] : ["file.read"],
      file: viewerFile(file),
    });
  };
  const fail = (message: string, code: "failed" | "busy" | "read_only" | "conflict", id?: number): void => {
    options.post({ type: "promi:error", ...(id === undefined ? {} : { requestId: id }), code, message });
  };

  return {
    async receive(data) {
      const toolCall = toolCallMessageSchema.safeParse(data);
      if (toolCall.success) {
        await callTools(toolCall.data.callId, toolCall.data.calls);
        return;
      }
      const openChat = openChatMessageSchema.safeParse(data);
      if (openChat.success) {
        const { callId, chatId } = openChat.data;
        if (!options.openChat) {
          options.post({ type: "promi:chats.result", callId, error: "This page was not approved to open chats" });
          return;
        }
        try {
          await options.openChat(chatId);
          options.post({ type: "promi:chats.result", callId });
        } catch (error) {
          options.post({ type: "promi:chats.result", callId, error: error instanceof Error ? error.message : "The chat could not be opened" });
        }
        return;
      }
      const malformed = z.object({ type: z.literal("promi:tools.call"), callId: z.string().min(1).max(64) }).safeParse(data);
      if (malformed.success) {
        // Answer instead of ignoring, so the page's promise does not wait forever.
        options.post({ type: "promi:tools.result", callId: malformed.data.callId, error: `Each call needs a tool name and an arguments object, at most ${PLUGIN_PAGE_MAX_TOOL_CALLS} per request` });
        return;
      }
      const parsed = viewerMessageSchema.safeParse(data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type !== "promi:save") {
        try {
          sendFile(await options.read());
        } catch (error) {
          fail(error instanceof Error ? error.message : "Could not read the file", "failed", message.requestId);
        }
        return;
      }
      if (saving) {
        fail("A save is already in progress", "busy", message.requestId);
        return;
      }
      saving = true;
      try {
        const before = await options.read();
        if ("absent" in before) {
          fail(`${before.name} does not exist yet, so there is nothing to save over`, "read_only", message.requestId);
          return;
        }
        if (!before.editable) {
          fail(`${before.name} cannot be saved from this viewer`, "read_only", message.requestId);
          return;
        }
        const saved = await options.write(message.content, message.revision);
        sent = saved.revision;
        options.post({ type: "promi:saved", requestId: message.requestId, file: viewerFile(saved) });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Could not save the file";
        // Decide conflict from the file itself rather than the error text.
        const latest = await options.read().catch(() => undefined);
        if (latest && ("absent" in latest || latest.revision !== message.revision)) {
          fail(`${latest.name} changed since it was opened, so it was not saved.`, "conflict", message.requestId);
        } else {
          fail(reason, "failed", message.requestId);
        }
      } finally {
        saving = false;
      }
    },
    fileChanged(file) {
      if (sent !== undefined && ("absent" in file ? ABSENT : file.revision) !== sent) sendFile(file);
    },
  };
}
