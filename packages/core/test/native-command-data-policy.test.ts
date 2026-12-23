// UNRUN. Install as packages/core/test/native-command-data-policy.test.ts.
import { builtinProviders } from "@promi/runtime/models";
import { expect, it } from "vitest";
import { loadNativeConfiguredProviders } from "../src/core/models/config.js";
import { createPrivateCredentialResolver, isOfflineMigrationCredentialData } from "../src/core/models/storage.js";

it.each(["!command", "!never-execute-$SYNTHETIC_KEY", "!"])("denies raw execution syntax without resolving it", config => {
  expect(isOfflineMigrationCredentialData(config)).toBe(false);
});
it.each(["literal", "$UNDEFINED_SYNTHETIC", "${UNDEFINED_SYNTHETIC}", "$!command", "$$!command", " !command"])("classifies inert non-dispatched syntax without environment lookup", config => {
  expect(isOfflineMigrationCredentialData(config)).toBe(true);
});
it("retains explicit native command configuration, but refuses migration using the same actual loader", () => {
  const input = {
    storage: { readModelConfiguration: () => JSON.stringify({ providers: { synthetic: {
      api: "openai-responses", baseUrl: "https://fixture.invalid/v1", apiKey: "!never-execute-$SYNTHETIC_KEY", models: [{ id: "fixture" }],
    } } }) },
    bases: builtinProviders(), resolver: createPrivateCredentialResolver({ env: {} }),
  };
  // Metadata construction only. NEVER call auth.resolve or resolver.resolve on a command.
  expect(loadNativeConfiguredProviders(input).length).toBe(1);
  expect(() => loadNativeConfiguredProviders({ ...input, credentialPolicy: "offline-migration-data-only" })).toThrow();
});
it.each([{ apiKey: { command: "never-execute" } }, { unknown: "field" }, { headers: { "X-Fixture": "$UNDEFINED_SYNTHETIC" } }])("keeps genuine strict loader validation", patch => {
  expect(() => loadNativeConfiguredProviders({
    storage: { readModelConfiguration: () => JSON.stringify({ providers: { synthetic: {
      api: "openai-responses", baseUrl: "https://fixture.invalid/v1", models: [{ id: "fixture" }], ...patch,
    } } }) }, bases: builtinProviders(), resolver: createPrivateCredentialResolver({ env: {} }), credentialPolicy: "offline-migration-data-only",
  })).toThrow();
});
