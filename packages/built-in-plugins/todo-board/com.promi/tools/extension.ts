import { defineExtension, defineTool, type NativePluginFactory } from "@promi/runtime/plugins";
import { createBoard, BoardSchema } from "./data.ts";

/** Native tools only. The host authenticates the invocation; arguments never select a store or caller. */
const plugin: NativePluginFactory = (host) => {
  if (host.source.plugin !== "todo-board" || host.info.host !== "promi" || host.info.nativeContract !== 1) {
    throw new Error("Todo board requires its native Promi source");
  }
  // Inventory is pure: neither loading nor approving code opens the board.
  const definitions = createBoard().tools;
  return defineExtension({
    name: "plugin.todo-board",
    tools: definitions.map((definition) => defineTool({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      structuredOutputSchema: BoardSchema,
      callers: ["model", "tools"],
      replay: "unsafe",
      ...(definition.write === false ? {} : { executionMode: "sequential" as const }),
      async execute(args, api, context) {
        const metadata = await host.call(api, "todo-board.metadata", null, context);
        if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)
          || typeof metadata.stateDir !== "string" || typeof metadata.fromPage !== "boolean"
          || !(metadata.chatId === null || typeof metadata.chatId === "string")) {
          throw new Error("Native Todo board metadata is unavailable");
        }
        context.abortSignal?.throwIfAborted();
        // Recheck the source incarnation after the asynchronous host call and before synchronous SQL.
        host.settings();
        const board = createBoard(metadata.stateDir);
        const tool = board.tools.find((item) => item.name === definition.name);
        if (!tool) throw new Error("Unknown Todo board tool");
        const result = tool.execute(args, {
          fromPage: metadata.fromPage,
          ...(metadata.chatId === null ? {} : { chatId: metadata.chatId }),
        });
        return {
          output: result.content,
          // JSON normalization omits the old optional archivedAt: undefined field, not board data.
          structuredOutput: JSON.parse(JSON.stringify(result.structuredContent)),
          details: result.details,
        };
      },
    })),
  });
};
export default plugin;
