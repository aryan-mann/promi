import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";

import { AppRoute } from "../../scripts/app-routes.mjs";
import { WORKSPACE_ROUTE_ID, type AppPath } from "./app-route-ids.js";
import { App } from "./App.js";
import {
  AutomationsRoutePage,
  ConversationPage,
  DebugUnavailablePage,
  InvalidLinkPage,
  NotFoundPage,
  ProjectRoutePage,
  SettingsRoutePage,
} from "./route-pages.js";

const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: NotFoundPage,
  errorComponent: InvalidLinkPage,
});

// Keep the connection and workspace state mounted across product routes.
const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: WORKSPACE_ROUTE_ID,
  validateSearch: z.looseObject({ chat: z.string().trim().min(1).max(256).optional() }),
  component: App,
  errorComponent: InvalidLinkPage,
});
// Every shared page path is registered here, and the key must match the route's actual path.
const appRoutes = {
  [AppRoute.Chat]: createRoute({ getParentRoute: () => workspaceRoute, path: AppRoute.Chat, component: ConversationPage }),
  // Legacy onboarding links redirect to Main Chat from within the workspace.
  [AppRoute.Onboarding]: createRoute({ getParentRoute: () => workspaceRoute, path: AppRoute.Onboarding, component: ConversationPage }),
  [AppRoute.Automations]: createRoute({ getParentRoute: () => workspaceRoute, path: AppRoute.Automations, component: AutomationsRoutePage }),
  [AppRoute.Settings]: createRoute({ getParentRoute: () => workspaceRoute, path: AppRoute.Settings, validateSearch: z.object({ section: z.string().optional().catch(undefined), view: z.string().optional().catch(undefined) }), component: SettingsRoutePage }),
  [AppRoute.Project]: createRoute({ getParentRoute: () => workspaceRoute, path: AppRoute.Project, component: ProjectRoutePage }),
  // The local server normally handles this page without mounting the workspace.
  [AppRoute.Debug]: createRoute({ getParentRoute: () => rootRoute, path: AppRoute.Debug, component: DebugUnavailablePage }),
} satisfies {
  [Path in AppPath]: { types: {
    fullPath: Path;
    id: Path extends typeof AppRoute.Debug ? Path : `${typeof WORKSPACE_ROUTE_ID}${Path}`;
  } };
};

const { [AppRoute.Debug]: debugRoute, ...workspacePages } = appRoutes;
const routeTree = rootRoute.addChildren([workspaceRoute.addChildren(workspacePages), debugRoute]);

export function createAppRouter(history: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    notFoundMode: "root",
    defaultPendingMs: 0,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
