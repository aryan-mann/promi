import type { Context } from "@earendil-works/chord/context";
import { defineExtension, defineTool, hook, ToolTask, type ConversationId, type ToolExecutionResult, type TaskId, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";

export type NativeFileRequest = {
  path: string; operation: "read" | "write" | "edit" | "list";
  requestApproval?: boolean;
  content?: string;
  edits?: readonly { oldText: string; newText: string }[];
};
/** Receives the ACTUAL native API; identity and genuine Models are never manufactured. */
export type NativeToolIdentity = Pick<ToolExecutionApi, "conversationId" | "taskId" | "models">;
/** A host may return a bounded virtual text page instead of reopening an untrusted path. */
type ResolvedFile = string | { text: string };
export type NativeToolHost = {
  /** Must canonicalize against the current chat's live trust policy and refuse stale/foreign authority. */
  resolve(request: NativeFileRequest, identity: NativeToolIdentity, context: Context): Promise<ResolvedFile> | ResolvedFile;
  /** Existing protected one-shot worker; never a NodeExecutionEnv.exec/unsandboxed fallback. */
  bash(identity: NativeToolIdentity, command: string, options: {
    signal?: AbortSignal; timeout?: number; onData(chunk: Uint8Array): void;
  }): Promise<{ exitCode: number | null }>;
};

/**
 * Every failed tool result must say something. Some providers reject an error result with no
 * content (Anthropic: "content cannot be empty if `is_error` is true"), and once one is in
 * history every later turn fails. A tool that fails without output or an error diagnostic gets
 * one naming the tool.
 */
export function explainSilentFailure(call: { name: string }, result: ToolExecutionResult): ToolExecutionResult | undefined {
  if (result.isError !== true) return undefined;
  const said = (result.output ?? []).some(item => item.type !== "text" || item.text.trim() !== "")
    || (result.diagnostics ?? []).some(diagnostic => diagnostic.severity === "error" && diagnostic.message.trim() !== "");
  if (said) return undefined;
  return { ...result, diagnostics: [...(result.diagnostics ?? []), { severity: "error" as const, code: "tool_error", message: `${call.name} failed without any output` }] };
}
const explainSilentFailures = hook(ToolTask, { afterTool: (call, result) => explainSilentFailure(call, result) });

/** Essential file tools execute through native implementations, with live host trust before every access. */
export function createHostTools(host: NativeToolHost, options: { prefix?: string; name?: string } = {}) {
  const prefix = options.prefix ?? "";
  const read = createReadTool(), write = createWriteTool(), edit = createEditTool();
  const readTool = defineTool({
    ...read, name: prefix + "read",
    parameters: obj({ path: str(), offset: opt(num()), limit: opt(num()), requestApproval: opt(bool()) }),
    replay: "safe",
    async execute(args, api, context) {
      const path = await host.resolve({ path: args.path, operation: "read", ...(args.requestApproval === undefined ? {} : { requestApproval: args.requestApproval }) }, api, context);
      if (typeof path !== "string") {
        const start = (args.offset ?? 1) - 1;
        const lines = path.text.split("\n");
        if (!Number.isSafeInteger(start) || start < 0 || start >= lines.length ||
            (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1))) throw new Error("Invalid document offset or limit");
        const text = lines.slice(start, args.limit === undefined ? undefined : start + args.limit).join("\n");
        return { output: [{ type: "text" as const, text }] };
      }
      return read.execute({ path, ...(args.offset === undefined ? {} : { offset: args.offset }), ...(args.limit === undefined ? {} : { limit: args.limit }) }, api, context);
    },
  });
  const writeTool = defineTool({
    ...write, name: prefix + "write",
    parameters: obj({ path: str(), content: str(), requestApproval: opt(bool()) }),
    replay: "unsafe",
    async execute(args, api, context) {
      const path = await host.resolve({ path: args.path, operation: "write", content: args.content, ...(args.requestApproval === undefined ? {} : { requestApproval: args.requestApproval }) }, api, context);
      if (typeof path !== "string") throw new Error("Virtual documents are read-only");
      return write.execute({ path, content: args.content }, api, context);
    },
  });
  const editTool = defineTool({
    ...edit, name: prefix + "edit", replay: "unsafe",
    async execute(args, api, context) {
      const path = await host.resolve({ path: args.path, operation: "edit", edits: args.edits }, api, context);
      if (typeof path !== "string") throw new Error("Virtual documents are read-only");
      return edit.execute({ path, edits: args.edits }, api, context);
    },
  });
  const ls = defineTool({
    name: prefix + "ls", description: "List an authorized directory without following symbolic links. Returns at most 500 entries.",
    replay: "safe", parameters: obj({ path: opt(str()) }),
    async execute(args, api, context) {
      if (!api.env) throw new Error("Filesystem environment unavailable");
      const path = await host.resolve({ path: args.path ?? ".", operation: "list" }, api, context);
      if (typeof path !== "string") throw new Error("Virtual documents are not directories");
      const result = await api.env.openDirReader(path, context);
      if (!result.ok) throw result.error;
      try {
        const page = await result.value.next(501, context);
        if (!page.ok) throw page.error;
        const entries = page.value.entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 500);
        return { output: [{ type: "text", text: entries.map((entry) => entry.name + (entry.kind === "directory" ? "/" : entry.kind === "symlink" ? "@" : "")).join("\n") }],
          ...(page.value.entries.length > 500 || !page.value.done ? { diagnostics: [{ severity: "warn", code: "truncated", message: "Directory listing truncated to 500 entries" }] } : {}),
        };
      } finally { await result.value.close(context); }
    },
  });
  const bash = defineTool({
    name: prefix + "bash", description: "Execute a command through the host's protected worker. The default timeout is 600 seconds. Cancellation cannot undo effects already performed.",
    replay: "unsafe", parameters: obj({ usage: opt(str({ description: "Briefly explain the purpose of this command to the user." })), command: str(), timeout: opt(num({ exclusiveMinimum: 0 })) }),
    structuredOutputSchema: obj({ output: str(), truncated: bool(), exit_code: num(), wall_time_seconds: num() }),
    outputLimits: { maxBytes: 50 * 1024, maxLines: 2000, retain: "tail" },
    async execute(args, api, context) {
      const started = performance.now();
      const result = await host.bash(api, args.command, {
        ...(context.abortSignal ? { signal: context.abortSignal } : {}),
        ...(args.timeout === undefined ? {} : { timeout: args.timeout }),
        onData: (chunk) => api.output(chunk),
      });
      const retained = api.retainedOutput();
      const exitCode = result.exitCode ?? 1;
      // Like Pi's own bash: a nonzero exit says so, so a silent failure (grep with no match)
      // never reaches the model as an empty error. Anthropic rejects empty error results.
      return { isError: exitCode !== 0,
        structuredOutput: { output: retained.text, truncated: retained.truncated, exit_code: exitCode, wall_time_seconds: (performance.now() - started) / 1000 },
        ...(exitCode === 0 ? {} : { diagnostics: [{ severity: "error" as const, code: "exit_code", message: `Command exited with code ${exitCode}` }] }),
      };
    },
  });
  return defineExtension({ name: options.name ?? "promi.filesystem", tools: [readTool, writeTool, editTool, ls, bash], hooks: [explainSilentFailures] });
}
