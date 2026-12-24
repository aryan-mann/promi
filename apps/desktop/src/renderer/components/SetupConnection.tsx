import { updateModelProvider } from "@promi/client";
import type { ModelProviderState, ModelProviderUpdate } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  UserRound,
} from "lucide-react";
import { coreStateKey, useCoreConnection } from "../app-state-query.js";
import { vaultStatusOptions } from "../vault-query.js";
import type { SetupDraft } from "../model-onboarding-state.js";
import { ApiKeyForm, OAuthForm } from "./ModelSettings.js";
import { useSettingsNavigation } from "./SettingsNavigation.js";
import { ProviderMark } from "./ProviderMark.js";
import { IconAction, ProviderButton } from "./SetupPicker.js";

type FormProps = { provider: ModelProviderState; disabled: boolean; onUpdate: (value: ModelProviderUpdate) => void };

function KeySetup(props: FormProps) {
  const { openSettings } = useSettingsNavigation();
  const connection = useCoreConnection();
  const client = useQueryClient();
  const slot = props.provider.privateCredential;
  const status = useQuery({ ...vaultStatusOptions(connection, client), enabled: !!slot });
  if (!slot) return <ApiKeyForm {...props} />;
  const setup = status.data?.state === "not-configured";
  const locked = status.data?.state === "locked";
  const blocked = setup || locked || status.isError;
  const unsupported = slot.status === "unsupported" || !slot.targets.length || slot.configRevision === null;
  if (unsupported && !slot.requiresRecovery && !slot.reference)
    return (
      <p role="alert">This provider can’t use a Vault key right now. Check model settings or choose another method.</p>
    );
  if (status.isPending) return <p role="status">Checking your Vault…</p>;
  return (
    <>
      {blocked && !slot.requiresRecovery && !slot.reference ? (
        <>
          <div className="destination">
            Send requests to
            {slot.targets.map((t) => (
              <code key={t.consumer}>{t.endpoint}</code>
            ))}
          </div>
          <strong>Vault key</strong>
          <div className="blocked" aria-disabled="true">
            <LockKeyhole size={18} />
            Vault unavailable
          </div>
        </>
      ) : (
        <ApiKeyForm {...props} />
      )}
      {blocked ? (
        <div className="alert" role="status">
          <LockKeyhole size={21} />
          <div>
            <strong>
              {setup ? "Your Vault isn’t set up yet" : locked ? "Your Vault is locked" : "Couldn’t check your Vault"}
            </strong>
            <p>
              {setup
                ? "Set up your Vault and save an API key, then return here to select it."
                : locked
                  ? "Unlock your Vault to choose a saved key."
                  : "Check your Vault in Settings, then try again."}
            </p>
            <button className="btn primary" onClick={() => openSettings("vault")}>
              {setup ? "Set up Vault" : locked ? "Unlock Vault" : "Open Vault"}
              <ArrowRight size={17} />
            </button>
          </div>
        </div>
      ) : (
        <button className="btn secondary wide" onClick={() => openSettings("vault")}>
          Manage Vault keys
        </button>
      )}
    </>
  );
}

export function SetupConnection({
  provider,
  alternative,
  method,
  reconnecting,
  onReconnected,
  chooseMethod,
  onChoose,
  onBack,
}: {
  provider: ModelProviderState;
  alternative?: ModelProviderState;
  method: SetupDraft["method"];
  reconnecting?: boolean;
  onReconnected: () => void;
  chooseMethod: (method: SetupDraft["method"]) => void;
  onChoose: (id: string) => void;
  onBack?: () => void;
}) {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: (value: ModelProviderUpdate) => {
      if (!connection) throw new Error("Promi is not connected");
      return updateModelProvider(connection, provider.id, value);
    },
    onSuccess: async () => {
      if (connection) await client.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      if (reconnecting) onReconnected();
    },
  });
  const active = provider.oauth?.status === "starting" || provider.oauth?.status === "awaiting_user";
  const disabled = !connection || update.isPending;
  const form = { provider, disabled, onUpdate: (value: ModelProviderUpdate) => update.mutate(value) };
  const both = provider.supportsOAuth && provider.supportsApiKey;
  const account = provider.id === "openai" ? "ChatGPT" : provider.name;
  const current = active || (provider.configured && provider.oauth?.status === "failed" && method !== "key")
    ? "oauth"
    : both
      ? method
      : provider.supportsApiKey
        ? "key"
        : provider.supportsOAuth
          ? "oauth"
          : undefined;
  const enable = provider.configured && !provider.enabled && !active && !reconnecting;
  const back = !!(current && both && !provider.oauth && !enable && !reconnecting);
  return (
    <section data-semantic-id="onboarding-provider-setup">
      <div className="connectionTitle">
        {onBack && (
          <IconAction
            label={back ? "Back to connection methods" : reconnecting ? "Back to models" : "Back to providers"}
            onClick={back ? () => chooseMethod(undefined) : onBack}
          >
            <ArrowLeft size={21} />
          </IconAction>
        )}
        <ProviderMark provider={provider} />
        <h2>
          {enable
            ? "Enable " + provider.name
            : current === "key"
              ? provider.name + " API key"
              : active
                ? "Sign in to " + account
                : (reconnecting ? "Reconnect " : "Connect ") + provider.name}
        </h2>
      </div>
      {enable ? (
        <div className="detail" data-semantic-id="onboarding-enable-provider">
          <p>Enable this connection to use its models.</p>
          <button className="btn primary" disabled={disabled} onClick={() => update.mutate({ enabled: true })}>
            {disabled ? "Enabling…" : "Enable provider"}
          </button>
        </div>
      ) : (
        <div data-semantic-id="onboarding-connect">
          {!current && both ? (
            <div className="ways">
              <button className="way" onClick={() => chooseMethod("oauth")}>
                <span className="round">
                  <UserRound size={21} />
                </span>
                <span className="txt">
                  <strong>{account} account</strong>
                  <span>Sign in through your browser.</span>
                </span>
                <ChevronRight size={19} />
              </button>
              <button className="way" onClick={() => chooseMethod("key")}>
                <span className="round">
                  <KeyRound size={21} />
                </span>
                <span className="txt">
                  <strong>Use an API key</strong>
                  <span>
                    {provider.privateCredential ? "Choose a key from your Vault." : "Enter your provider’s key."}
                  </span>
                </span>
                <ChevronRight size={19} />
              </button>
            </div>
          ) : current === "oauth" ? (
            <div className="detail" data-semantic-id="onboarding-oauth">
              {provider.oauthNotice && <p>{provider.oauthNotice}</p>}
              {provider.oauth ? (
                <OAuthForm
                  onboarding
                  {...form}
                  failureMessage="Could not finish sign-in. Try again or cancel to change methods."
                />
              ) : (
                <>
                  <p>Approve access in your browser, then come back to choose a model.</p>
                  <div className="account-actions">
                    <button className="btn primary" disabled={disabled} onClick={() => update.mutate({ oauth: true })}>
                      {disabled ? "Preparing…" : <span>Continue<span className="account-name"> to {account}</span></span>}
                      <ArrowRight size={18} aria-hidden />
                    </button>
                    {both && (
                      <button className="btn secondary" disabled={disabled} onClick={() => chooseMethod("key")}>
                        <KeyRound size={18} aria-hidden />
                        Use an API key
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : current === "key" ? (
            <div className="detail" data-semantic-id="onboarding-api-key">
              <KeySetup {...form} />
            </div>
          ) : (
            <p className="helper">Manage this connection in model settings.</p>
          )}
          {both && current && !active && (current === "key" || provider.oauth) && (
            <button
              className="plain wide"
              disabled={disabled}
              onClick={() => chooseMethod(current === "key" ? "oauth" : "key")}
            >
              {current === "key" ? "Use account sign-in instead" : "Use an API key instead"}
            </button>
          )}
        </div>
      )}
      {alternative && !active && (
        <details className="advanced">
          <summary>
            Advanced options <ChevronDown size={16} />
          </summary>
          <ProviderButton
            provider={alternative}
            onChoose={onChoose}
            description={
              alternative.id === "openai-codex"
                ? "Sign in for the separate Codex catalog."
                : "Use the standard OpenAI catalog."
            }
          />
        </details>
      )}
      {update.isError && <p role="alert">Could not update this connection. Try again or open model settings.</p>}
      {provider.oauth?.status === "awaiting_user" ? (
        <p className="note" role="status">
          <LoaderCircle className="spin" size={16} aria-hidden /> Waiting for approval
        </p>
      ) : (
        <p className="note">
          <CircleHelp size={16} />
          {provider.name}’s terms and billing apply.
        </p>
      )}
    </section>
  );
}
