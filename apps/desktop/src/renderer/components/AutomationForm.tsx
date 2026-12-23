import { createAutomation, updateAutomation } from "@promi/client";
import { AUTOMATION_PROMPT_MAX_LENGTH, type Automation, type CoreStateEnvelope } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useId, useRef, useState, type FormEvent, type RefObject } from "react";

import { DiscardPageChanges } from "./WorkspacePageHeader.js";

import {
  invalidateCoreState,
  modelStateOptions,
  settingsStateOptions,
  useCoreConnection,
} from "../app-state-query.js";
import { errorMessage } from "../api.js";
import {
  automationInput,
  describeCron,
  draftFor,
  type AutomationDraft,
} from "../automation-form.js";
import { enabledModelOptions } from "../model-options.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { ModelEffortSelect } from "./ModelEffortSelect.js";
import { isThinkingLevel, resolveModelSelection, THINKING_LEVELS } from "./ui/model-selector.js";
import { Textarea } from "./ui/textarea.js";

const selectTimezone = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) =>
  envelope.state.config.value.timezone;
const selectModelProviders = (envelope: Extract<CoreStateEnvelope, { section: "models" }>) =>
  envelope.state.modelProviders;

export function AutomationForm({
  automation,
  onSaved,
  onCancel,
}: {
  automation: Automation | undefined;
  onSaved: (automation: Automation) => void;
  onCancel: () => void;
}) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const id = useId();
  const settingsQuery = useQuery({ ...settingsStateOptions(connection), select: selectTimezone });
  const modelsQuery = useQuery({ ...modelStateOptions(connection), select: selectModelProviders });
  const modelProviders = modelsQuery.data ?? [];
  const modelOptions = enabledModelOptions(modelProviders);
  const selectedOption = modelOptions.find((model) => {
    const provider = modelProviders.find((candidate) => candidate.id === model.provider);
    return provider?.selectedModelId === model.id && model.authenticated;
  }) ?? modelOptions.find((model) => model.authenticated) ?? modelOptions[0];
  const defaultModelRef = selectedOption ? `${selectedOption.provider}/${selectedOption.id}` : "";
  const savedTimezone = settingsQuery.data;
  // Untouched forms follow live data; an edited draft retains its original revision.
  const [editing, setEditing] = useState<{ base: Automation | undefined; draft: AutomationDraft }>();
  const draft = editing?.draft ?? draftFor(automation, savedTimezone, defaultModelRef);
  const base = editing ? editing.base : automation;
  const conflicted = Boolean(editing && base?.revision !== automation?.revision);
  // The save callback navigates before React commits the cleared draft.
  const savedDraft = useRef(false);
  const setDraft = (update: (current: AutomationDraft) => AutomationDraft): void => {
    savedDraft.current = false;
    setEditing((current) => ({
      base: current ? current.base : automation,
      draft: update(current?.draft ?? draftFor(automation, savedTimezone, defaultModelRef)),
    }));
  };
  const modelSelection = resolveModelSelection(modelOptions, draft.modelRef, draft.thinkingLevel);
  const [notice, setNotice] = useState<{ kind: "status" | "error"; message: string }>();
  const save = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is still connecting");
      if (conflicted) throw new Error("Load the latest version before saving this automation");
      if (modelSelection.selectedModel && !modelSelection.thinkingLevelSupported) {
        throw new Error("Choose a thinking level supported by the selected model");
      }
      const input = automationInput(draft);
      return automation
        ? updateAutomation(connection, automation.id, {
          ...input,
          ...(automation.inputSchema && !input.inputSchema ? { inputSchema: null } : {}),
        }, base?.revision ?? automation.revision)
        : createAutomation(connection, input);
    },
    onSuccess: async (saved) => {
      if (connection) await invalidateCoreState(queryClient, connection, "automations");
      savedDraft.current = true;
      setEditing(undefined);
      setNotice({ kind: "status", message: "Saved" });
      onSaved(saved);
    },
    onError: (error) => setNotice({ kind: "error", message: errorMessage(error) }),
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (save.isPending || conflicted) return;
    setNotice(undefined);
    save.mutate();
  };
  const changeTrigger = (triggerKind: "manual" | "schedule"): void => {
    setDraft((current) => ({ ...current, triggerKind }));
  };
  const queryError = settingsQuery.error ?? modelsQuery.error;
  const displayedNotice = notice ?? (queryError
    ? { kind: "error", message: errorMessage(queryError) }
    : undefined);

  return (
    <form className="automation-edit-form" onSubmit={submit} data-semantic-id="automation-edit-form" aria-busy={save.isPending}>
      {editing || save.isPending ? <AutomationLeaveGuard saving={save.isPending} savedDraft={savedDraft} /> : null}
      <header className="automation-page-header">
        <div><h1>{automation ? "Edit automation" : "New automation"}</h1>
        <p>Define the work once. Choose when it happens.</p></div>
      </header>

      {conflicted ? (
        <div className="automation-conflict" role="alert" data-semantic-id="automation-edit-conflict">
          This automation changed elsewhere. Your draft has been kept; load the latest version before saving.
          <Button type="button" variant="outline" disabled={save.isPending} onClick={() => {
            setEditing(undefined);
            setNotice(undefined);
          }}>Discard draft and load latest</Button>
        </div>
      ) : null}

      <Label className="automation-field automation-name-field">
        <span>Name</span>
        <Input value={draft.name} maxLength={120} required disabled={save.isPending}
          onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
      </Label>

      <section className="automation-trigger-section" aria-labelledby={`${id}-trigger`} data-semantic-id="automation-trigger-section">
        <h2 id={`${id}-trigger`}>When should it run?</h2>
        <div className="automation-trigger-options" role="group" aria-labelledby={`${id}-trigger`}>
          <Button type="button" variant="outline" className="automation-trigger-option"
            aria-pressed={draft.triggerKind === "manual"} disabled={save.isPending} onClick={() => changeTrigger("manual")}>
            Manual
          </Button>
          <Button type="button" variant="outline" className="automation-trigger-option"
            aria-pressed={draft.triggerKind === "schedule"} disabled={save.isPending} onClick={() => changeTrigger("schedule")}>
            Schedule
          </Button>
        </div>
        {draft.triggerKind === "schedule" ? (
          <div className="automation-field-pair" data-semantic-id="automation-schedule-fields">
            <Label className="automation-field" data-semantic-id="automation-cron-field">
              <span>CRON</span>
              <Input value={draft.cron} maxLength={200} required disabled={save.isPending} autoCapitalize="off" autoCorrect="off" spellCheck={false}
                aria-describedby={`${id}-cron-help`}
                onChange={(event) => setDraft((current) => ({ ...current, cron: event.target.value }))} />
              <small id={`${id}-cron-help`} className="automation-field-help" aria-live="polite">{describeCron(draft.cron)}</small>
            </Label>
            <Label className="automation-field">
              <span>Timezone</span>
              <Input value={draft.timezone} required maxLength={200} disabled={save.isPending}
                onChange={(event) => setDraft((current) => ({ ...current, timezone: event.target.value }))} />
            </Label>
          </div>
        ) : (
          <>
            <p className="automation-field-help" data-semantic-id="automation-manual-trigger">
              Starts only when you run it yourself or ask Promi to trigger it.
            </p>
            <Label className="automation-field automation-input-schema-field" data-semantic-id="automation-input-schema-field">
              <span>Input arguments schema <small>Optional · JSON Schema</small></span>
              <Textarea value={draft.inputSchemaText} maxLength={32_000} disabled={save.isPending}
                placeholder={'{\n  "type": "object",\n  "properties": { "githubUrl": { "type": "string", "format": "uri" } },\n  "required": ["githubUrl"],\n  "additionalProperties": false\n}'}
                spellCheck={false}
                onChange={(event) => setDraft((current) => ({ ...current, inputSchemaText: event.target.value }))} />
              <small className="automation-field-help">Runs with a schema require matching JSON arguments. Leave empty for runs without input.</small>
            </Label>
          </>
        )}
      </section>

      <section className="automation-field automation-prompt-field" data-semantic-id="automation-prompt-field">
        <h2><Label htmlFor={`${id}-prompt`}>What should Promi do?</Label></h2>
        <Textarea id={`${id}-prompt`} value={draft.prompt} maxLength={AUTOMATION_PROMPT_MAX_LENGTH} required disabled={save.isPending}
          aria-describedby={`${id}-prompt-help`}
          onChange={(event) => setDraft((current) => ({ ...current, prompt: event.target.value }))} />
        <small id={`${id}-prompt-help`} className="automation-field-help">
          Include enough context to run independently. Automations cannot ask follow-up questions.
        </small>
      </section>

      <div className="automation-field" data-semantic-id="automation-model-fields">
        <Label htmlFor={`${id}-model`}>Model</Label>
        <ModelEffortSelect id={`${id}-model`} model={draft.modelRef}
          effort={{ value: draft.thinkingLevel, allowed: THINKING_LEVELS }}
          disabled={save.isPending}
          onModelChange={(modelRef) => setDraft((current) => ({
            ...current,
            modelRef,
            thinkingLevel: resolveModelSelection(modelOptions, modelRef, current.thinkingLevel).selectedThinkingLevel,
          }))}
          onEffortChange={(level) => {
            if (isThinkingLevel(level)) setDraft((current) => ({ ...current, thinkingLevel: level }));
          }} />
      </div>

      <footer className="automation-form-actions" data-semantic-id="automation-form-actions">
        <span className={displayedNotice?.kind === "error" ? "automation-notice error" : "automation-notice"}
          role={displayedNotice?.kind === "error" ? "alert" : "status"}>
          {displayedNotice?.message ?? (automation ? "Changes apply to future runs." : "Review the configuration before creating.")}
        </span>
        <Button type="button" variant="outline" disabled={save.isPending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!connection || save.isPending || conflicted}>
          {save.isPending ? "Saving…" : automation ? "Save changes" : "Create automation"}
        </Button>
      </footer>
    </form>
  );
}

// While saving, wait for the result rather than offering to discard an in-flight write.
function AutomationLeaveGuard({ saving, savedDraft }: { saving: boolean; savedDraft: RefObject<boolean> }) {
  const blocker = useBlocker({ shouldBlockFn: () => !savedDraft.current, withResolver: !saving });
  return blocker?.status === "blocked" ? <DiscardPageChanges page="automation" onKeep={blocker.reset} onDiscard={blocker.proceed} /> : null;
}
