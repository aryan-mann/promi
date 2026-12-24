import type { CoreConnection, CoreStateEnvelope, ModelProviderState } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { coreConnectionKey, coreStateKey } from "../app-state-query.js";
import { useModelSetup } from "../use-model-setup.js";
import ModelOnboarding from "./ModelOnboarding.js";
import { SettingsNavigationProvider } from "./SettingsNavigation.js";

const connection: CoreConnection = {
  serverId: "00000000-0000-4000-8000-000000000001", httpOrigin: "http://127.0.0.1:12345",
  webSocketUrl: "ws://127.0.0.1:12345/pi", token: "synthetic-fixture-token-never-a-real-credential",
};
const provider: ModelProviderState = {
  id: "example", name: "Example provider", enabled: false, configured: false,
  supportsApiKey: true, supportsOAuth: true, models: [],
  oauth: { status: "failed", message: "Sign-in failed" },
};
function Setup() {
  return createElement(ModelOnboarding, { setup: useModelSetup() });
}
function render(providers: ModelProviderState[] | undefined, connected = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  try {
    if (connected) client.setQueryData(coreConnectionKey, connection);
    if (providers) {
      const envelope: Extract<CoreStateEnvelope, { section: "models" }> = {
        section: "models", revision: 1, state: { modelProviders: providers },
      };
      client.setQueryData(coreStateKey(connection, "models"), envelope);
    }
    return renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(SettingsNavigationProvider, null,
        createElement(Setup))));
  } finally { client.clear(); }
}
it("offers provider choices without chat, settings or credential controls", () => {
  const html = render([provider]);
  expect(html).toContain("Welcome to Promi");
  expect(html).toContain("What AI do you use?");
  expect(html).toContain("Example provider");
  expect(html).not.toContain("Browse chats");
  expect(html).not.toContain("Advanced model settings");
  expect(html).not.toContain("Sign-in failed");
  expect(html).not.toContain("Vault key");
  expect(html).not.toContain("Show enabled only");
  expect(html).not.toContain("Refresh all");
  expect(html).not.toContain('type="password"');
});
it("does not present a pending catalogue or absent connection as no providers", () => {
  expect(render(undefined)).toContain("Loading providers");
  expect(render(undefined)).not.toContain("No providers are available");
  expect(render(undefined, false)).toContain("Waiting to reconnect");
  expect(render(undefined, false)).not.toContain("No providers are available");
});
it("only reports an empty provider list after a successful authoritative response", () => {
  expect(render([])).toContain("No providers are available");
});
