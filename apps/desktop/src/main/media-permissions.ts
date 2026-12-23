import { pathToFileURL } from "node:url";

/** Promi denies media requests except single-purpose requests by its own main frame.
 * Audio still requires an enabled action; camera requests require an explicit prompt. */
export interface PermissionRequestFacts {
  readonly permission: string;
  /** For `media`: what is being asked for. Missing means Chromium did not say. */
  readonly mediaTypes?: readonly string[];
  readonly isMainFrame: boolean;
  readonly requestingUrl: string;
}

/** Mixed or unspecified types must never inherit a single-device grant. */
export function appMediaDevice(request: PermissionRequestFacts, isAppPage: (url: string) => boolean) {
  if (request.permission !== "media" || !request.isMainFrame || !isAppPage(request.requestingUrl)) return;
  const types = request.mediaTypes;
  if (!types?.length) return;
  if (types.every(type => type === "audio")) return "microphone";
  if (types.every(type => type === "video")) return "camera";
}

/**
 * The app page is the renderer's own `index.html` (packaged) or the dev server's origin. Anything
 * else, such as a plugin page served by the core, is not.
 */
export function appPageMatcher(options: { devServerUrl?: string; rendererIndexPath: string }): (url: string) => boolean {
  if (options.devServerUrl) {
    const origin = new URL(options.devServerUrl).origin;
    return (url) => {
      try { return new URL(url).origin === origin; }
      catch { return false; }
    };
  }
  const index = pathToFileURL(options.rendererIndexPath).pathname;
  return (url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "file:" && parsed.pathname === index;
    } catch { return false; }
  };
}

/** Whether an active plugin offers an action that records audio. Any failure means no. */
export async function coreHasAudioAction(connection: { httpOrigin: string; token: string } | undefined): Promise<boolean> {
  if (!connection) return false;
  try {
    const url = new URL("/app/plugins/composer-actions", connection.httpOrigin);
    url.searchParams.set("token", connection.token);
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("actions" in body) || !Array.isArray(body.actions)) return false;
    return body.actions.some((action: unknown) =>
      typeof action === "object" && action !== null && "input" in action && action.input === "audio");
  } catch {
    return false;
  }
}
