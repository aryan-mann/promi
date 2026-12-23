import { describe, expect, it } from "vitest";
import { modelProviderUpdateSchema } from "./core.js";

import {
  privateCredentialReferencesSchema,
  privateCredentialSlotIdSchema,
  canonicalPrivateCredentialEndpoint,
  privateCredentialTargetSchema,
  privateCredentialSelectionUpdateSchema,
} from "./private-credentials.js";

describe("host-owned private credential references", () => {
  it("accepts only bounded model/MCP slots and complete references", () => {
    expect(privateCredentialReferencesSchema.parse({ references: {
      "model:mistral": "{{mistral.api_key}}",
      "mcp:4e13c2:authorization": "{{service.token}}",
    } }).references).toHaveProperty("model:mistral", "{{mistral.api_key}}");
    for (const slot of ["plugin:arbitrary", "__proto__", "model:constructor", "mcp:prototype",
      "model:a.__proto__", "model:https://example.test", "model: key", "model:A", "mcp:"]) {
      expect(privateCredentialSlotIdSchema.safeParse(slot).success).toBe(false);
    }
    for (const reference of ["", "literal-credential", "prefix {{key.name}}", "{{key.name}} suffix",
      "{{__proto__.value}}", "{{key.name}}{{other.key}}"]) {
      expect(privateCredentialReferencesSchema.safeParse({ references: { "model:mistral": reference } }).success).toBe(false);
    }
    expect(privateCredentialReferencesSchema.safeParse({ references: {}, secret: "not-permitted" }).success).toBe(false);
  });

  it("pins the exact fixed beta protocol query without accepting general query credentials", () => {
    const endpoint = "https://api.anthropic.com/v1/messages?beta=true";
    expect(canonicalPrivateCredentialEndpoint(endpoint)).toBe(endpoint);
    expect(privateCredentialTargetSchema.safeParse({ consumer: "host:fixture", endpoint, header: "x-api-key", prefix: "", methods: ["POST"] }).success).toBe(true);
    for (const suffix of ["?beta=false", "?beta=true&key=secret", "?key=secret", "?beta=%74rue", "?beta=true#", "?"]) {
      expect(canonicalPrivateCredentialEndpoint("https://api.anthropic.com/v1/messages" + suffix)).toBeUndefined();
    }
  });

  it("never treats a complete Vault reference as a literal legacy provider key", () => {
    expect(modelProviderUpdateSchema.safeParse({ apiKey: "legacy-fixture-key" }).success).toBe(true);
    for (const reference of ["{{mistral.api_key}}", " {{openai.key}} "]) {
      expect(modelProviderUpdateSchema.safeParse({ apiKey: reference }).success).toBe(false);
    }
  });

  it("makes MCP recovery explicit without accepting it as a model credential mode", () => {
    const legacy = { action: "legacy", context: "0".repeat(64), expectedConfigRevision: 0 };
    expect(privateCredentialSelectionUpdateSchema.safeParse(legacy).success).toBe(true);
    expect(privateCredentialSelectionUpdateSchema.safeParse({ ...legacy, recoverBlocked: true }).success).toBe(true);
    expect(privateCredentialSelectionUpdateSchema.safeParse({ ...legacy, recoverBlocked: false }).success).toBe(false);
    expect(modelProviderUpdateSchema.safeParse({ privateCredential: legacy }).success).toBe(true);
    expect(modelProviderUpdateSchema.safeParse({ privateCredential: { ...legacy, recoverBlocked: true } }).success).toBe(false);
  });

  it("bounds the number and size of selected slots", () => {
    const references = Object.fromEntries(Array.from({ length: 1001 }, (_, i) =>
      [`mcp:server-${i}`, "{{service.token}}"]));
    expect(privateCredentialReferencesSchema.safeParse({ references }).success).toBe(false);
    expect(privateCredentialSlotIdSchema.safeParse("model:" + "a".repeat(240)).success).toBe(false);
  });
});
