import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it.each([
  { response: () => new Response("PRIVATE-TOKEN-RESPONSE", { status: 400 }) },
  { response: () => new Response("PRIVATE-TOKEN-RESPONSE", { status: 200 }) },
  { response: () => { throw new Error("PRIVATE-TOKEN-RESPONSE"); } },
])("native Anthropic refresh redacts response bodies and nested fetch errors", async ({ response }) => {
  const oauth = anthropicProvider().auth.oauth;
  if (!oauth) throw new Error("Missing native OAuth");
  vi.stubGlobal("fetch", vi.fn(response));
  await expect(oauth.refresh({ type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: 0 }, new AbortController().signal))
    .rejects.toThrow(/Anthropic token refresh/);
  try {
    await oauth.refresh({ type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: 0 }, new AbortController().signal);
  } catch (error) {
    expect(String(error)).not.toContain("PRIVATE-TOKEN-RESPONSE");
    expect(String(error)).not.toContain("fixture-refresh");
  }
});

it("native Anthropic refresh keeps the genuine credential and cancellation contract", async () => {
  const oauth = anthropicProvider().auth.oauth;
  if (!oauth) throw new Error("Missing native OAuth");
  const fetch = vi.fn(async (_input, init?: RequestInit) => {
    expect(JSON.parse(String(init?.body))).toMatchObject({ grant_type: "refresh_token", refresh_token: "fixture-refresh" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    return Response.json({ access_token: "fixture-new-access", refresh_token: "fixture-rotated", expires_in: 3600 });
  });
  vi.stubGlobal("fetch", fetch);
  const credential = await oauth.refresh({ type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: 0 }, new AbortController().signal);
  expect(credential).toMatchObject({ type: "oauth", access: "fixture-new-access", refresh: "fixture-rotated" });
  expect(credential.expires).toBeGreaterThan(Date.now());
});
