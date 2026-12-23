import { pluginHttp, reviewHttp } from "@promi/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { deleteAutomation, resolvePluginPanelFile, runAutomation, updateAutomation, updateChatSecurity } from "./index.js";

const connection = {
  httpOrigin: "http://127.0.0.1:1234", webSocketUrl: "ws://127.0.0.1:1234/pi",
  serverId: crypto.randomUUID(), token: crypto.randomUUID(),
};
afterEach(() => vi.unstubAllGlobals());

it("keeps encoded separators in their own ID and matches only the complete operation", async () => {
  const ids = ["chat/a", "tools%2Fone", "view?#"] as const;
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { pathname } = new URL(input);
    expect(pathname).toBe("/app/sessions/chat%2Fa/plugin-panels/tools%252Fone/view%3F%23");
    expect(pluginHttp.panel.match(init.method, pathname)?.map(decodeURIComponent)).toEqual(ids);
    expect(pluginHttp.panel.match("POST", pathname)).toBeUndefined();
    expect(pluginHttp.panel.match("GET", pathname + "/extra")).toBeUndefined();
    expect(pluginHttp.panel.match("GET", pathname.replace("chat%2Fa", ""))).toBeUndefined();
    expect(init.body).toBeUndefined();
    return Response.json({ path: "/panel", exists: true });
  });
  await expect(resolvePluginPanelFile(connection, ...ids)).resolves.toEqual({ path: "/panel", exists: true });
  // A literal POST subresource is still a valid comment ID for the other methods.
  const path = "/app/sessions/a/review-comments/status";
  expect(reviewHttp.status.match("POST", path)).toEqual(["a"]);
  expect(reviewHttp.update.match("POST", path)).toBeUndefined();
  expect(reviewHttp.update.match("PATCH", path)).toEqual(["a", "status"]);
});

it("keeps automation revisions, optional run bodies and conflict delivery without retrying", async () => {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    calls.push([new URL(input).pathname, init.method, new Headers(init.headers).get("If-Match"), init.body]);
    return init.method === "DELETE" ? new Response(null, { status: 204 })
      : Response.json({ error: "Changed elsewhere" }, { status: 409 });
  });
  await expect(updateAutomation(connection, "a/b", { enabled: true }, 4)).rejects.toThrow("Changed elsewhere");
  await expect(runAutomation(connection, "a/b", 5)).rejects.toThrow("Changed elsewhere");
  await expect(runAutomation(connection, "a/b", 6, {})).rejects.toThrow("Changed elsewhere");
  await deleteAutomation(connection, "a/b", 7);
  expect(calls).toEqual([
    ["/app/automations/a%2Fb", "PATCH", '"4"', '{"enabled":true}'],
    ["/app/automations/a%2Fb/run", "POST", '"5"', undefined],
    ["/app/automations/a%2Fb/run", "POST", '"6"', '{"arguments":{}}'],
    ["/app/automations/a%2Fb", "DELETE", '"7"', undefined],
  ]);
});

it("leaves chat-policy validation to the host, preserving the original body and conflict status", async () => {
  const update = { revision: 7, policies: {}, unexpected: true };
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    requests.push([new URL(input).pathname, init.method, init.body]);
    return Response.json({ error: "Changed elsewhere" }, { status: 409 });
  });
  await expect(updateChatSecurity(connection, "chat/one", update)).rejects.toMatchObject({
    name: "CoreHttpError", status: 409, message: "Changed elsewhere",
  });
  expect(requests).toEqual([["/app/chats/chat%2Fone/security", "PUT", JSON.stringify(update)]]);
});
