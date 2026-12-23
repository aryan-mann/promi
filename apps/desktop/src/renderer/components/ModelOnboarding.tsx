import { selectModelProvider, updateModelProvider } from "@promi/client";
import type { CoreStateEnvelope, ModelProviderState, ModelProviderUpdate } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, Cpu, KeyRound, LogIn } from "lucide-react";
import { useState } from "react";

import { coreStateKey, modelStateOptions, useCoreConnection } from "../app-state-query.js";
import { orderModelProviders, pageModels, setupModelOptions } from "../model-provider-order.js";
import { ApiKeyForm, OAuthForm } from "./ModelSettings.js";
import { useSettingsNavigation } from "./SettingsNavigation.js";
import { Promi } from "./Promi.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";

const selectProviders = (envelope: Extract<CoreStateEnvelope, { section: "models" }>) =>
  orderModelProviders(envelope.state.modelProviders);

export interface ModelOnboardingProps {
  onBrowseChats: () => void;
}

/** Native connection setup only. App owns admission to Main, not this view. */
export default function ModelOnboarding({ onBrowseChats }: ModelOnboardingProps) {
  const { openSettings } = useSettingsNavigation();
  const connection = useCoreConnection();
  const client = useQueryClient();
  const models = useQuery({ ...modelStateOptions(connection), select: selectProviders });
  const [providerId, setProviderId] = useState<string | null>(null);
  const provider = models.data?.find((item) => item.id === providerId);
  const retry = () => {
    if (connection) void client.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
  };

  return (
    <section className="model-onboarding" data-semantic-id="model-onboarding" aria-label="Model connection setup">
      <div className="model-onboarding-card">
        <header>
          <div className="model-onboarding-mascot" data-semantic-id="onboarding-mascot"><Promi mode="idle" /></div>
          <h1>Welcome to Promi</h1>
          <p>Connect a provider, then choose a model for Promi.</p>
        </header>
        {connection && models.isError ? (
          <section data-semantic-id="onboarding-query-error" role="alert">
            <p>Could not load providers. Your connection settings have not been changed.</p>
            <Button onClick={retry} disabled={models.isFetching}>Try again</Button>
            {providerId ? <Button variant="ghost" onClick={() => setProviderId(null)}>Back to providers</Button> : null}
          </section>
        ) : null}
        <fieldset className="model-onboarding-content" disabled={models.isError || !connection}>
        {!connection ? (
          <p role="status">Promi is disconnected. Waiting to reconnect…</p>
        ) : models.isPending ? (
          <p role="status">Loading providers…</p>
        ) : models.isError && !models.data ? null : provider ? (
          <ProviderSetup key={provider.id} provider={provider} onBack={() => setProviderId(null)} />
        ) : (
          <section data-semantic-id="onboarding-provider-picker">
            <ol className="model-onboarding-steps" aria-label="Setup steps">
              <li aria-current="step">1. Connect</li><li>2. Choose a model</li>
            </ol>
            {providerId && !models.isError ? <p role="status">This provider is no longer available. Choose another or open Settings.</p> : null}
            <h2>Choose your provider</h2>
            <div className="model-onboarding-providers">
              {models.data?.map((item) => (
                <Button key={item.id} variant="outline" className="model-onboarding-provider"
                  data-semantic-id="onboarding-provider-card" onClick={() => setProviderId(item.id)}>
                  <Cpu aria-hidden="true" />
                  <span><strong>{item.name}</strong><small>{item.configured
                    ? item.enabled ? "Connected · Choose a model" : "Connected · Enable to continue"
                    : item.supportsOAuth && item.supportsApiKey ? "Sign in or use an API key"
                    : item.supportsOAuth ? "Sign in" : item.supportsApiKey ? "Use an API key" : "Manage connection in Settings"}</small></span>
                </Button>
              ))}
            </div>
            {models.data?.length === 0 && !models.isError ? <p>No providers are available. Open Settings to review your connections.</p> : null}
          </section>
        )}
        </fieldset>
        <footer data-semantic-id="onboarding-exits">
          <Button variant="ghost" onClick={onBrowseChats}>Browse chats</Button>
          <Button variant="ghost" onClick={() => openSettings("models")}>Advanced model settings</Button>
        </footer>
      </div>
    </section>
  );
}

function ProviderSetup({ provider, onBack }: { provider: ModelProviderState; onBack: () => void }) {
  const { openSettings } = useSettingsNavigation();
  const connection = useCoreConnection();
  const client = useQueryClient();
  const [method, setMethod] = useState<"oauth" | "key" | null>(null);
  const invalidate = () => {
    if (connection) void client.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
  };
  const update = useMutation({
    mutationFn: (value: ModelProviderUpdate) => {
      if (!connection) throw new Error("Promi is not connected");
      return updateModelProvider(connection, provider.id, value);
    },
    onSuccess: invalidate,
  });
  const oauthActive = provider.oauth?.status === "starting" || provider.oauth?.status === "awaiting_user";
  const chooseModel = provider.configured && provider.enabled && !oauthActive;
  const disabled = !connection || update.isPending;

  return (
    <section data-semantic-id="onboarding-provider-setup">
      <Button variant="ghost" onClick={onBack}><ArrowLeft aria-hidden="true" />Back to providers</Button>
      <ol className="model-onboarding-steps" aria-label="Setup steps">
        <li aria-current={!chooseModel ? "step" : undefined}>1. Connect</li>
        <li aria-current={chooseModel ? "step" : undefined}>2. Choose a model</li>
      </ol>
      <h2>{provider.name}</h2>
      {chooseModel ? <ModelChoice provider={provider} /> : provider.configured && !oauthActive ? (
        <div data-semantic-id="onboarding-enable-provider">
          <p>Connected. Enable this provider to choose a model.</p>
          <Button disabled={disabled} onClick={() => update.mutate({ enabled: true })}>
            {update.isPending ? "Enabling…" : "Enable provider"}
          </Button>
        </div>
      ) : (
        <div data-semantic-id="onboarding-connect">
          <p>Provider terms and billing apply. Choose how you want to connect.</p>
          <div className="model-onboarding-actions" aria-label="Connection method">
            {provider.supportsOAuth ? <Button variant={method === "oauth" ? "default" : "outline"}
              aria-pressed={method === "oauth"} disabled={disabled}
              onClick={() => setMethod("oauth")}><LogIn aria-hidden="true" />Account sign-in</Button> : null}
            {provider.supportsApiKey ? <Button variant={method === "key" ? "default" : "outline"}
              aria-pressed={method === "key"} disabled={disabled || oauthActive}
              onClick={() => setMethod("key")}><KeyRound aria-hidden="true" />Use API key</Button> : null}
          </div>
          {oauthActive && method !== "oauth" ? <p role="status">Sign-in is in progress. Choose Sign in to return to it.</p> : null}
          {method === "oauth" && provider.supportsOAuth ? (
            <section data-semantic-id="onboarding-oauth" className="model-onboarding-auth">
              {provider.oauthNotice ? <p>{provider.oauthNotice}</p> : null}
              <OAuthForm provider={provider} disabled={disabled}
                failureMessage="Could not finish sign-in. Try again or cancel and choose another connection method."
                onUpdate={(value) => update.mutate(value)} />
            </section>
          ) : method === "key" && provider.supportsApiKey && !oauthActive ? (
            <section data-semantic-id="onboarding-api-key" className="model-onboarding-auth">
              <ApiKeyForm provider={provider} disabled={disabled} onUpdate={(value) => update.mutate(value)} />
              <Button variant="ghost" onClick={() => openSettings("vault")}>Manage Credentials Vault</Button>
            </section>
          ) : null}
          {!provider.supportsOAuth && !provider.supportsApiKey ? <p>Manage this connection in Settings, then return here.</p> : null}
        </div>
      )}
      {update.isError ? <p role="alert">Could not update this connection. Try again, or open Settings for recovery.</p> : null}
    </section>
  );
}

function ModelChoice({ provider }: { provider: ModelProviderState }) {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const [query, setQuery] = useState("");
  const [modelId, setModelId] = useState<string | null>(null);
  const [pageRequest, setPageRequest] = useState({ query: "", page: 0 });
  const search = query.trim().toLowerCase();
  const options = setupModelOptions(provider, search);
  const page = pageModels(options, pageRequest.query === search ? pageRequest.page : 0);
  const selected = setupModelOptions(provider, "").find((model) => model.id === modelId);
  const selection = useMutation({
    mutationFn: (id: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return selectModelProvider(connection, provider.id, id);
    },
    onSuccess: () => {
      if (connection) void client.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
    },
  });

  return (
    <section data-semantic-id="onboarding-model-choice">
      <h3>Choose a model</h3>
      <p>Use this model enables it for Promi and makes it the default for new chats.</p>
      <Input type="search" aria-label="Search available models" placeholder="Search available models"
        value={query} onChange={(event) => setQuery(event.target.value)} />
      <RadioGroup value={modelId ?? ""} onValueChange={setModelId} disabled={selection.isPending}
        aria-label={`${provider.name} available models`} className="model-onboarding-models">
        {page.items.map((model) => (
          <Label key={model.id} htmlFor={`onboarding-model-${provider.id}-${model.id}`} className="model-onboarding-model">
            <RadioGroupItem id={`onboarding-model-${provider.id}-${model.id}`} value={model.id} />
            <span><strong>{model.name}</strong><small>{model.id}</small></span>
          </Label>
        ))}
      </RadioGroup>
      {!options.length ? <p>{search ? "No matching available models. Try another search." : "No models are currently available. Review this connection in Settings."}</p> : null}
      {page.pageCount > 1 ? (
        <nav className="model-onboarding-pagination" aria-label="Model pages" data-semantic-id="onboarding-model-pages">
          <span>{page.start + 1}–{page.end} of {options.length}</span>
          <Button variant="ghost" aria-label="Previous models" disabled={page.page === 0}
            onClick={() => setPageRequest({ query: search, page: page.page - 1 })}><ChevronLeft aria-hidden="true" /></Button>
          <Button variant="ghost" aria-label="Next models" disabled={page.page >= page.pageCount - 1}
            onClick={() => setPageRequest({ query: search, page: page.page + 1 })}><ChevronRight aria-hidden="true" /></Button>
        </nav>
      ) : null}
      {selected ? <p>Selected: {selected.name}</p> : null}
      <Button disabled={!connection || !selected || selection.isPending}
        data-semantic-id="onboarding-use-model" onClick={() => selected && selection.mutate(selected.id)}>
        {selection.isPending ? "Choosing model…" : "Use this model"}
      </Button>
      {selection.isError ? <p role="alert">Could not select this model. Try again or review it in Settings.</p> : null}
      {selection.isSuccess ? <p role="status">Model choice saved. Waiting for Promi to be ready…</p> : null}
    </section>
  );
}
