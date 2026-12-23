import { productConfigSchema } from "@promi/protocol";
import { z } from "zod";

import { defineConfig, type ConfigRuntimeContext } from "../registry.js";

const storedSchema = productConfigSchema.shape.models;

export const modelsConfig = defineConfig({
  key: "core.models",
  toolAccess: "read",
  appUpdate: ({ models }, read) => {
    if (!models) return;
    const current = storedSchema.parse(read());
    return { value: {
      providerOverrides: { ...current.providerOverrides, ...models.providerOverrides },
      modelOverrides: { ...current.modelOverrides, ...models.modelOverrides },
    } };
  },
  title: "Model visibility",
  description: "Provider and model visibility overrides",
  keywords: ["model", "provider", "visibility", "enable", "disable"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: storedSchema.parse(undefined),
  reads: {
    get: {
      description: "Read provider and model visibility overrides",
      inputSchema: z.object({}).strict(),
      outputSchema: storedSchema,
      run: ({ value }) => value,
    },
  },
  // Model mutations remain disabled until the model-settings owner can apply provider lifecycle
  // effects rather than merely changing persisted visibility flags.
  mutations: {},
});

/** For settings that require an enabled model, not repairable selector pairs. */
export function assertEnabledModel(ref: string, runtime: Pick<ConfigRuntimeContext, "modelEnabled">): void {
  if (!runtime.modelEnabled) throw new Error("Model availability is not known yet; try again in a moment");
  const slash = ref.indexOf("/");
  if (!runtime.modelEnabled(ref.slice(0, slash), ref.slice(slash + 1))) {
    throw new Error(`Model ${ref} is unknown or disabled; enable it in Settings → Models first`);
  }
}

/** Pending visibility can veto a new selection, never establish availability by itself. */
export function withPendingVisibility(runtime: ConfigRuntimeContext, value: unknown): ConfigRuntimeContext {
  const allowed = runtime.modelEnabled;
  if (!allowed) return runtime;
  const { providerOverrides, modelOverrides } = storedSchema.parse(value);
  return { ...runtime, modelEnabled: (provider, id) =>
    providerOverrides[provider] !== false && modelOverrides[`${provider}/${id}`] !== false && allowed(provider, id) };
}
