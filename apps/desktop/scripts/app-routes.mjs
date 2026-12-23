// @ts-check

/** Shared by the plain-Node launchers and the typed renderer. API paths do not belong here. */
export const AppRoute = Object.freeze(/** @type {const} */ ({
  Chat: "/",
  Onboarding: "/onboard",
  Automations: "/automations",
  Settings: "/settings",
  Project: "/projects/$projectId",
  Debug: "/debug",
}));

const pageSegments = Object.values(AppRoute).map((path) => path.split("/"));

/** @param {string} pathname */
export function isAppPagePath(pathname) {
  if (pathname === AppRoute.Chat) return true;
  if (!pathname.startsWith("/")) return false;
  const segments = pathname.replace(/\/$/, "").split("/");
  return pageSegments.some((pattern) => pattern.length === segments.length && pattern.every((part, index) =>
    part.startsWith("$") ? Boolean(segments[index]) : part === segments[index]));
}
