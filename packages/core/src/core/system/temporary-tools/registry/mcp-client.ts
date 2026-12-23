import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { TEMPORARY_TOOL_CONFIG_RESOURCE_URI } from "../host.js";
import { TEMPORARY_TOOL_TOKEN_HEADER } from "./constants.js";

export async function connectClient(url: URL, token: string, signal?: AbortSignal): Promise<Client> {
  signal?.throwIfAborted();
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { [TEMPORARY_TOOL_TOKEN_HEADER]: token } },
  });
  const client = new Client({ name: "promi-temporary-tools", version: "1.0.0" });
  try {
    await client.connect(transport, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    return client;
  } catch (error) { await client.close().catch(() => undefined); throw error; }
}

export async function exposesConfigResource(client: Client, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  if (!client.getServerCapabilities()?.resources) return false;
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 100; page++) {
      signal?.throwIfAborted();
      const listed = await client.listResources(cursor ? { cursor } : undefined, signal ? { signal } : undefined);
      if (listed.resources.some((resource) => resource.uri === TEMPORARY_TOOL_CONFIG_RESOURCE_URI)) {
        return true;
      }
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
    if (cursor) {
      throw new Error(
        "Temporary tool returned more than 100 resource pages during configuration discovery",
      );
    }
  } catch (error) {
    if (!isMethodNotFound(error)) throw error;
  }

  cursor = undefined;
  try {
    for (let page = 0; page < 100; page++) {
      signal?.throwIfAborted();
      const listed = await client.listResourceTemplates(cursor ? { cursor } : undefined, signal ? { signal } : undefined);
      if (
        listed.resourceTemplates.some(
          (resource) => resource.uriTemplate === TEMPORARY_TOOL_CONFIG_RESOURCE_URI,
        )
      ) {
        return true;
      }
      cursor = listed.nextCursor;
      if (!cursor) return false;
    }
  } catch (error) {
    if (isMethodNotFound(error)) return false;
    throw error;
  }
  throw new Error(
    "Temporary tool returned more than 100 resource-template pages during configuration discovery",
  );
}

function isMethodNotFound(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === -32_601
  );
}
