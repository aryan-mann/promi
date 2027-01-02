import {
  cancelModelProviderOAuth,
  respondToModelProviderOAuth,
  selectModelProvider,
  updateModelProvider,
} from "@promi/client";
import type {
  CoreStateEnvelope,
  ModelProviderState,
  ModelProviderUpdate,
} from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  LogIn,
  Search,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type FormEvent, useState } from "react";

import {
  coreStateKey,
  modelStateOptions,
  useCoreConnection,
} from "../app-state-query.js";
import {
  editableModels,
  modelVisibilityChanges,
  filterModelProviders,
  previewProvider,
  orderModelProviders,
  pageModels,
  setupModelOptions,
} from "../model-provider-order.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";
import { Switch } from "./ui/switch.js";
import { ProviderMark } from "./ProviderMark.js";
import { ModelCatalogRefresh } from "./ModelCatalogRefresh.js";
import { PrivateCredentialSlotField } from "./PrivateCredentialSlotField.js";

const selectModelProviders = (
  envelope: Extract<CoreStateEnvelope, { section: "models" }>,
) => orderModelProviders(envelope.state.modelProviders);

export function ApiKeyForm(props: {
  provider: ModelProviderState;
  disabled: boolean;
  onUpdate(update: ModelProviderUpdate): void;
}) {
  if (props.provider.privateCredential) return <div className="vault-form">
    <PrivateCredentialSlotField state={props.provider.privateCredential} disabled={props.disabled}
      onChange={privateCredential => props.onUpdate({ privateCredential })} />
    {!props.provider.privateCredential.reference && props.provider.credentialSource === "stored" ? <Button type="button" variant="ghost" size="sm" disabled={props.disabled}
      onClick={() => props.onUpdate({ removeCredential: true })}>Remove API key</Button> : null}
  </div>;
  return <LegacyApiKeyForm {...props} />;
}

function LegacyApiKeyForm({
  provider,
  disabled,
  onUpdate,
}: {
  provider: ModelProviderState;
  disabled: boolean;
  onUpdate(update: ModelProviderUpdate): void;
}) {
  const [key, setKey] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const apiKey = key.trim();
    if (!apiKey) return;
    onUpdate({ apiKey });
    setKey("");
  };

  return (
    <form className="model-api-key-form" onSubmit={submit}>
      <KeyRound aria-hidden="true" />
      <Input
        type="password"
        value={key}
        autoComplete="off"
        spellCheck={false}
        placeholder={provider.configured ? "Replace API key" : "Paste API key"}
        aria-label={`${provider.name} API key`}
        disabled={disabled}
        onChange={(event) => setKey(event.target.value)}
      />
      <Button type="submit" size="sm" disabled={disabled || !key.trim()}>
        Save
      </Button>
      {provider.credentialSource === "stored" ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => onUpdate({ removeCredential: true })}
        >
          Remove API key
        </Button>
      ) : null}
    </form>
  );
}

function SignInCode({ value }: { value: string }) {
  const [result, setResult] = useState<"copied" | "failed">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };
  const label = result === "copied" ? "Code copied" : "Copy sign-in code";
  return (
    <div className="sign-in-code">
      <div>
        <span>Sign-in code</span>
        <code>{value}</code>
      </div>
      <button type="button" className="icon" aria-label={label} title={label} onClick={copy}>
        {result === "copied" ? <Check size={19} /> : <Copy size={19} />}
      </button>
      <span role="status" className={result === "failed" ? "copy-error" : "sr-only"}>
        {result === "failed" ? "Select the code and copy it manually." : result === "copied" ? label : ""}
      </span>
    </div>
  );
}

export function OAuthForm({
  provider,
  disabled,
  onUpdate,
  failureMessage,
  onboarding = false,
}: {
  provider: ModelProviderState;
  disabled: boolean;
  onUpdate(update: ModelProviderUpdate): void;
  failureMessage?: string;
  onboarding?: boolean;
}) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const finish = useMutation({
    mutationFn: async (value: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return respondToModelProviderOAuth(connection, provider.id, value);
    },
    onSuccess: () => {
      setCode("");
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      }
    },
  });
  const cancel = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return cancelModelProviderOAuth(connection, provider.id);
    },
    onSuccess: () => {
      setCode("");
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      }
    },
  });
  const oauth = provider.oauth;
  const cancelButton = oauth ? (
    <Button type="button" variant="ghost" size="sm" disabled={cancel.isPending}
      className={onboarding ? "btn secondary" : undefined} onClick={() => cancel.mutate()}>
      Cancel
    </Button>
  ) : null;
  const cancelError = cancel.isError ? <p role="alert" className="model-oauth-error">Could not cancel sign-in. Try again.</p> : null;

  if (provider.configured && provider.usesOAuth !== false && !oauth) {
    return (
      <div className="model-oauth-row">
        <span>Connected with your {provider.name} account.</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => onUpdate({ removeCredential: true })}
        >
          Disconnect
        </Button>
      </div>
    );
  }

  if (oauth?.status === "starting") {
    return (
      <div className="model-oauth-row">
        <span className="model-oauth-progress">
          <LoaderCircle className="spin" aria-hidden="true" />
          {oauth.message ?? "Preparing sign-in…"}
        </span>
        {cancelButton}
        {cancelError}
      </div>
    );
  }

  if (oauth?.status === "awaiting_user") {
    return (
      <div className="model-oauth-flow">
        {onboarding ? (
          <>
            <p>{oauth.instructions ?? (oauth.userCode
              ? "Copy this code, then enter it on the sign-in page."
              : "Approve access in the new tab, then return here.")}</p>
            {oauth.userCode && <SignInCode key={oauth.userCode} value={oauth.userCode} />}
            <div className="account-actions">
              <a className="btn primary" href={oauth.authorizationUrl} target="_blank" rel="noreferrer">
                Sign in <ExternalLink size={17} aria-hidden />
              </a>
              {cancelButton}
            </div>
          </>
        ) : (
          <>
            <div className="model-oauth-row">
              <span>{oauth.instructions ?? `Sign in with your ${provider.name} account to continue.`}</span>
              <Button
                type="button"
                size="sm"
                render={<a href={oauth.authorizationUrl} target="_blank" rel="noreferrer" />}
              >
                Sign in
                <ExternalLink aria-hidden="true" />
              </Button>
            </div>
            {oauth.userCode ? <code className="model-oauth-code">{oauth.userCode}</code> : null}
          </>
        )}
        {oauth.acceptsCode ? (
          <form
            className="model-oauth-code-form"
            onSubmit={(event) => {
              event.preventDefault();
              const value = code.trim();
              if (value && !finish.isPending) finish.mutate(value);
            }}
          >
            <Input
              value={code}
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste the redirect URL or authorization code"
              type="password"
              aria-label={`${provider.name} authorization code or redirect URL`}
              onChange={(event) => setCode(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={!code.trim() || finish.isPending}>
              Continue
            </Button>
            {!onboarding && cancelButton}
          </form>
        ) : !onboarding && cancelButton}
        {cancelError}
        {finish.error ? <p className="model-oauth-error">{failureMessage ?? finish.error.message}</p> : null}
      </div>
    );
  }

  if (oauth?.status === "failed") {
    return (
      <div className="model-oauth-flow">
        <p className="model-oauth-error">{oauth.message}</p>
        <Button type="button" size="sm" disabled={disabled} onClick={() => onUpdate({ oauth: true })}>
          Try again
        </Button>
        {cancelButton}
        {cancelError}
      </div>
    );
  }

  return (
    <div className="model-oauth-row">
      <span>Connect your {provider.name} account. Provider terms and billing apply.</span>
      <Button type="button" size="sm" disabled={disabled} onClick={() => onUpdate({ oauth: true })}>
        <LogIn aria-hidden="true" />
        Connect
      </Button>
    </div>
  );
}

/** An account connection makes the key form secondary: reveal it only when asked. */
function ApiKeyAlternative(props: {
  provider: ModelProviderState;
  disabled: boolean;
  onUpdate(update: ModelProviderUpdate): void;
}) {
  const accountConnected = props.provider.configured && props.provider.usesOAuth !== false;
  const [open, setOpen] = useState(!accountConnected);
  if (!open) return <Button type="button" variant="ghost" size="sm" className="model-api-key-reveal" onClick={() => setOpen(true)}>
    <KeyRound aria-hidden="true" />Use an API key instead
  </Button>;
  return <ApiKeyForm {...props} />;
}

function ProviderAuthentication({
  provider,
  disabled,
  onUpdate,
}: {
  provider: ModelProviderState;
  disabled: boolean;
  onUpdate(update: ModelProviderUpdate): void;
}) {
  if (provider.supportsOAuth) {
    return (
      <div data-semantic-id="provider-authentication" className="model-oauth-flow">
        {provider.oauthNotice ? <p className="model-provider-auth">{provider.oauthNotice}</p> : null}
        <OAuthForm provider={provider} disabled={disabled} onUpdate={onUpdate} />
        {provider.supportsApiKey ? <ApiKeyAlternative provider={provider} disabled={disabled} onUpdate={onUpdate} /> : null}
      </div>
    );
  }
  if (provider.supportsApiKey) {
    return <ApiKeyForm provider={provider} disabled={disabled} onUpdate={onUpdate} />;
  }
  if (!provider.enabled) {
    return <p className="model-provider-auth">Enable this provider to use its models.</p>;
  }
  if (provider.configured) {
    return (
      <p className="model-provider-auth">
        Connected through {provider.credentialSource ?? "your device"}.
      </p>
    );
  }
  return <p className="model-provider-auth">This provider is configured outside Promi.</p>;
}

const MODEL_SETTINGS_PAGE_SIZE = 8;
const EASE = [0.32, 0.72, 0, 1] as const;

function ModelPagination({ page, pageCount, start, end, total, onPage }: {
  page: number; pageCount: number; start: number; end: number; total: number;
  onPage(page: number): void;
}) {
  if (pageCount <= 1) return null;
  return <nav aria-label="Model pages" data-semantic-id="model-pagination" className="model-pagination">
    <span aria-live="polite">{start + 1}–{end} of {total}</span>
    <div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Previous models"
        disabled={page === 0} onClick={() => onPage(page - 1)}><ChevronLeft aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Next models"
        disabled={page >= pageCount - 1} onClick={() => onPage(page + 1)}><ChevronRight aria-hidden="true" /></Button>
    </div>
  </nav>;
}

/** Connected providers lead with a one-line connection summary; the full controls are on Change. */
function connectionSummary(provider: ModelProviderState): string | undefined {
  if (!provider.configured || provider.oauth) return undefined;
  if (provider.supportsOAuth && provider.usesOAuth !== false) return `Signed in with your ${provider.name} account`;
  if (provider.privateCredential?.reference) return "Using a key from your Vault";
  if (provider.credentialSource === "stored") return "Using a saved API key";
  if (provider.credentialSource) return `Connected through ${provider.credentialSource}`;
  return "Connected";
}

function useProviderUpdate(provider: ModelProviderState) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (value: ModelProviderUpdate) => {
      if (!connection) throw new Error("Promi is not connected");
      return updateModelProvider(connection, provider.id, value);
    },
    onSuccess: () => {
      if (connection) {
        return queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      }
    },
  });
}

function ProviderRow({
  provider: savedProvider,
  query,
  onToggleProvider,
}: {
  provider: ModelProviderState;
  query: string;
  onToggleProvider(): void;
}) {
  const update = useProviderUpdate(savedProvider);
  const provider = previewProvider(savedProvider, update.isPending ? update.variables : undefined);
  const [expanded, setExpanded] = useState(false);
  const [keptModels, setKeptModels] = useState<string[]>([]);
  const [changingConnection, setChangingConnection] = useState(false);
  const enabledModels = provider.models.filter((model) => model.enabled).length;
  const [filter, setFilter] = useState<"enabled" | "all">(enabledModels > 0 ? "enabled" : "all");
  const [pageRequest, setPageRequest] = useState({ query, filter, page: 0 });
  const [details, setDetails] = useState(false);
  const allModelsEnabled = enabledModels === provider.models.length;
  const providerMatches = matchesQuery(provider.name, query) || matchesQuery(provider.id, query);
  const filteredModels = query && !providerMatches
    ? provider.models.filter((model) =>
        matchesQuery(model.name, query) || matchesQuery(model.id, query),
      )
    : filter === "enabled" ? editableModels(provider, keptModels) : provider.models;
  const modelPage = pageModels(filteredModels,
    pageRequest.query === query && pageRequest.filter === filter ? pageRequest.page : 0,
    MODEL_SETTINGS_PAGE_SIZE);
  const shownExpanded = expanded || Boolean(query);
  const summary = connectionSummary(provider);
  return (
    <article className={shownExpanded ? "model-provider expanded" : "model-provider"} data-semantic-id="model-provider">
      <div className="model-provider-summary">
        <Button unstyled
          type="button"
          className="model-provider-expand"
          aria-expanded={shownExpanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="model-provider-icon" aria-hidden="true"><ProviderMark provider={provider} /></span>
          <span className="model-provider-copy">
            <strong>{provider.name}</strong>
            <small>{providerSummary(provider, enabledModels)}</small>
          </span>
          <motion.span className="model-provider-chevron" aria-hidden="true" initial={false}
            animate={{ rotate: shownExpanded ? 180 : 0 }} transition={{ duration: 0.2, ease: EASE }}><ChevronDown /></motion.span>
        </Button>
        <ModelCatalogRefresh provider={provider} compact />
        {provider.pluginId ? (
          <span className="model-provider-plugin">Plugin</span>
        ) : (
          <Switch
            checked={provider.enabled}
            disabled={update.isPending}
            aria-label={`${provider.enabled ? "Disable" : "Enable"} ${provider.name}`}
            onCheckedChange={(enabled) => { onToggleProvider(); update.mutate({ enabled }); }}
          />
        )}
      </div>

      <AnimatePresence initial={false}>
        {shownExpanded ? (
          <motion.div key="details" className="model-provider-details-motion"
            initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: EASE }}>
            <div className="model-provider-details">
              <section className="model-provider-connection" aria-label={`${provider.name} connection`}>
                {summary ? (
                  <div className="model-connection-summary">
                    <span>{summary}</span>
                    <Button type="button" variant="ghost" size="sm" aria-expanded={changingConnection}
                      onClick={() => setChangingConnection((current) => !current)}>
                      {changingConnection ? "Done" : "Change"}
                    </Button>
                  </div>
                ) : null}
                <AnimatePresence initial={false}>
                  {!summary || changingConnection ? (
                    <motion.div key="auth" className="model-connection-controls"
                      initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.22, ease: EASE }}>
                      <ProviderAuthentication
                        provider={provider}
                        disabled={update.isPending}
                        onUpdate={(value) => update.mutate(value)}
                      />
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </section>
              {provider.enabled && provider.models.length > 0 ? (
                <section className="model-list" aria-label={`${provider.name} models`}>
                  {!query ? (
                    <div className="model-list-toolbar">
                      <div className="model-filter" role="group" aria-label="Show models">
                        {(["enabled", "all"] as const).map((value) => (
                          <Button unstyled key={value} type="button" aria-pressed={filter === value}
                            onClick={() => { setKeptModels([]); setFilter(value); setPageRequest({ query, filter: value, page: 0 }); }}>
                            {filter === value ? <motion.span layoutId={`model-filter-${provider.id}`} className="model-filter-pill" aria-hidden="true"
                              transition={{ type: "spring", stiffness: 520, damping: 40 }} /> : null}
                            <span>{value === "enabled" ? `Enabled · ${enabledModels}` : `All · ${provider.models.length}`}</span>
                          </Button>
                        ))}
                      </div>
                      <div className="model-list-actions">
                        <Button type="button" variant="ghost" size="xs" aria-pressed={details} onClick={() => setDetails((current) => !current)}>
                          {details ? "Hide details" : "Details"}
                        </Button>
                        {filter === "all" ? (
                          <Button type="button" variant="ghost" size="xs" disabled={update.isPending || allModelsEnabled}
                            onClick={() => update.mutate({ models: modelVisibilityChanges(provider, true) })}>
                            Enable all
                          </Button>
                        ) : null}
                        <Button type="button" variant="ghost" size="xs" disabled={update.isPending || !enabledModels}
                          onClick={() => {
                            if (filter === "enabled") setKeptModels(filteredModels.map(model => model.id));
                            update.mutate({ models: modelVisibilityChanges(provider, false) });
                          }}>
                          Disable all
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  <div className="model-list-rows" key={JSON.stringify([query, filter, modelPage.page])}>
                    <AnimatePresence initial={false} mode="popLayout">
                      {modelPage.items.map((model) => (
                        <motion.div layout className="model-row" key={model.id} data-enabled={model.enabled}
                          initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                          transition={{ duration: 0.18, ease: EASE }}>
                          <div>
                            <strong>
                              {model.name}
                              {provider.selectedModelId === model.id ? <span className="model-default-badge">Default</span> : null}
                            </strong>
                            <small>
                              {formatContextWindow(model.contextWindow)} context
                              {model.reasoning ? " · reasoning" : ""}
                              {details ? ` · ${model.id}` : ""}
                            </small>
                          </div>
                          <Switch
                            checked={model.enabled}
                            disabled={update.isPending}
                            aria-label={`${model.enabled ? "Disable" : "Enable"} ${model.name}`}
                            onCheckedChange={(enabled) => {
                              if (!enabled && filter === "enabled" && !keptModels.includes(model.id)) {
                                setKeptModels([...keptModels, model.id]);
                              }
                              update.mutate({ models: { [model.id]: enabled } });
                            }}
                          />
                        </motion.div>
                      ))}
                    </AnimatePresence>
                    {filteredModels.length === 0 ? (
                      <p className="settings-empty">{query ? "No matching models." : "No models enabled yet. Choose All to turn some on."}</p>
                    ) : null}
                  </div>
                  <ModelPagination {...modelPage} total={filteredModels.length}
                    onPage={(page) => setPageRequest({ query, filter, page })} />
                </section>
              ) : !provider.enabled ? (
                <p className="settings-empty">Turn on {provider.name} to choose its models.</p>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {update.error ? (
        <p className="plugin-mutation-error">
          {update.error instanceof Error ? update.error.message : "Could not update model settings."}
        </p>
      ) : null}
    </article>
  );
}

function SetupProviderRow({
  provider: savedProvider,
  query,
  onToggleProvider,
}: {
  provider: ModelProviderState;
  query: string;
  onToggleProvider(): void;
}) {
  const update = useProviderUpdate(savedProvider);
  const provider = previewProvider(savedProvider, update.isPending ? update.variables : undefined);
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(
    provider.id === "openai-codex" || provider.configured,
  );
  const [selectedModelId, setSelectedModelId] = useState(provider.selectedModelId ?? "");
  const selection = useMutation({
    mutationFn: async (modelId: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return selectModelProvider(connection, provider.id, modelId);
    },
    onSuccess: () => {
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      }
    },
  });
  const selectableModels = setupModelOptions(provider, query);
  const selectedModel = selectableModels.find((model) => model.id === selectedModelId);
  // A new search starts again from the first page without an effect.
  const [pageRequest, setPageRequest] = useState({ query, page: 0 });
  const modelPage = pageModels(
    selectableModels,
    pageRequest.query === query ? pageRequest.page : 0,
  );
  const showPage = (page: number) => setPageRequest({ query, page });
  const shownExpanded = expanded || Boolean(query);
  const error = update.error ?? selection.error;

  return (
    <article className={shownExpanded ? "model-provider expanded" : "model-provider"}>
      <div className="model-provider-summary">
        <Button unstyled
          type="button"
          className="model-provider-expand"
          aria-expanded={shownExpanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="model-provider-icon" aria-hidden="true"><ProviderMark provider={provider} /></span>
          <span className="model-provider-copy">
            <strong>{provider.name}</strong>
            <small>
              {selectedModel
                ? selectedModel.name
                : provider.configured
                  ? "Choose a model"
                  : providerSummary(provider, 0)}
            </small>
          </span>
          <ChevronDown aria-hidden="true" />
        </Button>
        <ModelCatalogRefresh provider={provider} />
        {provider.pluginId ? (
          <span className="model-provider-plugin">Plugin</span>
        ) : (
          <Switch
            checked={provider.enabled}
            disabled={update.isPending || selection.isPending}
            aria-label={`${provider.enabled ? "Disable" : "Enable"} ${provider.name}`}
            onCheckedChange={(enabled) => { onToggleProvider(); update.mutate({ enabled }); }}
          />
        )}
      </div>

      {shownExpanded ? (
        <div className="model-provider-details">
          <ProviderAuthentication
            provider={provider}
            disabled={update.isPending || selection.isPending}
            onUpdate={(value) => update.mutate(value)}
          />
          {provider.configured && provider.enabled ? (
            <fieldset data-semantic-id="model-setup-choice" className="model-setup-choice">
              <legend className="sr-only">Choose a model</legend>
              <div className="model-setup-choice-head">
                <div>
                  <strong>Choose a model</strong>
                  <p>Choosing a model enables it for Promi and as the default for new chats.</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  data-semantic-id="use-selected-model"
                  disabled={!selectedModel || update.isPending || selection.isPending}
                  onClick={() => selectedModel && selection.mutate(selectedModel.id)}
                >
                  {selection.isPending ? "Choosing model…" : "Use this model"}
                </Button>
              </div>
              <RadioGroup
                className="model-setup-options"
                value={selectedModelId}
                disabled={selection.isPending}
                onValueChange={setSelectedModelId}
                aria-label={`${provider.name} model`}
              >
                {modelPage.items.map((model) => (
                  <Label
                    className={
                      selectedModelId === model.id
                        ? "model-setup-option selected"
                        : "model-setup-option"
                    }
                    htmlFor={`model-setup-${provider.id}-${model.id}`}
                    key={model.id}
                  >
                    <RadioGroupItem
                      id={`model-setup-${provider.id}-${model.id}`}
                      value={model.id}
                      disabled={selection.isPending}
                    />
                    <span className="model-setup-option-copy">
                      <strong>{model.name}</strong>
                      <small>
                        {model.id} · {formatContextWindow(model.contextWindow)} context
                        {model.reasoning ? " · reasoning" : ""}
                      </small>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
              <ModelPagination {...modelPage} total={selectableModels.length} onPage={showPage} />
              {selectableModels.length === 0 ? (
                <p className="settings-empty">
                  {query ? "No matching available models." : "No model is currently available."}
                </p>
              ) : null}
            </fieldset>
          ) : null}
          {error ? (
            <p className="plugin-mutation-error">
              {error instanceof Error ? error.message : "Could not select this model."}
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function ModelSettings({
  mode = "settings",
}: {
  mode?: "settings" | "setup";
}) {
  const [query, setQuery] = useState("");
  // First-run connection setup must offer providers before any are enabled.
  const [enabledOnly, setEnabledOnly] = useState(mode !== "setup");
  const connection = useCoreConnection();
  const { data: providers = [] } = useQuery({
    ...modelStateOptions(connection),
    select: selectModelProviders,
  });
  const setup = mode === "setup";
  const normalizedQuery = query.trim().toLowerCase();
  // Keep the current order while editing, even when the catalogue re-ranks disabled providers.
  const [editOrder, setEditOrder] = useState<string[]>([]);
  const visibleProviders = filterModelProviders(providers, normalizedQuery, enabledOnly, editOrder);
  const onToggleProvider = () => setEditOrder(visibleProviders.map(provider => provider.id));

  return (
    <div className="model-settings" data-mode={mode}>
      {setup ? <div className="model-settings-intro">
        <div>
          <strong>{setup ? "Connect a model to start" : "Model providers"}</strong>
          <p>
            {setup
              ? "Connect a provider and choose a model, then Promi will say hello."
              : "Connect providers and choose which models appear in chats."}
          </p>
        </div>
        <ModelCatalogRefresh />
      </div> : null}
      <div className="model-settings-toolbar">
      <label className="model-search">
        <Search aria-hidden="true" />
        <Input
          type="search"
          value={query}
          placeholder="Search providers and models"
          aria-label="Search providers and models"
          onChange={(event) => { setEditOrder([]); setQuery(event.target.value); }}
        />
      </label>
      <Label data-semantic-id="model-provider-visibility" htmlFor={`model-enabled-only-${mode}`}>
        <Switch
          id={`model-enabled-only-${mode}`}
          checked={enabledOnly}
          onCheckedChange={(value) => { setEditOrder([]); setEnabledOnly(value); }}
        />
        Enabled only
      </Label>
      {setup ? null : <ModelCatalogRefresh compact />}
      </div>
      {setup ? null : <div className="settings-section-head"><h3>Providers</h3></div>}
      <div className="model-provider-list">
        {visibleProviders.map((provider) => (
          setup ? (
            <SetupProviderRow
              onToggleProvider={onToggleProvider}
              key={provider.id}
              provider={provider}
              query={normalizedQuery}
            />
          ) : (
            <ProviderRow onToggleProvider={onToggleProvider} key={provider.id} provider={provider} query={normalizedQuery} />
          )
        ))}
      </div>
      {visibleProviders.length === 0 ? (
        <p className="settings-empty">
          {enabledOnly
            ? "No enabled providers match. Turn off Show enabled only to browse all providers."
            : normalizedQuery ? "No matching providers or models." : "No providers available."}
        </p>
      ) : null}
    </div>
  );
}

function matchesQuery(value: string, query: string): boolean {
  return value.toLowerCase().includes(query);
}

function formatContextWindow(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  return `${Math.round(tokens / 1_000)}K`;
}

function providerSummary(provider: ModelProviderState, enabledModels: number): string {
  if (provider.oauth?.status === "starting" || provider.oauth?.status === "awaiting_user") {
    return "Sign-in in progress";
  }
  if (provider.oauth?.status === "failed") return "Sign-in failed";
  if (provider.selectedModelId) {
    const selected = provider.models.find((model) => model.id === provider.selectedModelId);
    if (selected) return `Default: ${selected.name}`;
  }
  if (provider.supportsOAuth && !provider.configured) return `Connect your ${provider.name} account`;
  if (!provider.enabled) {
    return provider.supportsApiKey && !provider.configured
      ? "Add an API key to use this provider"
      : "Provider disabled";
  }
  if (provider.supportsApiKey && !provider.configured) {
    return "Add an API key to use this provider";
  }
  return `${enabledModels} of ${provider.models.length} models enabled`;
}
