import type { ModelProviderState } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  editableModels,
  modelVisibilityChanges,
  previewProvider,
  filterModelProviders,
  orderModelProviders,
  pageModels,
  setupModelOptions,
} from "./model-provider-order.js";

describe("orderModelProviders", () => {
  it("shows enabled providers first, then configured providers, then the rest", () => {
    const providers = [
      provider("preferred-unconfigured", false, false),
      provider("enabled-one", true, true),
      provider("configured-disabled", false, true),
      provider("enabled-two", true, false),
      provider("unconfigured-two", false, false),
    ];

    expect(orderModelProviders(providers).map(({ id }) => id)).toEqual([
      "enabled-one",
      "enabled-two",
      "configured-disabled",
      "preferred-unconfigured",
      "unconfigured-two",
    ]);
  });

  it("defaults to enabled-only, with no hidden exception for configured or OAuth providers", () => {
    const providers = [provider("enabled", true, false), provider("configured", false, true),
      provider("anthropic", false, false), provider("openai-codex", false, false)];
    expect(filterModelProviders(providers, "").map(p => p.id)).toEqual(["enabled"]);
    expect(filterModelProviders(providers, "", false)).toEqual(providers);
    expect(filterModelProviders(providers, "anthropic")).toEqual([]);
    expect(filterModelProviders(providers, " ANTHROPIC ", false).map(p => p.id)).toEqual(["anthropic"]);
    expect(providers.map(p => p.enabled)).toEqual([true, false, false, false]);
  });

  it("combines the toggle with provider/model search without changing catalogue order or saved choices", () => {
    const enabled = provider("one", true, true);
    const disabled = provider("two", false, true);
    for (const p of [enabled, disabled]) p.models = [{
      id: "claude-test", name: "Claude Test", enabled: p.enabled, available: true,
      reasoning: false, contextWindow: 32_000,
    }];
    const providers = [disabled, enabled];
    expect(filterModelProviders(providers, "claude", true)).toEqual([enabled]);
    expect(filterModelProviders(providers, "CLAUDE", false)).toEqual(providers);
    expect(filterModelProviders(providers, "missing", false)).toEqual([]);
    expect(filterModelProviders(providers, "", false)).toEqual(providers);
    expect(disabled.enabled).toBe(false);
    expect(disabled.models[0]?.enabled).toBe(false);
  });

  it("does not mutate the provider order supplied by app state", () => {
    const providers = [
      provider("unconfigured", false, false),
      provider("enabled", true, true),
    ];

    orderModelProviders(providers);

    expect(providers.map(({ id }) => id)).toEqual(["unconfigured", "enabled"]);
  });
});

describe("setupModelOptions", () => {
  it("offers available disabled models and preserves search without changing enablement", () => {
    const connected = provider("extension-provider", true, true);
    const model = (id: string, enabled: boolean, available: boolean) => ({
      id, name: id, enabled, available, reasoning: false,
      supportedThinkingLevels: [], contextWindow: 32_000,
    });
    connected.models = [model("default-one", true, true), model("disabled-choice", false, true), model("unavailable", true, false)];
    expect(setupModelOptions(connected, "").map(({ id }) => id)).toEqual(["default-one", "disabled-choice"]);
    expect(setupModelOptions(connected, "disabled").map(({ id }) => id)).toEqual(["disabled-choice"]);
    expect(setupModelOptions(connected, "extension-provider").map(({ id }) => id)).toEqual(["default-one", "disabled-choice"]);
    expect(setupModelOptions(connected, "missing")).toEqual([]);
    expect(connected.models.find(({ id }) => id === "disabled-choice")?.enabled).toBe(false);
  });

  it("shows a large connected catalogue even when every model is disabled", () => {
    const connected = provider("large-provider", true, true);
    connected.models = Array.from({ length: 25 }, (_, index) => ({
      id: `model-${index}`, name: `Model ${index}`, enabled: false, available: true,
      reasoning: false, supportedThinkingLevels: [], contextWindow: 32_000,
    }));
    expect(setupModelOptions(connected, "")).toEqual(connected.models);
  });
});

describe("pageModels", () => {
  it("shows one page of models and keeps a stale page inside a shrunken list", () => {
    const models = Array.from({ length: 19 }, (_, index) => index);

    expect(pageModels(models, 0)).toEqual({
      items: [0, 1, 2, 3, 4, 5, 6, 7],
      page: 0,
      pageCount: 3,
      start: 0,
      end: 8,
    });
    expect(pageModels(models, 2).items).toEqual([16, 17, 18]);
    expect(pageModels(models.slice(0, 5), 2)).toEqual({
      items: [0, 1, 2, 3, 4],
      page: 0,
      pageCount: 1,
      start: 0,
      end: 5,
    });
  });
});

function provider(
  id: string,
  enabled: boolean,
  configured: boolean,
): ModelProviderState {
  return {
    id,
    name: id,
    enabled,
    configured,
    supportsApiKey: true,
    models: [],
  };
}

it("keeps a disabled provider in position until the filter resets", () => {
  const off = provider("first", false, true);
  const on = provider("second", true, true);
  const rows = [on, off, provider("other", false, true)];
  const order = [off.id, on.id];
  expect(filterModelProviders(rows, "", true, order)).toEqual([off, on]);
  expect(filterModelProviders(rows, "second", true, order)).toEqual([on]);
  expect(filterModelProviders(rows, "")).toEqual([on]);
  expect(previewProvider(off, { enabled: true }).enabled).toBe(true);
  expect(off.enabled).toBe(false);
});

it("previews a model switch without losing the row or overwriting the rollback value", () => {
  const saved = provider("example", true, true);
  saved.models = [{ id: "test", name: "Test", enabled: true, available: true,
    reasoning: false, contextWindow: 32000 }];
  const preview = previewProvider(saved, { models: { test: false } });
  expect(editableModels(preview, ["test"]).map(model => model.enabled)).toEqual([false]);
  expect(editableModels(preview, [])).toEqual([]);
  expect(previewProvider(saved).models[0]?.enabled).toBe(true);
});

it("disables a mixed provider across pages and keeps the last page available for undo", () => {
  const saved = provider("example", true, true);
  saved.models = Array.from({ length: 11 }, (_, index) => ({
    id: `model-${index}`, name: `Model ${index}`, enabled: index !== 0,
    available: true, reasoning: false, contextWindow: 32000,
  }));
  const kept = editableModels(saved, []).map(model => model.id);
  const models = modelVisibilityChanges(saved, false);
  expect(Object.keys(models)).toEqual(kept);
  const preview = previewProvider(saved, { models });
  expect(preview.enabled).toBe(true);
  expect(editableModels(preview, [])).toEqual([]);
  expect(pageModels(editableModels(preview, kept), 1).items.map(model => model.id))
    .toEqual(["model-9", "model-10"]);
  expect(modelVisibilityChanges(saved, true)).toEqual({ "model-0": true });
});
