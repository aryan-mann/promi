import { AppRoute } from "../../scripts/app-routes.mjs";

export type AppPath = (typeof AppRoute)[keyof typeof AppRoute];
export type WorkspacePath = Exclude<AppPath, typeof AppRoute.Debug>;

export const WORKSPACE_ROUTE_ID = "/workspace";
export function workspaceRouteId<const Path extends WorkspacePath>(path: Path): `${typeof WORKSPACE_ROUTE_ID}${Path}` {
  return `${WORKSPACE_ROUTE_ID}${path}`;
}
