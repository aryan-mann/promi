import type { ModelProviderState } from "@promi/protocol";
import { updateModelProvider } from "@promi/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CircleCheck,
  LoaderCircle,
  Plus,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { coreStateKey, modelStateOptions, useCoreConnection } from "../app-state-query.js";
import { assetUrl } from "../asset-url.js";
import { disconnectUpdate, resolveSetupChoice } from "../model-onboarding-state.js";
import type { useModelSetup } from "../use-model-setup.js";
import { Promi } from "./Promi.js";
import { ProviderMark, WelcomeStars } from "./ProviderMark.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog.js";
import { SetupConnection } from "./SetupConnection.js";
import { ModelChoice, ProviderPicker, ProviderButton } from "./SetupPicker.js";

export interface ModelOnboardingProps {
  setup: ReturnType<typeof useModelSetup>;
}

function connected(p: ModelProviderState) {
  return p.configured && p.enabled && p.oauth?.status !== "starting" && p.oauth?.status !== "awaiting_user";
}

export default function ModelOnboarding({ setup }: ModelOnboardingProps) {
  const connection = useCoreConnection();
  const models = useQuery(modelStateOptions(connection));
  const providers = models.data?.state.modelProviders ?? [];
  const { draft, setDraft, selection } = setup;
  const provider = providers.find((p) => p.id === draft.provider);
  const otherId = provider?.id === "openai" ? "openai-codex" : provider?.id === "openai-codex" ? "openai" : undefined;
  const alternative = providers.find((p) => p.id === otherId);
  const choice = resolveSetupChoice(providers, draft.choice);
  const ready = provider && connected(provider) && !draft.reconnecting && !provider.oauth;
  const [disconnectId, setDisconnectId] = useState<string>();
  const client = useQueryClient();
  const disconnect = useMutation({
    mutationFn: async (target: ModelProviderState) => {
      if (!connection) throw new Error("Promi is not connected");
      await updateModelProvider(connection, target.id, disconnectUpdate(target));
    },
    onSuccess: (_, target) => {
      setDisconnectId(undefined);
      setDraft(current => {
        if (current.provider !== target.id) return current;
        return current.choice && current.choice.provider !== target.id ? { choice: current.choice } : {};
      });
    },
    onSettled: async () => {
      if (connection) await client.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
    },
  });
  const summary = choice && ((!draft.provider && !draft.adding) || (draft.adding && ready));
  const starting = selection.isPending;
  const step = summary || starting ? 3 : ready ? 2 : provider ? 1 : 0;
  const panel = useRef<HTMLDivElement>(null);
  const view = [step, draft.provider, draft.method, draft.adding, starting].join("/");
  useEffect(() => {
    panel.current?.closest(".model-onboarding-page")?.scrollTo(0, 0);
    panel.current?.focus({ preventScroll: true });
  }, [view]);
  const choose = (id: string) => {
    selection.reset();
    setDraft({
      provider: id,
      choice: choice && draft.choice,
      adding: !!choice && !providers.find((p) => p.id === id)?.configured,
    });
  };
  const back = () => setDraft(choice ? { choice: draft.choice, adding: true } : {});
  const done = () => setDraft({ choice: draft.choice });
  const connectedProviders = providers.filter(connected);
  const error = connection && models.isError;
  return (
    <section className="model-onboarding" data-semantic-id="model-onboarding" aria-label="Model connection setup">
      <div className="sky" aria-hidden>
        <picture>
          <source media="(max-width:560px)" srcSet={assetUrl("valley-small.png")} />
          <source media="(max-width:880px)" srcSet={assetUrl("valley-medium.png")} />
          <img className="valley" src={assetUrl("valley-wide.png")} alt="" />
        </picture>
        <div className="friend" data-semantic-id="onboarding-mascot">
          <Promi mode={starting ? "thinking" : summary ? "jumping" : step === 0 ? "waving" : "idle"} />
        </div>
      </div>
      <div className="layout">
        <section className="welcome">
          <h1 aria-label="Welcome to Promi">
            Welcome to
            <br />
            <em>Promi</em>
            <WelcomeStars />
          </h1>
          <p>
            {summary
              ? "You can add providers or change your default model anytime in Settings."
              : choice
                ? "Your default model stays the same when you add a provider."
                : "Connect a provider and choose a model to start your first chat."}
          </p>
        </section>
        <div className="panel" ref={panel} tabIndex={-1} aria-label="Model setup" role="region">
          {choice && !summary && !starting ? (
            <div className="addon">
              <button className="plain" onClick={done}>
                <ArrowLeft size={17} />
                Back to summary
              </button>
              <span>
                <CircleCheck size={17} />
                {connectedProviders.length} connected
              </span>
            </div>
          ) : (
            <nav className="steps" aria-label="Setup progress">
              {["Provider", "Connect", "Model"].map((name, i) => (
                <Fragment key={name}>
                  {i > 0 && <i />}
                  <button
                    className={step === i ? "current" : i < step ? "done" : ""}
                    aria-current={step === i ? "step" : undefined}
                    disabled={starting || i >= step || !!summary || (i === 1 && ready)}
                    onClick={back}
                  >
                    <b>{step > i ? <Check size={15} /> : i + 1}</b>
                    {name}
                  </button>
                </Fragment>
              ))}
            </nav>
          )}
          <div className="panelbody">
            {starting ? (
              <div className="busy" role="status">
                <LoaderCircle size={32} className="spin" />
                <h2>Getting your chat ready…</h2>
                <p>Connecting {choice?.model.name ?? "your model"} to Promi.</p>
              </div>
            ) : !connection ? (
              <p role="status">Promi is disconnected. Waiting to reconnect…</p>
            ) : models.isPending ? (
              <p role="status">Loading providers…</p>
            ) : error ? (
              <section data-semantic-id="onboarding-query-error" role="alert">
                <p>Could not load providers.</p>
                <button className="btn secondary" onClick={() => void models.refetch()} disabled={models.isFetching}>
                  Try again
                </button>
              </section>
            ) : summary && choice ? (
              <section className="finished">
                <h2>You’re ready to chat</h2>
                <p className="helper">Want to connect another provider before you start?</p>
                <div className="links scroll" aria-label="Connected providers">
                  {[choice.provider, ...connectedProviders.filter((p) => p.id !== choice.provider.id)].map((p) => (
                    <button
                      key={p.id}
                      className="linkrow"
                      onClick={() => choose(p.id)}
                      aria-label={"Choose a default model from " + p.name}
                    >
                      <ProviderMark provider={p} />
                      <span className="txt">
                        <strong>{p.name}</strong>
                        <span>{choice.provider.id === p.id ? choice.model.name : "Connected"}</span>
                      </span>
                      {choice.provider.id === p.id && <span className="defaulttag">Default</span>}
                      <ChevronRight size={18} />
                    </button>
                  ))}
                </div>
                {selection.isError && (
                  <p role="alert">Couldn’t confirm the model. Check your connection and try again.</p>
                )}
                <div className="nextsteps">
                  <button
                    className="btn primary wide"
                    onClick={() => selection.mutate({ provider: choice.provider.id, model: choice.model.id })}
                  >
                    Start chatting
                    <ArrowRight size={18} />
                  </button>
                  {connectedProviders.length < providers.length && (
                    <button className="btn secondary wide" onClick={back}>
                      <Plus size={19} />
                      Connect another provider
                    </button>
                  )}
                </div>
                <small>
                  In a new Main Chat, Promi sends “Hi Promi!” to {choice.provider.name}.<br />
                  Provider charges may apply.
                </small>
              </section>
            ) : provider ? (
              ready ? (
                <>
                  <ModelChoice
                    key={provider.id}
                    provider={provider}
                    initial={choice?.provider.id === provider.id ? choice.model.id : undefined}
                    onChoose={(model) => setDraft({ choice: { provider: provider.id, model } })}
                    onBack={back}
                    onReconnect={() => setDraft({
                      ...draft, reconnecting: true, adding: false,
                      method: provider.usesOAuth || provider.credentialSource === "OAuth" ? "oauth" : provider.supportsApiKey ? "key" : "oauth",
                    })}
                    onDisconnect={() => { disconnect.reset(); setDisconnectId(provider.id); }}
                  />
                  <Dialog open={disconnectId === provider.id} onOpenChange={open => { if (!open && !disconnect.isPending) setDisconnectId(undefined); }}>
                    <DialogContent className="setup-disconnect" showCloseButton={false}>
                      <DialogTitle>Disconnect {provider.name}?</DialogTitle>
                      <DialogDescription>
                        {disconnectUpdate(provider).removeCredential
                          ? "Promi will remove the saved " + (provider.usesOAuth || provider.credentialSource === "OAuth" ? "sign-in" : "API key") + " and disable this provider for all chats."
                          : "Promi will disable this provider for all chats. Your Vault and device credentials will stay intact."}
                      </DialogDescription>
                      {disconnect.isError && <p role="alert">Couldn’t disconnect. Check your connection and try again.</p>}
                      <DialogFooter>
                        <Button variant="outline" disabled={disconnect.isPending} onClick={() => setDisconnectId(undefined)}>Cancel</Button>
                        <Button variant="destructive" disabled={disconnect.isPending} onClick={() => disconnect.mutate(provider)}>
                          {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                  {alternative && (
                    <details className="advanced">
                      <summary>Advanced options</summary>
                      <ProviderButton provider={alternative} onChoose={choose} />
                    </details>
                  )}
                </>
              ) : (
                <SetupConnection
                  key={provider.id}
                  provider={provider}
                  alternative={alternative}
                  method={draft.method}
                  reconnecting={draft.reconnecting}
                  onReconnected={() => setDraft(current =>
                    current.provider === provider.id && current.reconnecting ? { ...current, reconnecting: false } : current
                  )}
                  chooseMethod={(method) => setDraft({ ...draft, method })}
                  onChoose={choose}
                  onBack={choice ? undefined : draft.reconnecting ? () => choose(provider.id) : back}
                />
              )
            ) : (
              <>
                {(draft.provider || (draft.choice && !choice)) && (
                  <p role="status">That connection is no longer available. Choose another provider.</p>
                )}
                <ProviderPicker providers={providers} adding={!!choice} onChoose={choose} />
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
