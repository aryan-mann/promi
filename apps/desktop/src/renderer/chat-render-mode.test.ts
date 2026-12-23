import { describe, expect, it } from "vitest";

import { resolveChatView } from "./chat-render-mode.js";

describe("chat view resolution", () => {
  it("uses this device's default display mode", () => {
    expect(resolveChatView({})).toEqual({ renderMode: "default" });
    expect(resolveChatView({ deviceDisplayMode: "simple" })).toEqual({ renderMode: "simple" });
  });

  it("lets a chat's /display choice override the device default", () => {
    expect(resolveChatView({ deviceDisplayMode: "simple", displayMode: "default" })).toEqual({ renderMode: "default" });
    expect(resolveChatView({ displayMode: "simple" })).toEqual({ renderMode: "simple" });
  });
});
