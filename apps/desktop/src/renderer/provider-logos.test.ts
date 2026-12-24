import { describe, expect, it } from "vitest";
import { providerLogo } from "./provider-logos.js";

describe("provider artwork", () => {
  it.each([
    ["openai-codex", "OpenAI", "codex"],
    ["google-vertex", "Google", "vertexai"],
    ["azure-openai", "Azure OpenAI", "azure"],
    ["xiaomi-token-plan-ams", "Xiaomi Token Plan AMS", "xiaomi"],
    ["qwen-token-plan-individual-cn", "Qwen", "qwen"],
    ["custom", "Xiaomi MiMo (Singapore)", "xiaomi"],
    ["custom", "MiMo", "xiaomi"],
    ["custom", "Z.AI Coding CN", "zai"],
    ["custom", "Anthropic / EU", "anthropic"],
    ["custom", "Claude", "anthropic"],
    ["xai", "OpenAI", "xai"],
  ])("matches %s / %s", (id, name, expected) => {
    expect(providerLogo({ id, name })).toBe(expected);
  });
  it.each(["metadata", "notopenai", "example", "__proto__", "fair", "linguistics"])(
    "keeps initials for unknown or partial brands like %s", id => {
      expect(providerLogo({ id, name: "Other" })).toBeUndefined();
    },
  );
});
