import type { CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";

import { modelStateOptions, useCoreConnection } from "../app-state-query.js";
import { enabledModelOptions, type ModelOption } from "../model-options.js";
import { isThinkingLevel, ModelEffortPopover, thinkingLevelLabel } from "./ui/model-selector.js";

/** Effort value meaning "use the chat's effort". */
export const INHERIT_EFFORT = "inherit";
const SAME_AS_CHAT = "Same as chat";

const selectProviders = (
  envelope: Extract<CoreStateEnvelope, { section: "models" }>,
) => envelope.state.modelProviders;

/**
 * A settings field for a model and, optionally, its effort, using the composer's popup. The model
 * value is `provider/id`, or `defaultModel.value` for the default choice.
 */
type ModelFieldProps = {
  id: string;
  model: string;
  defaultModel?: { value: string; label: string };
  effort?: { value: string; allowed: readonly string[] };
  disabled: boolean;
  onModelChange(model: string): void;
  onEffortChange?(effort: string): void;
};

export function ModelEffortSelect(props: ModelFieldProps) {
  const connection = useCoreConnection();
  const { data: providers } = useQuery({ ...modelStateOptions(connection), select: selectProviders });
  return <ModelCatalogueSelect {...props} models={enabledModelOptions(providers ?? [])} />;
}

/** The same grouped picker, backed by a capability-specific catalogue rather than chat models. */
export function ModelCatalogueSelect({
  models,
  id,
  model,
  defaultModel,
  effort,
  disabled,
  onModelChange,
  onEffortChange,
}: ModelFieldProps & { models: readonly ModelOption[] }) {
  const selected = models.find((option) => `${option.provider}/${option.id}` === model);
  const usingDefault = defaultModel !== undefined && model === defaultModel.value;
  const modelLabel = usingDefault ? defaultModel.label : selected?.name ?? (model || "Choose a model");
  const supported = selected?.supportedThinkingLevels;
  const choices = effort?.allowed
    .filter((value) => value === effort.value || !supported || !isThinkingLevel(value) || supported.includes(value))
    .map((value) => ({ value, label: effortLabel(value) }));
  // Like the composer, skip the effort page for a model that can't think.
  const effortChoices = choices?.some((choice) => choice.value !== "off") ? choices : undefined;
  const showEffort = effort !== undefined && effortChoices !== undefined && effort.value !== INHERIT_EFFORT;
  const triggerLabel = `${selected ? `${selected.name} (${selected.provider})` : modelLabel}${showEffort ? `, effort: ${effortLabel(effort.value)}` : ""}`;

  return (
    <ModelEffortPopover
      models={models}
      model={{ value: model, label: modelLabel, ...(defaultModel ? { defaultOption: defaultModel } : {}) }}
      effort={effort && effortChoices ? { value: effort.value, choices: effortChoices } : undefined}
      trigger={{
        id,
        className: "model-field-trigger",
        label: triggerLabel,
        disabled,
        content: <>
          <span className="model-field-name">
            {modelLabel}
          </span>
          {showEffort ? <span className="model-field-effort">{effortLabel(effort.value)}</span> : null}
          <ChevronDown aria-hidden="true" />
        </>,
      }}
      placement={{ side: "bottom", align: "end" }}
      onModelChange={(next) => {
        if (next !== model) onModelChange(next);
      }}
      onEffortChange={(next) => {
        if (next !== effort?.value) onEffortChange?.(next);
      }}
    />
  );
}

export function effortLabel(value: string): string {
  if (value === INHERIT_EFFORT) return SAME_AS_CHAT;
  return isThinkingLevel(value) ? thinkingLevelLabel(value) : value;
}
