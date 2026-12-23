import { checkPasswordResponse, pageGeneration } from "@promi/client";
import { tailscaleSharingStatusSchema, tailscaleSharingUpdateSchema, type TailscaleSharingStatus, type TailscaleSharingUpdate } from "@promi/protocol";
import { queryOptions } from "@tanstack/react-query";

const ENDPOINT = "/__promi/sharing";
async function readResponse(response: Response, allowUnsupported = false): Promise<TailscaleSharingStatus> {
  await checkPasswordResponse(response);
  if (allowUnsupported && response.status === 404) return {
    supported: false, revision: "unsupported", enabled: false, allowedLogin: "", origin: null, state: "off",
    message: "This launcher does not offer remote access settings. Adopting the updated local production launcher is a separate restart.",
  };
  if (!response.ok) throw new Error("Remote access request failed. Refresh its status before trying again.");
  return tailscaleSharingStatusSchema.parse(await response.json());
}
export function tailscaleSharingOptions() {
  return queryOptions({
    queryKey: ["browser-host", location.origin, "tailscale-sharing"] as const,
    queryFn: async () => readResponse(await fetch(ENDPOINT, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000) }), true),
    staleTime: 0, refetchOnWindowFocus: true, retry: false,
  });
}
export async function saveTailscaleSharing(input: TailscaleSharingUpdate): Promise<TailscaleSharingStatus> {
  const generation = pageGeneration();
  return readResponse(await fetch(ENDPOINT, {
    method: "PUT", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/json", ...(generation ? { "X-Promi-Generation": generation } : {}) },
    body: JSON.stringify(tailscaleSharingUpdateSchema.parse(input)),
    // A timed-out mutation may have succeeded; never retry it automatically.
    signal: AbortSignal.timeout(60_000),
  }));
}
