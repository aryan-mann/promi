import type { ThinkingLevel } from "@promi/protocol";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Zap,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ModelOption } from "../../model-options.js";
import { ModelOptionList } from "../ModelOptionList.js";
import { Button } from "./button.js";
import { Label } from "./label.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select.js";

interface ModelSelectorProps {
  models: readonly ModelOption[];
  modelRef: string | undefined;
  thinkingLevel: ThinkingLevel;
  disabled?: boolean;
  variant?: "compact" | "fields";
  fieldClassName?: string;
  selectClassName?: string;
  /** Optional composer content inside the summary popup, never beside its compact trigger. */
  summaryHeader?: SummaryHeader;
  /** Hide the Model and Effort rows until the header's toggle expands them. */
  collapseSummaryRows?: boolean;
  /** Compact only: show the picker itself, without its trigger, inside another surface. */
  inline?: boolean;
  onModelChange(modelRef: string, compatibleThinkingLevel: ThinkingLevel): void;
  onThinkingChange(level: ThinkingLevel): void;
}

export interface ResolvedModelSelection {
  selectedModel: ModelOption | undefined;
  supportedThinkingLevels: readonly ThinkingLevel[];
  displayedThinkingLevels: readonly ThinkingLevel[];
  selectedThinkingLevel: ThinkingLevel;
  thinkingLevelSupported: boolean;
}

/** Lets popup header content reveal the Model and Effort rows it hides by default. */
export interface SummaryRowsToggle {
  expanded: boolean;
  setExpanded(expanded: boolean): void;
}
type SummaryHeader = ReactNode | ((rows: SummaryRowsToggle) => ReactNode);

type ModelControlPage = "summary" | "models" | "effort";
/** Stands in for an empty "use the default" model value inside the option list. */
const DEFAULT_MODEL = "__promi_default_model__";

/** Shared model and thinking selector for compact composer controls and form fields. */
export function ModelSelector(props: ModelSelectorProps) {
  const selection = resolveModelSelection(
    props.models,
    props.modelRef,
    props.thinkingLevel,
  );
  const changeModel = (modelRef: string): void => {
    const next = resolveModelSelection(props.models, modelRef, props.thinkingLevel);
    props.onModelChange(modelRef, next.selectedThinkingLevel);
  };

  return props.variant === "fields" ? (
    <ModelSelectorFields
      {...props}
      selection={selection}
      onResolvedModelChange={changeModel}
    />
  ) : (
    <CompactModelSelector
      {...props}
      selection={selection}
      onResolvedModelChange={changeModel}
    />
  );
}

function CompactModelSelector({
  models,
  modelRef,
  thinkingLevel,
  disabled = false,
  onThinkingChange,
  summaryHeader,
  collapseSummaryRows,
  inline,
  selection,
  onResolvedModelChange,
}: ModelSelectorProps & {
  selection: ResolvedModelSelection;
  onResolvedModelChange(modelRef: string): void;
}) {
  const supportsThinking = supportsReasoning(selection.supportedThinkingLevels) || thinkingLevel !== "off";
  const modelLabel = selection.selectedModel?.name ?? modelRef ?? "Model";
  const effortLabel = `${thinkingLevelLabel(thinkingLevel)}${selection.thinkingLevelSupported ? "" : " · Unsupported"}`;
  const triggerLabel = selection.selectedModel
    ? `Model: ${selection.selectedModel.name}${supportsThinking
      ? `, effort: ${effortLabel}`
      : ""}`
    : models.length > 0
      ? "Choose a model"
      : "No models available";

  return (
    <ModelEffortPopover
      models={models}
      model={{ value: modelRef ?? "", label: modelLabel }}
      effort={supportsThinking ? {
        value: thinkingLevel,
        choices: selection.supportedThinkingLevels.map((level) => ({ value: level, label: thinkingLevelLabel(level) })),
      } : undefined}
      trigger={{
        className: "model-control-trigger",
        label: triggerLabel,
        disabled: disabled || models.length === 0,
        content: <>
          <Zap className="model-control-icon" fill="currentColor" aria-hidden="true" />
          <span className="model-control-name">{modelLabel}</span>
          {modelRef && !selection.selectedModel?.authenticated ? <span className="model-control-effort">Unavailable</span> : null}
          {supportsThinking ? (
            <span className="model-control-effort">
              {effortLabel}
            </span>
          ) : null}
          <ChevronDown className="model-control-chevron" aria-hidden="true" />
        </>,
      }}
      placement={{ side: "top", align: "start" }}
      inline={inline}
      summaryHeader={summaryHeader}
      collapseSummaryRows={collapseSummaryRows}
      onModelChange={onResolvedModelChange}
      onEffortChange={(level) => {
        if (isThinkingLevel(level)) onThinkingChange(level);
      }}
    />
  );
}

export interface ModelEffortChoice {
  value: string;
  label: string;
}

/**
 * The composer's model and effort popup: a summary with Model and Effort rows, each opening its
 * own list. Settings reuse it with their own trigger and optional "default" choices.
 */
export function ModelEffortPopover({
  models,
  model,
  effort,
  trigger,
  placement,
  summaryHeader,
  collapseSummaryRows = false,
  onModelChange,
  onEffortChange,
  inline = false,
}: {
  models: readonly ModelOption[];
  /** `defaultOption` adds a first choice, such as "Same as chat", for an empty value. */
  model: { value: string; label: string; defaultOption?: ModelEffortChoice };
  /** Omit when the selected model has no effort to choose. */
  effort: { value: string; choices: readonly ModelEffortChoice[] } | undefined;
  trigger: { className: string; label: string; disabled: boolean; content: ReactNode; id?: string };
  placement: { side: "top" | "bottom"; align: "start" | "end" };
  summaryHeader?: SummaryHeader;
  collapseSummaryRows?: boolean;
  onModelChange(modelRef: string): void;
  onEffortChange(value: string): void;
  /** Render the picker itself, without its trigger and popover, inside another surface (a menu). */
  inline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<ModelControlPage>("summary");
  const [rowsExpanded, setRowsExpanded] = useState(false);
  const close = () => {
    setOpen(false);
    setPage("summary");
    setRowsExpanded(false);
  };
  const showRows = !collapseSummaryRows || rowsExpanded;
  const effortLabel = effort?.choices.find((choice) => choice.value === effort.value)?.label ?? effort?.value;

  const pages = (
    <>
        {page === "summary" ? (
          <div className="model-control-summary">
            {typeof summaryHeader === "function" ? summaryHeader({ expanded: rowsExpanded, setExpanded: setRowsExpanded }) : summaryHeader}
            {showRows ? <>
            <Button unstyled
              type="button"
              className="model-control-summary-row"
              disabled={trigger.disabled}
              onClick={() => setPage("models")}
            >
              <span>Model</span>
              <span className="model-control-summary-value">
                <span>{model.label}</span>
                <ChevronRight aria-hidden="true" />
              </span>
            </Button>
            {effort ? (
              <Button unstyled
                type="button"
                className="model-control-summary-row"
                disabled={trigger.disabled}
                onClick={() => setPage("effort")}
              >
                <span>Effort</span>
                <span className="model-control-summary-value">
                  <span>{effortLabel}</span>
                  <ChevronRight aria-hidden="true" />
                </span>
              </Button>
            ) : null}
            </> : null}
          </div>
        ) : null}

        {page === "models" ? (
          <div className="model-control-page">
            <Button unstyled
              type="button"
              className="model-control-back"
              onClick={() => setPage("summary")}
            >
              <ChevronLeft aria-hidden="true" />
              Model
            </Button>
            <ModelOptionList
              models={models}
              disabled={trigger.disabled}
              value={model.defaultOption && model.value === model.defaultOption.value ? DEFAULT_MODEL : model.value}
              defaultOption={model.defaultOption ? { value: DEFAULT_MODEL, label: model.defaultOption.label } : undefined}
              onChange={(ref) => {
                if (trigger.disabled) return;
                onModelChange(ref === DEFAULT_MODEL && model.defaultOption ? model.defaultOption.value : ref);
                close();
              }}
            />
          </div>
        ) : null}

        {page === "effort" && effort ? (
          <div className="model-control-page">
            <Button unstyled
              type="button"
              className="model-control-back"
              onClick={() => setPage("summary")}
            >
              <ChevronLeft aria-hidden="true" />
              Effort
            </Button>
            <div className="model-control-options">
              {effort.choices.map((choice) => (
                <Button unstyled
                  type="button"
                  key={choice.value}
                  className="model-control-option"
                  disabled={trigger.disabled}
                  aria-pressed={choice.value === effort.value}
                  onClick={() => {
                    if (trigger.disabled) return;
                    onEffortChange(choice.value);
                    close();
                  }}
                >
                  <span>{choice.label}</span>
                  {choice.value === effort.value ? <Check aria-hidden="true" /> : null}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
    </>
  );
  if (inline) return <div className="model-control-popover model-control-inline" data-semantic-id="model-picker">{pages}</div>;
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setPage("summary");
          setRowsExpanded(false);
        }
      }}
    >
      <PopoverTrigger
        id={trigger.id}
        className={trigger.className}
        data-has-summary-header={summaryHeader ? "true" : undefined}
        disabled={trigger.disabled}
        title={trigger.label}
        aria-label={trigger.label}
      >
        {trigger.content}
      </PopoverTrigger>
      <PopoverContent
        side={placement.side}
        align={placement.align}
        sideOffset={placement.side === "top" ? 8 : 4}
        className="model-control-popover"
      >
        {pages}
      </PopoverContent>
    </Popover>
  );
}

function ModelSelectorFields({
  models,
  modelRef,
  thinkingLevel,
  disabled = false,
  fieldClassName,
  selectClassName,
  onThinkingChange,
  selection,
  onResolvedModelChange,
}: ModelSelectorProps & {
  selection: ResolvedModelSelection;
  onResolvedModelChange(modelRef: string): void;
}) {
  return (
    <>
      <Label className={fieldClassName}>
        <span>Model</span>
        <Select
          value={modelRef}
          disabled={disabled}
          onValueChange={(nextModelRef) => {
            if (nextModelRef) onResolvedModelChange(nextModelRef);
          }}
        >
          <SelectTrigger className={selectClassName} aria-label="Model">
            <SelectValue>
              {selection.selectedModel
                ? `${selection.selectedModel.name} · ${selection.selectedModel.provider}${selection.selectedModel.authenticated ? "" : " · Unavailable"}`
                : modelRef
                  ? `${modelRef} · Unavailable`
                  : "Choose a model"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {!selection.selectedModel && modelRef ? (
              <SelectItem value={modelRef}>{modelRef} · Unavailable</SelectItem>
            ) : null}
            {models.map((model) => (
              <SelectItem
                key={`${model.provider}/${model.id}`}
                value={`${model.provider}/${model.id}`}
                disabled={!model.authenticated}
              >
                {model.name} · {model.provider}{model.authenticated ? "" : " · Unavailable"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Label>

      <Label className={fieldClassName}>
        <span>Thinking</span>
        <Select
          value={thinkingLevel}
          disabled={disabled}
          onValueChange={(level) => {
            if (isThinkingLevel(level)) onThinkingChange(level);
          }}
        >
          <SelectTrigger className={selectClassName} aria-label="Thinking level">
            <SelectValue>
              {thinkingLevelLabel(thinkingLevel)}
              {selection.thinkingLevelSupported ? "" : " · Unsupported"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {selection.displayedThinkingLevels.map((level) => {
              const supported = !selection.selectedModel ||
                selection.supportedThinkingLevels.includes(level);
              return (
                <SelectItem key={level} value={level} disabled={!supported}>
                  {thinkingLevelLabel(level)}{supported ? "" : " · Unsupported"}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </Label>
    </>
  );
}

export function resolveModelSelection(
  models: readonly ModelOption[],
  modelRef: string | undefined,
  thinkingLevel: ThinkingLevel,
): ResolvedModelSelection {
  const selectedModel = models.find(
    (model) => `${model.provider}/${model.id}` === modelRef,
  );
  const supportedThinkingLevels = selectedModel?.supportedThinkingLevels ?? [];
  const thinkingLevelSupported =
    !selectedModel || supportedThinkingLevels.includes(thinkingLevel);
  const selectedThinkingLevel = selectedModel
    ? supportedThinkingLevels.find((level) => level === thinkingLevel) ??
      supportedThinkingLevels[0] ??
      "off"
    : "off";
  const displayedThinkingLevels = !selectedModel
    ? [thinkingLevel]
    : thinkingLevelSupported
      ? supportedThinkingLevels
      : [thinkingLevel, ...supportedThinkingLevels];
  return {
    selectedModel,
    supportedThinkingLevels,
    displayedThinkingLevels,
    selectedThinkingLevel,
    thinkingLevelSupported,
  };
}

export function supportsReasoning(levels: readonly ThinkingLevel[]): boolean {
  return levels.some((level) => level !== "off");
}

export function thinkingLevelLabel(level: ThinkingLevel): string {
  switch (level) {
    case "off": return "Off";
    case "minimal": return "Minimal";
    case "low": return "Low";
    case "medium": return "Medium";
    case "high": return "High";
    case "xhigh": return "Extra high";
    case "max": return "Maximum";
  }
}

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function isThinkingLevel(value: string | null): value is ThinkingLevel {
  return value !== null && THINKING_LEVELS.some((level) => level === value);
}
