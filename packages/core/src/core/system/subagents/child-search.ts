import { defineExtension, defineTool, schema, type Extension, type ToolExecutionApi } from "@promi/runtime/native";
import type { NativeContext } from "@promi/runtime/plugins";
import { join, relative } from "node:path";
import { toolSelectorMatches } from "../../security/tool-policies.js";
import type { NativeSubagents } from "./subagents.js";

/** Native environment-only search. No rg subprocess, ambient fs, inherited shell
 * or external indexing service. Traversal never follows directory symlinks. */
export function createNativeChildFileInfo(children: () => NativeSubagents): Extension {
  return defineExtension({ name: "promi.child-file-info", tools: [defineTool({
    name: "file_info", description: "Read bounded metadata for one file inside this subagent's folders.", replay: "safe",
    parameters: schema.obj({ path: schema.str({ minLength: 1 }) }),
    async execute(args, api, ctx) {
      const proof = await children().proveChild(api.taskId, api.conversationId, api.models);
      if (!proof.tools.includes("file_info") || !api.env) throw new Error("File metadata capability unavailable");
      const path = await children().resolveMetadata(api, args.path);
      const result = await api.env.fileInfo(path, ctx); if (!result.ok) throw result.error;
      proof.guard.assertCurrent(); return { output: [{ type: "text", text: JSON.stringify(result.value) }] };
    },
  })] });
}

export function createNativeChildSearch(children: () => NativeSubagents): Extension {
  type Ctx = NativeContext;
  async function walk(api: ToolExecutionApi, ctx: Ctx, input: string, tool: "find_files" | "grep_files", visit: (path: string, relativePath: string, size: number) => Promise<boolean>) {
    if (!api.env) throw new Error("Child filesystem environment unavailable");
    const root = await children().resolveSearch(api, input, tool);
    const queue = [root]; let examined = 0;
    while (queue.length) {
      ctx.abortSignal?.throwIfAborted();
      if (++examined > 10000) return true;
      const path = queue.shift()!;
      await children().resolveSearch(api, path, tool);
      const stat = await api.env.fileInfo(path, ctx); if (!stat.ok) throw stat.error;
      if (stat.value.kind === "file") { if (await visit(path, relative(root, path) || stat.value.name, stat.value.size)) return true; continue; }
      if (stat.value.kind !== "directory") continue;
      const opened = await api.env.openDirReader(path, ctx); if (!opened.ok) throw opened.error;
      try {
        for (;;) {
          const page = await opened.value.next(256, ctx); if (!page.ok) throw page.error;
          for (const entry of page.value.entries) {
            if (entry.kind === "symlink") continue;
            if (queue.length + examined >= 10000) return true;
            queue.push(join(path, entry.name));
          }
          if (page.value.done) break;
        }
      } finally { await opened.value.close(ctx); }
    }
    return false;
  }
  const find = defineTool({
    name: "find_files", description: "Find files within this subagent's folders. Pattern is a relative-path glob (* and ?); no symlink traversal. Bounded to 10,000 visited entries.", replay: "safe",
    parameters: schema.obj({ pattern: schema.str({ minLength: 1, maxLength: 1000 }), path: schema.opt(schema.str()), limit: schema.opt(schema.int({ minimum: 1, maximum: 1000 })) }),
    async execute(args, api, ctx) {
      const paths: string[] = [];
      const truncated = await walk(api, ctx, args.path ?? ".", "find_files", async (path, relative) => {
        if (toolSelectorMatches(args.pattern, relative)) paths.push(path);
        return paths.length >= (args.limit ?? 200);
      });
      return { output: [{ type: "text", text: JSON.stringify({ paths, truncated }) }] };
    },
  });
  const grep = defineTool({
    name: "grep_files", description: "Search literal text in files within this subagent's folders, optionally case-insensitive and filtered by path glob. Returns paths/line numbers; never runs a shell or evaluates a regex. Files over 512 KiB and binary files are skipped; total input is bounded to 4 MiB.", replay: "safe",
    parameters: schema.obj({ pattern: schema.str({ minLength: 1, maxLength: 1000 }), path: schema.opt(schema.str()), glob: schema.opt(schema.str()), ignoreCase: schema.opt(schema.bool()), limit: schema.opt(schema.int({ minimum: 1, maximum: 1000 })) }),
    async execute(args, api, ctx) {
      const matches: { path: string; line: number; text: string }[] = []; let bytes = 0, skipped = 0;
      const needle = args.ignoreCase ? args.pattern.toLocaleLowerCase() : args.pattern;
      const truncated = await walk(api, ctx, args.path ?? ".", "grep_files", async (path, relative, size) => {
        if (args.glob && !toolSelectorMatches(args.glob, relative)) return false;
        if (size > 512 * 1024) { skipped++; return false; }
        bytes += size; if (bytes > 4 * 1024 * 1024) return true;
        const permitted = await children().resolveSearchRead(api, path);
        const lines = await api.env!.readTextLines(permitted, { maxLines: 10000 }, ctx); if (!lines.ok) throw lines.error;
        if (lines.value.some(line => line.includes("\0"))) { skipped++; return false; }
        for (let i = 0; i < lines.value.length; i++) {
          const line = lines.value[i]!;
          if ((args.ignoreCase ? line.toLocaleLowerCase() : line).includes(needle)) matches.push({ path, line: i + 1, text: line.slice(0, 1000) });
          if (matches.length >= (args.limit ?? 100)) return true;
        }
        return false;
      });
      return { output: [{ type: "text", text: JSON.stringify({ matches, truncated, skipped }) }] };
    },
  });
  return defineExtension({ name: "promi.child-search", tools: [grep, find] });
}
