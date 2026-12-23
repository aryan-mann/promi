import { InMemoryTransport } from "@modelcontextprotocol/client";
import { App } from "@modelcontextprotocol/ext-apps";
import { expect, it, vi } from "vitest";
import { createMcpAppBridge } from "./mcp-app-bridge.js";

it("delivers the originating input and result to an initialized MCP App and forwards its scoped tool and resource calls", async () => {
  const view = { viewToken: "74144087-ab59-468e-a827-fbf14a77c89d", serverResources: true, arguments: { query: "bananas" }, result: { content: [{ type: "text", text: "Three matches" }], structuredContent: { count: 3 } } };
  const app = new App({ name: "fixture", version: "1" }, {}, { autoResize: false });
  const [host, page] = InMemoryTransport.createLinkedPair();
  const received: unknown[] = [];
  const tool = { content: [{ type: "text", text: "echo" }] };
  const resource = { contents: [{ uri: "ref://notes", text: "notes" }] };
  const request = vi.fn().mockResolvedValueOnce(tool).mockResolvedValueOnce(resource);
  const bridge = createMcpAppBridge(view, () => received.push("Delivery failed"), request);
  app.ontoolinput = input => received.push(input);
  app.ontoolresult = result => received.push(result);
  try {
    await bridge.connect(host);
    await app.connect(page);
    await expect.poll(() => received).toEqual([{ arguments: view.arguments }, view.result]);
    expect(app.getHostCapabilities()).toMatchObject({ serverTools: {}, serverResources: {} });
    await expect(app.callServerTool({ name: "echo", arguments: { text: "echo" } })).resolves.toEqual(tool);
    await expect(app.readServerResource({ uri: "ref://notes" })).resolves.toEqual(resource);
    expect(request.mock.calls.map(([input]) => input)).toEqual([
      { method: "tools/call", viewToken: view.viewToken, name: "echo", arguments: { text: "echo" } },
      { method: "resources/read", viewToken: view.viewToken, uri: "ref://notes" },
    ]);
  } finally { await app.close(); await bridge.close(); }
});
