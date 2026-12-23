import { describe, expect, it } from "vitest";

// The browser launcher runs this plain ESM module without a build.
// @ts-expect-error The launcher helper has no declaration file.
import * as owner from "../../scripts/tailscale-owner.mjs";

const { isOwnedTailscalePeer, localTailscaleOwnerId } = owner;

describe("Tailnet browser owner authorization", () => {
  it("allows only the Tailscale account owning the server node", () => {
    const serverOwner = localTailscaleOwnerId({ Self: { UserID: 123 } });
    expect(isOwnedTailscalePeer(serverOwner, {
      Node: { Name: "laptop.example.ts.net" },
      UserProfile: { ID: 123, LoginName: "ari@example.com" },
    })).toBe(true);
    expect(isOwnedTailscalePeer(serverOwner, {
      Node: { Name: "coworker.example.ts.net" },
      UserProfile: { ID: 456, LoginName: "ari@example.com" },
    })).toBe(false);
  });

  it("fails closed for a missing, invalid, or tagged server owner", () => {
    for (const status of [{ Self: {} }, { Self: { UserID: 0 } }, { Self: { UserID: "123" } }]) {
      expect(localTailscaleOwnerId(status)).toBeUndefined();
    }
    expect(isOwnedTailscalePeer(undefined, { UserProfile: { ID: 123 } })).toBe(false);
  });

  it("rejects peers without a valid account ID, regardless of displayed login", () => {
    for (const profile of [undefined, {}, { ID: 0 }, { ID: "123" }, { ID: 456 }]) {
      expect(isOwnedTailscalePeer(123, { UserProfile: profile })).toBe(false);
    }
  });
});
