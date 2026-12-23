import { assertPageGeneration, generationsMatch, pageGeneration, PasswordRequiredError } from "@promi/client";
export { PasswordRequiredError } from "@promi/client";
import { coreConnectionSchema, type CoreConnection } from "@promi/protocol";
import { saveDraftsBeforeRefresh } from "./refresh-drafts.js";

export interface PromiApi {
  coreConnection(password?: string): Promise<CoreConnection>;
}

declare global {
  interface Window {
    promi?: PromiApi;
  }
}

export const PASSWORD_REQUIRED_EVENT = "promi:password-required";

export function api(): PromiApi {
  const bridge = window.promi;
  if (bridge) return {
    async coreConnection(password?: string): Promise<CoreConnection> {
      try {
        return await bridge.coreConnection(password);
      } catch (error) {
        if (isPasswordRequiredError(error)) window.dispatchEvent(new Event(PASSWORD_REQUIRED_EVENT));
        throw error;
      }
    },
  };

  return {
    async coreConnection(password?: string): Promise<CoreConnection> {
      if (password !== undefined) {
        const login = await fetch("/__promi/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
          cache: "no-store",
        });
        if (!login.ok) throw new Error("That password didn't work. Try again.");
      }
      const response = await fetch("/__promi/connection", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (response.status === 401) {
        window.dispatchEvent(new Event(PASSWORD_REQUIRED_EVENT));
        throw new PasswordRequiredError();
      }
      if (!response.ok) throw new Error("The Promi core connection is unavailable");
      const connection = coreConnectionSchema.parse(await response.json());
      // An older page reached a newer Promi, usually after a restart sent it back to sign-in.
      // The session cookie is already set, so load the matching page instead of asking for a reload.
      if (reloadForUpdate(connection.generation)) return new Promise<never>(() => {});
      assertPageGeneration(connection);
      return connection;
    },
  };
}

export function isPasswordRequiredError(error: unknown): boolean {
  return error instanceof PasswordRequiredError ||
    (error instanceof Error && error.message.endsWith("password_required"));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function conversationOpenErrorMessage(error: unknown): string {
  if (error instanceof Error && error.name === "ZodError") {
    return "Could not load this conversation. Try opening it again.";
  }
  return errorMessage(error);
}

const UPDATE_RELOAD_KEY = "promi:update-reload";

/** Reload once per core generation when this page is from another one; false if it already tried. */
export function reloadForUpdate(generation: string | undefined, page = pageGeneration()): boolean {
  if (generationsMatch(page, generation)) return false;
  const target = generation ?? "unknown";
  try {
    if (window.sessionStorage.getItem(UPDATE_RELOAD_KEY) === target) return false;
    window.sessionStorage.setItem(UPDATE_RELOAD_KEY, target);
    saveDraftsBeforeRefresh();
  } catch { return false; }
  window.location.reload();
  return true;
}
