import type { ModelProviderState } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { hasUsableSelectedModel, shouldShowModelOnboarding, resolveSetupChoice, setupProviders, modelFamily, disconnectUpdate } from "./model-onboarding-state.js";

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

describe("first chat setup", () => {
  const openai = { ...provider, id: "openai", name: "OpenAI", supportsOAuth: true, configured: false };
  const codex = { ...openai, id: "openai-codex", name: "OpenAI Codex", supportsApiKey: false };

  it("groups OpenAI routes while keeping Codex searchable and respecting method filters", () => {
    const catalog = [codex, openai];
    expect(setupProviders(catalog, "", "All").all).toEqual([openai]);
    expect(setupProviders(catalog, "codex", "Sign in").all).toEqual([codex]);
    expect(setupProviders(catalog, "codex", "API key").all).toEqual([]);
    expect(setupProviders([codex], "", "All").all).toEqual([codex]);
    expect(setupProviders([openai, provider], "chosen", "All").featured[0]).toBe(provider);
    expect(modelFamily({ ...model, name: "GPT-6.3 Astra" })).toBe("Astra");
  });
  it("revalidates the draft against the current catalog when another provider is added", () => {
    const draft = { provider: provider.id, model: model.id };
    expect(resolveSetupChoice([openai, provider], draft)).toEqual({ provider, model });
    expect(resolveSetupChoice([openai], draft)).toBeUndefined();
    expect(resolveSetupChoice([{ ...provider, models: [{ ...model, available: false }] }], draft)).toBeUndefined();
    expect(resolveSetupChoice([{ ...provider, enabled: false }], draft)).toBeUndefined();
  });
  it("keeps the handoff while the first greeting races the catalogue but yields to approvals", () => {
    const handoff = { conversation: true, browsing: false, ready: false, working: true, waiting: false, startingChat: true };
    expect(shouldShowModelOnboarding(handoff)).toBe(true);
    expect(shouldShowModelOnboarding({ ...handoff, ready: true })).toBe(true);
    expect(shouldShowModelOnboarding({ ...handoff, waiting: true })).toBe(false);
    expect(shouldShowModelOnboarding({ ...handoff, startingChat: false, ready: true })).toBe(false);
  });
});

describe("disconnect from the model picker", () => {
  it.each(["OAuth", "stored"])("removes the saved %s credential and blocks fallback authentication", credentialSource => {
    expect(disconnectUpdate({ ...provider, credentialSource })).toEqual({ enabled: false, removeCredential: true });
  });
  it.each(["Vault", "your device", "your environment"])("disables the provider without erasing %s credentials", credentialSource => {
    expect(disconnectUpdate({ ...provider, credentialSource })).toEqual({ enabled: false });
  });
});
