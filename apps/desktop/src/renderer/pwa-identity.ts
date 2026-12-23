import { pageGeneration, checkPasswordResponse } from "@promi/client";
import {
  pwaIdentityStateSchema,
  pwaLoginAppearanceSchema,
  pwaIdentityUpdateSchema,
  type PwaIdentityState,
} from "@promi/protocol";
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

const ENDPOINT = "/__promi/pwa/identity";
const errorSchema = z.object({ message: z.string().optional() });

async function readResponse(response: Response): Promise<PwaIdentityState> {
  await checkPasswordResponse(response);
  const value: unknown = await response.json();
  if (!response.ok) {
    const error = errorSchema.safeParse(value);
    throw new Error(error.success && error.data.message
      ? error.data.message
      : `App identity request failed (${response.status}).`);
  }
  return pwaIdentityStateSchema.parse(value);
}

export function pwaIdentityOptions() {
  return queryOptions({
    queryKey: ["browser-host", location.origin, "pwa-identity"] as const,
    queryFn: async () => readResponse(await fetch(ENDPOINT, { credentials: "same-origin", cache: "no-store" })),
    // Host-owned settings have no core Socket.IO feed. Reopening/focusing reads their revision.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

export function loginAppearanceOptions() {
  return queryOptions({
    queryKey: ["browser-host", location.origin, "login-appearance"] as const,
    queryFn: async () => {
      const response = await fetch("/__promi/pwa/login", { credentials: "omit", cache: "no-store" });
      if (!response.ok) throw new Error("Login appearance is unavailable");
      return pwaLoginAppearanceSchema.parse(await response.json());
    },
    staleTime: 0,
    retry: false,
  });
}

export async function savePwaIdentity(input: z.infer<typeof pwaIdentityUpdateSchema>): Promise<PwaIdentityState> {
  const generation = pageGeneration();
  return readResponse(await fetch(ENDPOINT, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(generation ? { "X-Promi-Generation": generation } : {}) },
    body: JSON.stringify(pwaIdentityUpdateSchema.parse(input)),
  }));
}

export async function uploadPwaLoginImage(file: File, expectedRevision: string): Promise<PwaIdentityState> {
  if (file.size > 5 * 1024 * 1024) throw new Error("Choose an image of 5 MiB or less.");
  const generation = pageGeneration();
  return readResponse(await fetch(ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/octet-stream", "X-Promi-Identity-Revision": expectedRevision,
      ...(generation ? { "X-Promi-Generation": generation } : {}) },
    body: file,
  }));
}

let browserTitleName: string | undefined;
let browserTitleAttentionCount = 0;

function renderBrowserTitle(): void {
  const name = browserTitleName ??= document.title;
  const title = browserTitleAttentionCount > 0 ? `(${browserTitleAttentionCount}) ${name}` : name;
  if (document.title !== title) document.title = title;
}

/** Reflect the Chats badge without changing the installed app name or desktop window title. */
export function setBrowserTabAttentionCount(count: number): void {
  if (window.promi) return;
  browserTitleAttentionCount = count;
  renderBrowserTitle();
}

/** Refresh page branding without reloading the app or changing any installed-PWA state. */
export function applyPwaIdentity(state: PwaIdentityState): void {
  browserTitleName = state.identity.name;
  renderBrowserTitle();
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", state.identity.name);
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')) {
    const url = new URL(link.href);
    url.searchParams.set("v", state.revision);
    link.href = url.href;
  }
}
