import type { AppInteraction, AppInteractionResponse } from "@promi/protocol";
import { Hammer, Power, Undo2, XCircle } from "lucide-react";
import { useState, type ComponentType } from "react";

import type { ModelOption } from "../model-options.js";
import { terminalTextContent } from "../terminal-text.js";
import { pluginInstallConfirmation } from "./PluginInstallCard.js";
import { CardFaces } from "./CardFaces.js";
import { TerminalText } from "./TerminalText.js";
import { VaultPrivateInput } from "./VaultPrivateInput.js";
import { ServiceSignIn } from "./ServiceSignIn.js";
import { connectionDisplayName } from "./ConnectionSettings.js";
import { CredentialSelection } from "./CredentialSelection.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";
import { Textarea } from "./ui/textarea.js";

interface InteractionViewProps {
  interaction: AppInteraction;
  models: readonly ModelOption[];
  onRespond(response: AppInteractionResponse): Promise<void>;
}

type InteractionView = ComponentType<InteractionViewProps>;

/**
 * Renderer-owned interaction registry.
 *
 * The core publishes only validated data keyed by a stable kind; React implementations stay in
 * the sandboxed renderer and are never sent across the process boundary as code.
 */
const interactionViews = new Map<AppInteraction["kind"], InteractionView>();

export function registerInteractionView(kind: AppInteraction["kind"], view: InteractionView): void {
  if (interactionViews.has(kind)) throw new Error(`Interaction view already registered: ${kind}`);
  interactionViews.set(kind, view);
}

export function Interaction({ interaction, models, onRespond }: InteractionViewProps) {
  const View = interactionViews.get(interaction.kind);
  if (!View) return null;
  return <View interaction={interaction} models={models} onRespond={onRespond} />;
}

function SelectInteraction({ interaction, onRespond }: InteractionViewProps) {
  if (interaction.kind !== "select") return null;
  const [selected, setSelected] = useState(interaction.options[0] ?? "");
  const [submitting, setSubmitting] = useState(false);

  return (
    <form
      className="interaction-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (!selected || submitting) return;
        setSubmitting(true);
        void onRespond({ kind: "select", interactionId: interaction.id, value: selected }).finally(() =>
          setSubmitting(false),
        );
      }}
    >
      <div className="interaction-heading">
        <strong><TerminalText value={interaction.title} /></strong>
      </div>
      <div className="interaction-content">
        <RadioGroup
          className="interaction-options"
          value={selected}
          disabled={submitting}
          onValueChange={(value) => setSelected(value)}
          aria-label={terminalTextContent(interaction.title)}
        >
          {interaction.options.map((option, index) => (
            <Label
              htmlFor={`select-${interaction.id}-${index}`}
              className={selected === option ? "interaction-option selected" : "interaction-option"}
              key={index}
            >
              <RadioGroupItem
                id={`select-${interaction.id}-${index}`}
                value={option}
                disabled={submitting}
              />
              <span className="interaction-option-copy">
                <strong><TerminalText value={option} /></strong>
              </span>
            </Label>
          ))}
        </RadioGroup>
      </div>
      <InteractionActions
        interactionId={interaction.id}
        submitting={submitting}
        submitLabel="Select"
        submitDisabled={!selected}
        onRespond={onRespond}
      />
    </form>
  );
}

const lifecycleHeading = {
  rebuild: { Icon: Hammer, title: "Rebuild Promi?" },
  restart: { Icon: Power, title: "Restart Promi?" },
  rollback: { Icon: Undo2, title: "Roll back Promi?" },
  cancel: { Icon: XCircle, title: "Cancel this Promi operation?" },
};

function ConfirmInteraction({ interaction, onRespond }: InteractionViewProps) {
  if (interaction.kind !== "confirm") return null;
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const respond = (confirmed: boolean): void => {
    if (submitting) return;
    setSubmitting(true);
    setFailed(false);
    void onRespond({ kind: "confirm", interactionId: interaction.id, confirmed })
      .catch(() => setFailed(true)).finally(() => setSubmitting(false));
  };
  const install = pluginInstallConfirmation(interaction, submitting, respond, failed);
  if (install) return <div className="chat-plugin-change" data-semantic-id="confirmation-card">
    {install}
  </div>;
  const action = interaction.lifecycle?.action;
  const heading = action && lifecycleHeading[action];
  const details = interaction.details && <>
    <strong><TerminalText value={interaction.details.label} /></strong>
    <pre className="interaction-details-content" data-format={interaction.details.format ?? "text"}>
      {interaction.details.content}
    </pre>
  </>;
  const front = <>
    <div className="interaction-heading">
      {heading ? <><heading.Icon aria-hidden="true" /><strong>{heading.title}</strong></>
        : <strong><TerminalText value={interaction.title} /></strong>}
    </div>
    {interaction.message ? <div className="interaction-content"><div className="interaction-message">
      {action ? interaction.message.split("\n").map((line, index) => <TerminalText key={index} value={line} />)
        : <TerminalText value={interaction.message} />}
    </div></div> : details && <div className="interaction-content">{details}</div>}
    {failed && <p role="alert">Couldn’t confirm the outcome. Check the current status before trying again.</p>}
    <div className="interaction-actions">
      <Button type="button" variant="ghost" className="interaction-cancel" disabled={submitting} onClick={() => respond(false)}>
        {action === "cancel" ? "Keep going" : interaction.confirmLabel ? "Cancel" : "No"}
      </Button>
      <Button type="button" className="interaction-submit" disabled={submitting} onClick={() => respond(true)}>
        {interaction.confirmLabel ?? "Yes"}
      </Button>
    </div>
  </>;
  return <div className="interaction-card confirm-interaction" data-semantic-id="confirmation-card" data-lifecycle={action}>
    {details && interaction.message ? <CardFaces key={interaction.id} label={heading?.title ?? interaction.title} details={details}>
      {front}
    </CardFaces> : front}
  </div>;
}

function ActionCardInteraction({ interaction, onRespond }: InteractionViewProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(false);
  if (interaction.kind !== "action_card") return null;
  const running = interaction.state === "running";
  const respond = (kind: "cancel" | "action_card") => {
    setSubmitting(true);
    setError(false);
    void onRespond({ kind, interactionId: interaction.id }).catch(() => setError(true)).finally(() => setSubmitting(false));
  };
  return <div className="interaction-card" data-semantic-id="action-card">
    <div className="interaction-heading"><strong><TerminalText value={interaction.title} /></strong></div>
    {interaction.description ? <div className="interaction-content"><div className="interaction-message"><TerminalText value={interaction.description} /></div></div> : null}
    {interaction.signIn ? <div className="interaction-content"><ServiceSignIn server={interaction.signIn.server}
      name={connectionDisplayName(interaction.signIn.server, new Map())} status={running ? "pending" : "available"} cardId={interaction.id} /></div>
      : running ? <div className="interaction-content" role="status">In progress…</div> : null}
    {error ? <div className="interaction-content" role="alert">Could not update this action.</div> : null}
    <div className="interaction-actions">
      <Button type="button" variant="ghost" disabled={submitting} onClick={() => respond("cancel")}>Cancel</Button>
      {!running && !interaction.signIn ? <Button type="button" disabled={submitting} onClick={() => respond("action_card")}>{interaction.buttonLabel}</Button> : null}
    </div>
  </div>;
}

function InputInteraction({ interaction, onRespond }: InteractionViewProps) {
  if (interaction.kind !== "input") return null;
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  return (
    <form
      className="interaction-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (submitting) return;
        setSubmitting(true);
        void onRespond({ kind: "input", interactionId: interaction.id, value }).finally(() => setSubmitting(false));
      }}
    >
      <div className="interaction-heading">
        <strong><TerminalText value={interaction.title} /></strong>
      </div>
      <div className="interaction-content">
        <Input
          className="interaction-input"
          value={value}
          placeholder={interaction.placeholder ? terminalTextContent(interaction.placeholder) : undefined}
          disabled={submitting}
          autoFocus
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <InteractionActions
        interactionId={interaction.id}
        submitting={submitting}
        submitLabel="Continue"
        onRespond={onRespond}
      />
    </form>
  );
}

function EditorInteraction({ interaction, onRespond }: InteractionViewProps) {
  if (interaction.kind !== "editor") return null;
  const [value, setValue] = useState(interaction.prefill ?? "");
  const [submitting, setSubmitting] = useState(false);
  return (
    <form
      className="interaction-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (submitting) return;
        setSubmitting(true);
        void onRespond({ kind: "editor", interactionId: interaction.id, value }).finally(() =>
          setSubmitting(false),
        );
      }}
    >
      <div className="interaction-heading">
        <strong><TerminalText value={interaction.title} /></strong>
      </div>
      <div className="interaction-content">
        <Textarea
          className="interaction-editor"
          value={value}
          disabled={submitting}
          autoFocus
          rows={10}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <InteractionActions
        interactionId={interaction.id}
        submitting={submitting}
        submitLabel="Continue"
        onRespond={onRespond}
      />
    </form>
  );
}

function ModelSelection({ interaction, models, onRespond }: InteractionViewProps) {
  if (interaction.kind !== "model_selection") return null;
  const [query, setQuery] = useState(interaction.query ?? "");
  const [selected, setSelected] = useState(interaction.currentModelRef ?? "");
  const [submitting, setSubmitting] = useState(false);
  const normalized = query.trim().toLocaleLowerCase();
  const matches = models
    .filter((model) => {
      if (!normalized) return true;
      return `${model.provider}/${model.id} ${model.name}`.toLocaleLowerCase().includes(normalized);
    })
    .slice(0, 100);

  return (
    <form
      className="interaction-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (!selected || submitting) return;
        setSubmitting(true);
        void onRespond({
          kind: "model_selection",
          interactionId: interaction.id,
          modelRef: selected,
        }).finally(() => setSubmitting(false));
      }}
    >
      <div className="interaction-heading">
        <strong>{interaction.title}</strong>
        <span>Search by model or provider.</span>
      </div>
      <div className="interaction-content">
        <Input
          className="interaction-input"
          value={query}
          placeholder="Search models"
          autoFocus
          disabled={submitting}
          onChange={(event) => setQuery(event.target.value)}
        />
        <RadioGroup
          className="interaction-options"
          value={selected}
          disabled={submitting}
          onValueChange={(value) => setSelected(value)}
          aria-label={interaction.title}
        >
          {matches.map((model) => {
            const ref = `${model.provider}/${model.id}`;
            return (
              <Label
                htmlFor={`model-${interaction.id}-${model.id}`}
                className={selected === ref ? "interaction-option selected" : "interaction-option"}
                key={ref}
              >
                <RadioGroupItem
                  id={`model-${interaction.id}-${model.id}`}
                  value={ref}
                  disabled={submitting || !model.authenticated}
                />
                <span className="interaction-option-copy">
                  <strong>
                    {model.name}
                    {model.authenticated ? "" : " (no credentials)"}
                  </strong>
                  <span>{model.provider}</span>
                  <code>{ref}</code>
                </span>
              </Label>
            );
          })}
          {matches.length === 0 ? <span className="interaction-empty">No matching models</span> : null}
        </RadioGroup>
      </div>
      <InteractionActions
        interactionId={interaction.id}
        submitting={submitting}
        submitLabel="Use model"
        submitDisabled={!selected}
        onRespond={onRespond}
      />
    </form>
  );
}

/* ui tool activity renders at its persisted tool-call position in UiToolActivity.tsx. */
function DebugInteraction({ interaction, onRespond }: InteractionViewProps) {
  if (interaction.kind !== "debug") return null;
  const [closing, setClosing] = useState(false);
  const inactiveTools = interaction.tools.filter((tool) => !tool.active);

  return (
    <div className="interaction-card debug-interaction">
      <div className="interaction-heading">
        <strong>{interaction.title}</strong>
        <span>Raw details from this conversation. Tool arguments and model metadata may be included.</span>
      </div>
      <div className="interaction-content debug-content">
        <section>
          <h3>Direct tools ({interaction.activeTools.length})</h3>
          {interaction.activeTools.length === 0 ? (
            <p className="interaction-empty">No tools are directly available.</p>
          ) : (
            <div className="debug-tool-list">
              {interaction.tools.filter((tool) => tool.active).map((tool) => (
                <div className="debug-tool" key={tool.name}>
                  <code>{tool.name}</code>
                  <span>{tool.description}</span>
                  <small>{tool.source}</small>
                  <small>{tool.path}</small>
                </div>
              ))}
            </div>
          )}
        </section>
        {inactiveTools.length > 0 ? (
          <details>
            <summary>Registered but not direct ({inactiveTools.length})</summary>
            <div className="debug-tool-list">
              {inactiveTools.map((tool) => (
                <div className="debug-tool" key={tool.name}>
                  <code>{tool.name}</code>
                  <span>{tool.description}</span>
                  <small>{tool.source}</small>
                  <small>{tool.path}</small>
                </div>
              ))}
            </div>
          </details>
        ) : null}
        <section>
          <h3>Raw transcript</h3>
          <pre className="debug-transcript">{interaction.rawTranscript}</pre>
        </section>
      </div>
      <div className="interaction-actions">
        <Button
          type="button"
          className="interaction-submit"
          disabled={closing}
          onClick={() => {
            setClosing(true);
            void onRespond({ kind: "cancel", interactionId: interaction.id }).finally(() => setClosing(false));
          }}
        >
          {closing ? "Closing…" : "Close"}
        </Button>
      </div>
    </div>
  );
}

function InteractionActions({
  interactionId,
  submitting,
  submitLabel,
  submitDisabled = false,
  onRespond,
}: {
  interactionId: string;
  submitting: boolean;
  submitLabel: string;
  submitDisabled?: boolean;
  onRespond(response: AppInteractionResponse): Promise<void>;
}) {
  return (
    <div className="interaction-actions">
      <Button
        type="button"
        variant="ghost"
        className="interaction-cancel"
        disabled={submitting}
        onClick={() => void onRespond({ kind: "cancel", interactionId })}
      >
        Cancel
      </Button>
      <Button type="submit" className="interaction-submit" disabled={submitting || submitDisabled}>
        {submitting ? "Working…" : submitLabel}
      </Button>
    </div>
  );
}

function VaultInput({ interaction, onRespond }: InteractionViewProps) {
  return interaction.kind === "vault_input" ? <VaultPrivateInput interaction={interaction} onRespond={onRespond} /> : null;
}

function CredentialChoice({ interaction, onRespond }: InteractionViewProps) {
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  if (interaction.kind !== "credential_select") return null;
  const respond = (response: AppInteractionResponse) => {
    if (submitting) return;
    setSubmitting(true);
    setFailed(false);
    void onRespond(response).catch(() => setFailed(true)).finally(() => setSubmitting(false));
  };
  return <>
    <CredentialSelection key={interaction.id} details={interaction.details} disabled={submitting}
      onSelect={(selection, hostApproval) => respond({ kind: "credential_select", interactionId: interaction.id, selection, hostApproval })}
      onCancel={() => respond({ kind: "cancel", interactionId: interaction.id })} />
    {failed && <p role="alert">Couldn’t confirm the response. Check key access before trying again.</p>}
  </>;
}

registerInteractionView("credential_select", CredentialChoice);
registerInteractionView("vault_input", VaultInput);
registerInteractionView("select", SelectInteraction);
registerInteractionView("confirm", ConfirmInteraction);
registerInteractionView("action_card", ActionCardInteraction);
registerInteractionView("input", InputInteraction);
registerInteractionView("editor", EditorInteraction);
registerInteractionView("model_selection", ModelSelection);
registerInteractionView("debug", DebugInteraction);
