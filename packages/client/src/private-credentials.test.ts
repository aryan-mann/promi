import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreHttpError, fetchPrivateCredentialSlots, updatePrivateCredentialSlot } from "./index.js";

const connection = { httpOrigin: "http://127.0.0.1:1234", serverId: "00000000-0000-4000-8000-000000000001",
  webSocketUrl: "ws://127.0.0.1:1234/pi", token: "fixture-only-core-token" };
const message = "Could not update the Vault selection. Refresh, unlock the Vault, and try again.";
afterEach(() => vi.unstubAllGlobals());

describe("private credential HTTP failures", () => {
  for (const status of [409, 503]) it(`preserves ${status} without exposing upstream diagnostics`, async () => {
    // Every real HTTP request owns a fresh body. Core's generation-safe transport may
    // inspect a clone of a 409; the private helper never uses that text as its error.
    const responses = [0, 1].map(() => new Response("fixture-only-untrusted-upstream-diagnostic", { status }));
    const observed = responses.map(response => {
      if (!response.body) throw new Error("Missing fixture response body");
      return { response, json: vi.spyOn(response, "json"), text: vi.spyOn(response, "text") };
    });
    const request = vi.fn().mockResolvedValueOnce(responses[0]).mockResolvedValueOnce(responses[1]);
    vi.stubGlobal("fetch", request);
    for (const operation of [() => fetchPrivateCredentialSlots(connection),
      () => updatePrivateCredentialSlot(connection, "model:openai", {
        action: "legacy", context: "a".repeat(64), expectedConfigRevision: 0,
      })]) {
      const error: unknown = await operation().then(() => undefined, value => value);
      expect(error).toBeInstanceOf(CoreHttpError);
      if (!(error instanceof CoreHttpError)) throw new Error("Expected the safe private transport error");
      expect(error.status).toBe(status);
      expect(error.message).toBe(message);
      expect(String(error)).not.toContain("fixture-only-untrusted-upstream-diagnostic");
    }
    expect(request).toHaveBeenCalledTimes(2);
    for (const { response, json, text } of observed) {
      expect(json).not.toHaveBeenCalled(); expect(text).not.toHaveBeenCalled();
      // Response.clone() tees/replaces its body, so inspect the final stream rather
      // than spying on the pre-clone stream object's cancel method.
      expect(response.bodyUsed).toBe(true); expect(response.body?.locked).toBe(false);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing final response stream");
      try { expect(await reader.read()).toEqual({ done: true, value: undefined }); }
      finally { reader.releaseLock(); }
    }
  });
});
