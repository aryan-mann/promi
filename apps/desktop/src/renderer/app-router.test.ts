// @vitest-environment happy-dom

import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { AppRoute, isAppPagePath } from "../../scripts/app-routes.mjs";
import { normalizeFileRoute } from "./app-history.js";
import { automationView, pageEntry, pageExit, settingsOverAutomations, showAutomation } from "./workspace-page.js";
import { createAppRouter } from "./app-router.js";

async function openRoute(href: string, server = false) {
  const history = createMemoryHistory({ initialEntries: [href] });
  const router = createAppRouter(history);
  if (server) router.update({ isServer: true });
  await router.load();
  return { router, history };
}

function leaf(router: ReturnType<typeof createAppRouter>) {
  return router.state.matches.at(-1);
}

describe("application navigation", () => {
  it("serves every registered page path without serving HTML for APIs or assets", async () => {
    for (const path of Object.values(AppRoute)) {
      const href = path.replace("$projectId", "example-project");
      expect(isAppPagePath(href)).toBe(true);
      const { router } = await openRoute(href);
      expect(leaf(router)?.fullPath).toBe(path);
    }
    for (const path of ["/settings/unknown", "/projects/", "/app/settings", "/assets/missing.js"]) {
      expect(isAppPagePath(path)).toBe(false);
    }
  });

  it("opens chat deep links with validated search and preserves unrelated query state", async () => {
    const { router } = await openRoute("/?chat=first&theme=dark");
    expect(leaf(router)?.routeId).toBe("/workspace/");
    expect(leaf(router)?.search).toMatchObject({ chat: "first", theme: "dark" });
    await router.navigate({
      to: "/",
      search: (current) => ({ ...current, chat: "chat with spaces" }),
    });
    expect(router.state.location.pathname).toBe("/");
    expect(leaf(router)?.search).toMatchObject({ chat: "chat with spaces", theme: "dark" });
  });

  it("retains the workspace route across automations, Profile, and chat back/forward navigation", async () => {
    const { router, history } = await openRoute("/?chat=first");
    await router.navigate({ to: "/automations", search: {} });
    expect(leaf(router)?.routeId).toBe("/workspace/automations");
    expect(leaf(router)?.search).toEqual({});
    expect(router.buildLocation({ to: "/", search: { chat: "completed" } }).href).toBe(
      "/?chat=completed",
    );
    await router.navigate({ to: "/onboard", search: { chat: "profile" } });
    expect(leaf(router)?.routeId).toBe("/workspace/onboard");
    expect(router.state.matches.map((match) => match.routeId)).toContain("/workspace");
    history.back();
    await router.load();
    expect(leaf(router)?.routeId).toBe("/workspace/automations");
    history.back();
    await router.load();
    expect(leaf(router)?.search).toMatchObject({ chat: "first" });
    history.forward();
    await router.load();
    expect(leaf(router)?.routeId).toBe("/workspace/automations");
  });

  it("opens Settings directly and returns to the previous workspace page", async () => {
    const direct = await openRoute("/settings");
    expect(leaf(direct.router)?.routeId).toBe("/workspace/settings");
    const { router, history } = await openRoute("/?chat=first");
    await router.navigate({ to: "/settings", search: {} });
    expect(leaf(router)?.routeId).toBe("/workspace/settings");
    history.back();
    await router.load();
    expect(router.state.location.href).toBe("/?chat=first");
  });

  it.each([
    ["/?chat=first", pageEntry("first", undefined)],
    ["/projects/project-123", pageEntry(undefined, "project-123")],
    ["/automations", settingsOverAutomations],
  ] as const)("closes nested Settings back to %s, including after Back", async (href, state) => {
    const { router, history } = await openRoute(href);
    await router.navigate({ to: AppRoute.Settings, search: {}, state });
    await router.navigate({ to: AppRoute.Settings, search: { section: "extensions" }, state: true });
    await router.navigate({ to: AppRoute.Settings, search: { section: "extensions", view: "voice" }, state: true });
    history.back();
    await router.load();
    await router.navigate({ ...pageExit(router.state.location.state), replace: true });
    expect(router.state.location.href).toBe(href);
  });

  it("closes a direct Settings link inside Promi, never to a supplied URL", async () => {
    const { router } = await openRoute("/settings?view=voice");
    expect(pageExit(undefined)).toEqual(pageExit({ pageOrigin: { to: "https://example.org" } }));
    await router.navigate({ ...pageExit(router.state.location.state), replace: true });
    expect(router.state.location.href).toBe("/");
  });

  it.each([
    ["/?chat=first", pageEntry("first", undefined)],
    ["/projects/project-123", pageEntry(undefined, "project-123")],
  ] as const)("returns through Settings and automation details back to %s", async (href, state) => {
    const { router } = await openRoute(href);
    await router.navigate({ to: AppRoute.Automations, search: {}, state });
    const detail = { kind: "details", id: "briefing" } as const;
    await router.navigate({ to: AppRoute.Automations, state: showAutomation(detail), replace: true });
    await router.navigate({ to: AppRoute.Settings, search: { view: "voice" }, state: settingsOverAutomations });
    await router.navigate({ ...pageExit(router.state.location.state), replace: true });
    expect(router.state.location.href).toBe("/automations");
    expect(automationView(router.state.location.state)).toEqual(detail);
    await router.navigate({ ...pageExit(router.state.location.state), replace: true });
    expect(router.state.location.href).toBe(href);
  });

  it("follows Settings breadcrumb destinations and preserves their browser history", async () => {
    const { router, history } = await openRoute("/settings");
    await router.navigate({ to: AppRoute.Settings, search: { section: "general" } });
    await router.navigate({ to: AppRoute.Settings, search: { section: "general", view: "general" } });
    expect(leaf(router)?.search).toMatchObject({ section: "general", view: "general" });
    history.back();
    await router.load();
    expect(router.state.location.href).toBe("/settings?section=general");
    history.back();
    await router.load();
    expect(router.state.location.href).toBe("/settings");
    history.forward();
    await router.load();
    expect(leaf(router)?.search).toMatchObject({ section: "general" });
    const direct = await openRoute("/settings?section=general&view=appearance");
    expect(leaf(direct.router)?.search).toMatchObject({ section: "general", view: "appearance" });
  });

  it("opens project deep links inside the persistent workspace without turning them into chat URLs", async () => {
    const { router } = await openRoute("/projects/project-123");
    expect(leaf(router)?.routeId).toBe("/workspace/projects/$projectId");
    expect(leaf(router)?.params).toMatchObject({ projectId: "project-123" });
    expect(router.state.matches.map((match) => match.routeId)).toContain("/workspace");
    await router.navigate({ to: "/", search: { chat: "thread-456" } });
    expect(leaf(router)?.routeId).toBe("/workspace/");
    expect(leaf(router)?.search).toMatchObject({ chat: "thread-456" });
  });

  it("replaces canonical selections without inserting another history entry", async () => {
    const { router, history } = await openRoute("/automations");
    await router.navigate({ to: "/", search: {} });
    await router.navigate({ to: "/", search: { chat: "latest" }, replace: true });
    history.back();
    await router.load();
    expect(leaf(router)?.routeId).toBe("/workspace/automations");
  });

  it("does not turn the debugger or an unknown path into a chat", async () => {
    const debug = await openRoute("/debug?chat=first", true);
    expect(leaf(debug.router)?.routeId).toBe("/debug");
    expect(debug.router.state.matches.map((match) => match.routeId)).not.toContain("/workspace");
    expect(renderToStaticMarkup(createElement(RouterProvider, { router: debug.router }))).toContain(
      "Transcript debugger unavailable",
    );
    const unknown = await openRoute("/does-not-exist?chat=first", true);
    expect(unknown.router.state.location.pathname).toBe("/does-not-exist");
    expect(
      renderToStaticMarkup(createElement(RouterProvider, { router: unknown.router })),
    ).toContain("Page not found");
  });

  it("rejects malformed chat identities rather than silently selecting or creating another chat", async () => {
    const { router } = await openRoute("/?chat=%7B%22id%22%3A%22first%22%7D", true);
    expect(router.state.matches.some((match) => match.status === "error")).toBe(true);
    expect(router.state.location.pathname).toBe("/");
    expect(renderToStaticMarkup(createElement(RouterProvider, { router }))).toContain(
      "Could not open this page",
    );
  });

  it("normalizes old Electron links without mixing old and new chat IDs", () => {
    expect(normalizeFileRoute("file:///Promi/index.html?chat=old#/onboard")).toBe(
      "/Promi/index.html#/onboard?chat=old",
    );
    expect(normalizeFileRoute("file:///Promi/index.html?chat=old&theme=dark#/?chat=new")).toBe(
      "/Promi/index.html#/?chat=new&theme=dark",
    );
  });
});
