import type { ModelProviderState } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { hasUsableSelectedModel, shouldShowModelOnboarding } from "./model-onboarding-state.js";

const model: ModelProviderState["models"][number] = {
  id: "chosen", name: "Chosen", available: true, enabled: true, reasoning: false, contextWindow: 32_000,
};
const provider: ModelProviderState = {
  id: "example", name: "Example", enabled: true, configured: true,
  selectedModelId: model.id, supportsApiKey: true, models: [model],
};

describe("model onboarding eligibility", () => {
  it("accepts a usable key-based connection without any OAuth login", () => {
    expect(hasUsableSelectedModel([provider])).toBe(true);
    expect(hasUsableSelectedModel([{ ...provider, usesOAuth: true }])).toBe(true);
  });
  it.each([
    { ...provider, configured: false },
    { ...provider, enabled: false },
    { ...provider, selectedModelId: undefined },
    { ...provider, selectedModelId: "missing" },
    { ...provider, models: [{ ...model, enabled: false }] },
    { ...provider, models: [{ ...model, available: false }] },
    { ...provider, models: [] },
  ])("does not trust a stale/default-only or unavailable selection %#", (unavailable) => {
    expect(hasUsableSelectedModel([unavailable])).toBe(false);
  });
  it("requires no particular provider identity, credential source or sign-in method", () => {
    expect(hasUsableSelectedModel([])).toBe(false);
    expect(hasUsableSelectedModel([{ ...provider, id: "extension-provider", supportsApiKey: false,
      supportsOAuth: false, credentialSource: "Local configuration" }])).toBe(true);
    expect(hasUsableSelectedModel([{ ...provider, configured: false }, { ...provider, id: "usable" }])).toBe(true);
  });
  it("offers setup without hijacking explicit history browsing, active work, approvals or other pages", () => {
    const missing = { conversation: true, ready: false, browsing: false, working: false, waiting: false };
    expect(shouldShowModelOnboarding(missing)).toBe(true);
    for (const change of [{ ready: true }, { browsing: true }, { working: true }, { waiting: true }, { conversation: false }]) {
      expect(shouldShowModelOnboarding({ ...missing, ...change })).toBe(false);
    }
    // A page refresh derives setup from connection state again, not a saved "completed" flag.
    expect(shouldShowModelOnboarding({ ...missing, browsing: true })).toBe(false);
    expect(shouldShowModelOnboarding(missing)).toBe(true);
  });
});
