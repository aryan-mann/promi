import type { ModelProviderState } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { enabledModelOptions } from "./model-options.js";

function provider(
  enabled: boolean,
  models: ModelProviderState["models"],
): ModelProviderState {
  return {
    id: "provider",
    name: "Provider",
    enabled,
    configured: true,
    selectedModelId: models.find((model) => model.enabled && model.available)?.id,
    supportsApiKey: false,
    models,
  };
}

describe("enabledModelOptions", () => {
  it("derives picker options from live provider and model visibility", () => {
    const visible: ModelProviderState["models"][number] = {
      id: "visible",
      name: "Visible",
      enabled: true,
      available: true,
      reasoning: true,
      supportedThinkingLevels: ["off", "low", "high"],
      contextWindow: 128_000,
    };
    const hidden = { ...visible, id: "hidden", name: "Hidden", enabled: false };

    expect(enabledModelOptions([
      provider(true, [visible, hidden]),
      { ...provider(false, [{ ...visible, id: "disabled-provider" }]), id: "other" },
    ])).toEqual([{
      provider: "provider",
      id: "visible",
      name: "Visible",
      authenticated: true,
      supportedThinkingLevels: ["off", "low", "high"],
    }]);
  });

  it("falls back to reasoning off for state from an older core", () => {
    expect(enabledModelOptions([
      provider(true, [{
        id: "legacy",
        name: "Legacy",
        enabled: true,
        available: true,
        reasoning: false,
        contextWindow: 32_000,
      }]),
    ])[0]?.supportedThinkingLevels).toEqual(["off"]);
  });
});
