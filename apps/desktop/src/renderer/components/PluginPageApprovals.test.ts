import type { CoreConnection, PluginPageApproval } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginPageApprovals } from "./PluginPageApprovals.js";

const state = vi.hoisted(() => ({ connected: true }));
const connection: CoreConnection = {
  httpOrigin: "http://127.0.0.1:34567", serverId: "00000000-0000-4000-8000-000000000001",
  webSocketUrl: "ws://127.0.0.1:34567/pi", token: "test-token-that-is-deliberately-long-enough",
};
vi.mock("../app-state-query.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app-state-query.js")>(),
  useCoreConnection: () => state.connected ? connection : undefined,
}));

function approval(plugin: string, title: string, fingerprint: string): PluginPageApproval {
  return { plugin, title, fingerprint, id: "page", source: "/private/sample-plugin/ui/page.html",
    permissions: { capabilities: ["scripts"], reason: "Sample page" }, approvedAt: "2026-10-15T00:00:00.000Z" };
}
function render(data?: PluginPageApproval[], error?: Error) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const key = ["plugin-page-approvals", state.connected ? connection.serverId : undefined,
    state.connected ? connection.httpOrigin : undefined];
  if (data) client.setQueryData(key, data);
  if (error) client.getQueryCache().build(client, { queryKey: key }).setState({ status: "error", error });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(PluginPageApprovals, { plugin: "snake" })));
  client.clear();
  return html;
}

beforeEach(() => { state.connected = true; });
describe("per-plugin remembered page access", () => {
  it("shows only this plugin's page names and revoke actions, not permissions or source", () => {
    const html = render([approval("snake", "Snake", "a".repeat(64)), approval("notes", "Private notes", "b".repeat(64)),
      approval("snake", "Score history", "c".repeat(64))]);
    expect(html).toContain("Snake");
    expect(html).toContain("Score history");
    expect(html.match(/data-semantic-id="plugin-page-access"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Revoke access for Snake"');
    expect(html).not.toContain("Private notes");
    expect(html).not.toContain("/private/sample-plugin");
    expect(html).not.toContain("scripts");
    expect(html).not.toContain("Approved source");
  });
  it("has plugin-scoped empty and loading states", () => {
    expect(render([approval("other", "Other", "a".repeat(64))])).toContain("No remembered page access.");
    expect(render()).toContain("Loading access…");
  });
  it("offers retry instead of a misleading empty state when loading fails", () => {
    const html = render(undefined, new Error("Could not load page access"));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not load page access");
    expect(html).toContain("Try again");
    expect(html).not.toContain("No remembered page access.");
  });
  it("disables revocation and explains reconnection without an indefinite spinner", () => {
    state.connected = false;
    const html = render([approval("snake", "Snake", "a".repeat(64))]);
    expect(html).toContain("Connect to manage page access.");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain("Loading access");
  });
});
