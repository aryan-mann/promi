import { afterEach, describe, expect, it, vi } from "vitest";

import { appPageMatcher, coreHasAudioAction, appMediaDevice } from "./media-permissions.js";

describe("Electron media permissions", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const packaged = appPageMatcher({ rendererIndexPath: "/opt/Promi/resources/app/out/renderer/index.html" });
  const dev = appPageMatcher({ devServerUrl: "http://localhost:5173/", rendererIndexPath: "/unused/index.html" });
  const request = { permission: "media", mediaTypes: ["audio"], isMainFrame: true, requestingUrl: "file:///opt/Promi/resources/app/out/renderer/index.html#/chat" };

  it("distinguishes a camera-only request from microphone-only and denies mixed requests", () => {
    expect(appMediaDevice(request, packaged)).toBe("microphone");
    expect(appMediaDevice({ ...request, mediaTypes: ["audio", "video"] }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, mediaTypes: ["video"] }, packaged)).toBe("camera");
    expect(appMediaDevice({ ...request, mediaTypes: ["video"], isMainFrame: false }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, mediaTypes: ["video"], requestingUrl: "https://example.org" }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, mediaTypes: [] }, packaged)).toBeUndefined();
    const { mediaTypes: _omitted, ...unspecified } = request;
    expect(appMediaDevice(unspecified, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, permission: "notifications" }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, isMainFrame: false }, packaged)).toBeUndefined();
  });

  it("refuses plugin pages and other files", () => {
    expect(appMediaDevice({ ...request, requestingUrl: "http://127.0.0.1:4100/plugin-pages/x" }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, requestingUrl: "file:///tmp/evil/index.html" }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, requestingUrl: "not a url" }, packaged)).toBeUndefined();
    expect(appMediaDevice({ ...request, requestingUrl: "http://localhost:5173/#/chat" }, dev)).toBe("microphone");
    expect(appMediaDevice({ ...request, requestingUrl: "http://localhost:4100/" }, dev)).toBeUndefined();
  });

  it("asks the core whether a plugin offers an audio action, and treats failure as no", async () => {
    const fetch = vi.fn(async (url: URL) => {
      expect(url.searchParams.get("token")).toBe("t");
      return new Response(JSON.stringify({ actions: [{ plugin: "p", id: "s", input: "none" }, { plugin: "p", id: "i", input: "audio" }] }));
    });
    vi.stubGlobal("fetch", fetch);
    expect(await coreHasAudioAction({ httpOrigin: "http://127.0.0.1:1", token: "t" })).toBe(true);
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ actions: [{ plugin: "p", id: "s", input: "selection" }] })));
    expect(await coreHasAudioAction({ httpOrigin: "http://127.0.0.1:1", token: "t" })).toBe(false);
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    expect(await coreHasAudioAction({ httpOrigin: "http://127.0.0.1:1", token: "t" })).toBe(false);
    expect(await coreHasAudioAction(undefined)).toBe(false);
  });
});
