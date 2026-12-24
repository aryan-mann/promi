import { describe, expect, it } from "vitest";
import { macAssets, macFeed } from "../../scripts/mac-update.mjs";
import { macUpdate } from "./mac-release.js";

describe("Mac release selection", () => {
  const files = macAssets("1.10.0", "arm64");
  const data = {
    tag_name: "v1.10.0", draft: false, prerelease: false,
    assets: [files.dmg, files.zip, files.feed].map(name => ({ name, size: 123, state: "uploaded" })),
  };

  it("pins a newer build and its ZIP to the correct tag, repo and architecture", () => {
    const update = macUpdate(data, "1.9.9", "arm64");
    const base = "https://github.com/aryan-mann/promi/releases/download/v1.10.0/";
    expect(update).toMatchObject({ kind: "available", feedUrl: base + "releases-darwin-arm64.json" });
    const feed = macFeed("1.10.0", "arm64", "4".repeat(64), 123);
    expect(feed.currentRelease).toBe("1.10.0");
    expect(feed.releases[0]?.updateTo).toMatchObject({
      version: "1.10.0", url: base + "Promi-1.10.0-arm64.zip", size: 123, sha256: "4".repeat(64),
    });
    expect(macUpdate(data, "1.10.0", "arm64").kind).toBe("current");
    expect(macUpdate(data, "2.0.0", "arm64").kind).toBe("current");
  });

  it("waits for complete releases and refuses ambiguous or unsupported targets", () => {
    expect(macUpdate(data, "1.0.0", "x64").kind).toBe("pending");
    for (const assets of [data.assets.slice(1), data.assets.concat(data.assets), data.assets.map(a => ({ ...a, size: 0 }))]) {
      expect(macUpdate({ ...data, assets }, "1.0.0", "arm64").kind).toBe("pending");
    }
    for (const change of [{ tag_name: "v2.0.0/../other" }, { draft: true }, { prerelease: true }]) {
      expect(() => macUpdate({ ...data, ...change }, "1.0.0", "arm64")).toThrow();
    }
    expect(() => macAssets("1.0.0", "ia32")).toThrow();
    expect(() => macFeed("1.0.0", "x64", "unknown", 0)).toThrow();
  });
});
