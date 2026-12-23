// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { applyPwaIdentity, setBrowserTabAttentionCount } from "./pwa-identity.js";

it("prefixes the host-configured title only while there are chats needing attention", () => {
  document.title = "Promi Studio";
  const meta = document.createElement("meta");
  meta.name = "apple-mobile-web-app-title";
  document.head.append(meta);
  try {
    setBrowserTabAttentionCount(3);
    expect(document.title).toBe("(3) Promi Studio");
    applyPwaIdentity({
      identity: { name: "Promi Work", accentColor: "#c99776", iconColor: null, loginBackgroundUrl: null },
      revision: "a".repeat(64), configured: true,
    });
    expect(document.title).toBe("(3) Promi Work");
    expect(meta.content).toBe("Promi Work");
    setBrowserTabAttentionCount(1);
    expect(document.title).toBe("(1) Promi Work");
    setBrowserTabAttentionCount(0);
    expect(document.title).toBe("Promi Work");
    vi.stubGlobal("promi", { coreConnection: vi.fn() });
    setBrowserTabAttentionCount(7);
    expect(document.title).toBe("Promi Work");
  } finally {
    vi.unstubAllGlobals();
    meta.remove();
  }
});
