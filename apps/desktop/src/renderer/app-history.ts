import { createBrowserHistory, createHashHistory } from "@tanstack/react-router";

/** Move legacy file:// query parameters inside the hash before using hash history. */
export function normalizeFileRoute(input: string): string {
  const url = new URL(input);
  const route = new URL(url.hash.slice(1) || "/", "http://promi.invalid");
  const search = new URLSearchParams(url.search);
  for (const [key, value] of route.searchParams) search.set(key, value);
  route.search = search.toString();
  return `${url.pathname}#${route.pathname}${route.search}${route.hash}`;
}

export function createAppHistory() {
  if (window.location.protocol !== "file:") return createBrowserHistory();
  if (window.location.search) {
    // TanStack hash history also reads the outer query. Normalize it once so a later
    // ?chat= change cannot accidentally combine the old and new chat identities.
    const history = createBrowserHistory();
    history.replace(normalizeFileRoute(window.location.href));
    history.flush();
    history.destroy();
  }
  return createHashHistory();
}
