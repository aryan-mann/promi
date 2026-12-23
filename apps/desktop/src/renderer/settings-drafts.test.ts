import { expect, it } from "vitest";
import { createSettingsDraftRegistry } from "./settings-drafts.js";

it("keeps navigation guarded until every unsaved editor has settled", () => {
  const registry = createSettingsDraftRegistry();
  expect(registry.hasUnsavedChanges()).toBe(false);
  const policy = registry.register();
  const testInputs = registry.register();
  expect(registry.hasUnsavedChanges()).toBe(true);
  policy();
  expect(registry.hasUnsavedChanges()).toBe(true);
  policy(); // Repeated cleanup cannot clear another editor's draft.
  expect(registry.hasUnsavedChanges()).toBe(true);
  testInputs();
  expect(registry.hasUnsavedChanges()).toBe(false);
});

it("does not share draft registrations between settings owners", () => {
  const first = createSettingsDraftRegistry();
  const second = createSettingsDraftRegistry();
  const clean = first.register();
  expect(second.hasUnsavedChanges()).toBe(false);
  clean();
  const next = first.register();
  expect(first.hasUnsavedChanges()).toBe(true);
  next();
  expect(first.hasUnsavedChanges()).toBe(false);
});
