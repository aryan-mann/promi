import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { modelProviderStateSchema, type ModelProviderOAuthState } from "@promi/protocol";
import { expect, it } from "vitest";
import { ApiKeyForm, ModelSettings, OAuthForm } from "./ModelSettings.js";

it.each(["settings", "setup"] as const)("makes provider visibility explicit in %s without hiding first-run connection choices", (mode) => {
  const client = new QueryClient();
  try {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ModelSettings, { mode })));
    expect(html).toContain("Enabled only");
    const toggle = html.match(/<[^>]*role="switch"[^>]*>/)?.[0];
    expect(toggle).toContain(`aria-checked="${mode === "settings"}"`);
    expect(html).toContain(`for="model-enabled-only-${mode}"`);
    if (mode === "settings") expect(html).toContain("Turn off Show enabled only to browse all providers.");
  } finally { client.clear(); }
});

it.each(["stored", "your environment", "OAuth", undefined])("offers API key removal only for a saved credential (%s)", (credentialSource) => {
  const provider = modelProviderStateSchema.parse({
    id: "fixture", name: "Fixture", enabled: true, configured: Boolean(credentialSource),
    credentialSource, supportsApiKey: true, models: [],
  });
  const html = renderToStaticMarkup(createElement(ApiKeyForm, { provider, disabled: false, onUpdate: () => {} }));
  const remove = html.match(/<button[^>]*>Remove API key<\/button>/)?.[0];
  if (credentialSource === "stored") {
    expect(remove).toBeDefined();
    expect(remove).not.toMatch(/ (?:disabled|aria-disabled)=/);
  } else expect(remove).toBeUndefined();
});

it.each<ModelProviderOAuthState>([
  { status: "starting" },
  { status: "awaiting_user", authorizationUrl: "https://authorization.example/authorize", acceptsCode: false },
  { status: "awaiting_user", authorizationUrl: "https://authorization.example/authorize", acceptsCode: true },
  { status: "failed", message: "Sign-in failed" },
])("offers cancellation for sign-in state $status (accepts code: $acceptsCode)", (oauth) => {
  const client = new QueryClient();
  const provider = modelProviderStateSchema.parse({
    id: "fixture", name: "Fixture", enabled: true, configured: false,
    supportsApiKey: false, supportsOAuth: true, models: [], oauth,
  });
  try {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(OAuthForm, { provider, disabled: true, onUpdate: () => {} })));
    const cancel = html.match(/<button[^>]*>Cancel<\/button>/)?.[0];
    expect(cancel).toBeDefined();
    expect(cancel).not.toMatch(/ (?:disabled|aria-disabled)=/);
  } finally { client.clear(); }
});
