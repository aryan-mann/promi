// UNRUN. Pure catalogue policy, not execution/confirmation acceptance.
import { describe, expect, it } from "vitest";
import { nativePlatformProductEnabled } from "../src/core/lifecycle/platform-composition.js";
import type { ProductPrincipal } from "../src/core/system/product-tools/tool-contracts.js";
const principal = (change: Partial<ProductPrincipal> = {}): ProductPrincipal => ({
  conversationId: 1, chatId: "catalogue-test", taskId: 2, rootTaskId: 2,
  role: "chat", temporary: false, automation: false, unattended: false, interactive: true,
  source: { id: "pure-catalogue-test", fingerprint: "no-execution" }, ...change,
});
describe("platform catalogue parity (UNRUN)", () => {
  it("offers automations and notify in Main and chats, attended or not", () => {
    for (const unattended of [false, true]) for (const name of ["automations", "notify"]) {
      expect(nativePlatformProductEnabled(name, principal({ role: "main", unattended }))).toBe(true);
      expect(nativePlatformProductEnabled(name, principal({ unattended }))).toBe(true);
    }
  });
  it("keeps automations listed in automation runs; managing definitions is refused per call, not hidden", () => {
    expect(nativePlatformProductEnabled("automations", principal({ automation: true, unattended: true, interactive: false }))).toBe(true);
  });
  it("does not widen the delegated subset or invent product names", () => {
    expect(nativePlatformProductEnabled("automations", principal({ role: "subagent" }))).toBe(false);
    expect(nativePlatformProductEnabled("automations_read", principal())).toBe(false);
    expect(nativePlatformProductEnabled("write", principal())).toBe(false);
  });
});
