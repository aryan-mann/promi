import { CallToolResultSchema, ReadResourceResultSchema } from "@modelcontextprotocol/core";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { mcpAppRequestSchema, type McpAppRequest, type McpAppView } from "@promi/protocol";

export { PostMessageTransport };

/** Each frame receives only its own tool invocation. No MCP client is delegated to the page. */
export function createMcpAppBridge(view: Pick<McpAppView, "arguments" | "result" | "viewToken" | "serverResources">, onError: () => void,
  request: (input: McpAppRequest, signal: AbortSignal) => Promise<unknown>) {
  const result = CallToolResultSchema.parse(view.result);
  const bridge = new AppBridge(null, { name: "Promi", version: "1" }, {
    serverTools: {}, ...(view.serverResources ? { serverResources: {} } : {}),
  });
  bridge.oncalltool = async ({ name, arguments: args }, { mcpReq }) => CallToolResultSchema.parse(await request(
    mcpAppRequestSchema.parse({ method: "tools/call", viewToken: view.viewToken, name, arguments: args }), mcpReq.signal,
  ));
  if (view.serverResources) {
    bridge.onreadresource = async ({ uri }, { mcpReq }) => ReadResourceResultSchema.parse(await request(
      mcpAppRequestSchema.parse({ method: "resources/read", viewToken: view.viewToken, uri }), mcpReq.signal,
    ));
  }
  bridge.oninitialized = () => {
    bridge.oninitialized = undefined;
    void bridge.sendToolInput({ arguments: view.arguments }).then(() => bridge.sendToolResult(result)).catch(onError);
  };
  return bridge;
}
