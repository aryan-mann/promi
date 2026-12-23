import { Slider } from "@base-ui/react/slider";
import type { CoreStateEnvelope, ModelSelectorPair, ThinkingLevel } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type CSSProperties, useRef, useState } from "react";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import type { ModelOption } from "../model-options.js";
import { pairAtSliderStop, rankedPairStatus, sliderStopForPair } from "../ranked-model-options.js";
import { Button } from "./ui/button.js";
import { ModelSelector, type SummaryRowsToggle, thinkingLevelLabel } from "./ui/model-selector.js";

const selectSelector = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) => envelope.state.config.value.modelSelector;
interface ComposerModelSelectorProps {
  models: readonly ModelOption[];
  modelRef: string | undefined;
  thinkingLevel: ThinkingLevel;
  disabled: boolean;
  onModelChange(model: string, thinking: ThinkingLevel): void;
  onThinkingChange(thinking: ThinkingLevel): void;
  onPairChange(pair: ModelSelectorPair): Promise<void>;
  /** Show the picker itself, inside another surface, instead of the composer's chip. */
  inline?: boolean;
}

/** True when the chat's pair is an available slider stop, so the popup can show only the slider. */
function showsRankedSlider(pairs: readonly ModelSelectorPair[], models: readonly ModelOption[], modelRef: string | undefined, thinking: ThinkingLevel): boolean {
  const stop = sliderStopForPair(pairs, modelRef, thinking);
  const pair = stop === undefined ? undefined : pairAtSliderStop(pairs, stop);
  return !!pair && !rankedPairStatus(pair, models).issue;
}

/** The compact trigger is unchanged. Only its click-open summary opts into ranked presets. */
export function ComposerModelSelector(props: ComposerModelSelectorProps) {
  const connection = useCoreConnection();
  const { data: selector } = useQuery({ ...settingsStateOptions(connection), select: selectSelector });
  const enabled = selector?.enabled === true;
  return <ModelSelector {...props}
    collapseSummaryRows={enabled && showsRankedSlider(selector.pairs, props.models, props.modelRef, props.thinkingLevel)}
    summaryHeader={enabled ? (rows: SummaryRowsToggle) => (
      <RankedModelPopup key={JSON.stringify([selector.pairs, props.models])} {...props} pairs={selector.pairs} rows={rows} />
    ) : undefined} />;
}

function RankedModelPopup({ pairs, rows, ...props }: ComposerModelSelectorProps & { pairs: readonly ModelSelectorPair[]; rows: SummaryRowsToggle }) {
  const [preview, setPreview] = useState<{ value: number; selection: string }>();
  const [pending, setPending] = useState(false);
  const applying = useRef(false);
  const gestureSelection = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const selection = JSON.stringify([props.modelRef, props.thinkingLevel]);
  const currentStop = sliderStopForPair(pairs, props.modelRef, props.thinkingLevel);
  const currentPair = currentStop === undefined ? undefined : pairAtSliderStop(pairs, currentStop);
  const representable = currentPair && !rankedPairStatus(currentPair, props.models).issue;
  const hasAvailable = pairs.some((pair) => !rankedPairStatus(pair, props.models).issue);
  const disabled = props.disabled || pending;
  const apply = async (pair: ModelSelectorPair) => {
    if (disabled || applying.current) return;
    const issue = rankedPairStatus(pair, props.models).issue;
    if (issue) { setNotice(issue); return; }
    if (pair.model === props.modelRef && pair.thinking === props.thinkingLevel) return;
    applying.current = true;
    setPending(true);
    setNotice("");
    try { await props.onPairChange(pair); }
    catch (error) { setNotice(error instanceof Error ? error.message : "Could not change model and effort"); }
    finally { applying.current = false; setPending(false); }
  };
  const value = preview?.selection === selection ? preview.value : currentStop ?? 0;
  const displayed = representable ? pairAtSliderStop(pairs, value) : undefined;
  // A decorative cue for the user's ordering, never an inferred model-quality score.
  const energyStyle: CSSProperties & { "--ranked-energy": number } = {
    "--ranked-energy": pairs.length === 1 ? 1 : value / Math.max(1, pairs.length - 1),
  };
  const model = props.models.find((option) => `${option.provider}/${option.id}` === props.modelRef);
  const label = (pair: ModelSelectorPair) => {
    const { model, issue } = rankedPairStatus(pair, props.models);
    const effort = pair.thinking === "off" && model?.supportedThinkingLevels.length === 1 ? "No effort" : thinkingLevelLabel(pair.thinking);
    return `${model?.name ?? pair.model}, ${effort}${issue ? `, unavailable: ${issue}` : ""}`;
  };
  const displayedModel = displayed ? rankedPairStatus(displayed, props.models).model : model;
  const displayedEffort = displayed?.thinking ?? props.thinkingLevel;
  return <div className="ranked-model-popup" data-semantic-id="ranked-composer-model-selector" aria-busy={pending}>
    <div className="ranked-popup-label"><strong>{displayedModel?.name ?? props.modelRef ?? "Model"}</strong><span>{displayedEffort === "off" && displayedModel?.supportedThinkingLevels.length === 1 ? "No effort" : thinkingLevelLabel(displayedEffort)}</span>
      {representable ? <Button unstyled type="button" className="ranked-popup-toggle" aria-expanded={rows.expanded} aria-label={rows.expanded ? "Hide model and effort" : "Show model and effort"} title={rows.expanded ? "Hide model and effort" : "Show model and effort"} onClick={() => rows.setExpanded(!rows.expanded)}><ChevronDown aria-hidden="true" /></Button> : null}
    </div>
    {representable && displayed ? <Slider.Root className="ranked-model-slider" style={energyStyle} value={pairs.length === 1 ? 1 : value} min={0} max={Math.max(1, pairs.length - 1)} step={1} largeStep={1}
      // Keep keyboard focus during this popup's own request; cancel input until it settles.
      disabled={(props.disabled && !pending) || pairs.length === 1} onValueChange={(value, details) => {
        if (disabled) { details.cancel(); return; }
        gestureSelection.current ??= selection;
        if (gestureSelection.current !== selection) { details.cancel(); return; }
        const pair = pairAtSliderStop(pairs, value);
        if (pair && details.reason === "keyboard" && rankedPairStatus(pair, props.models).issue) {
          details.cancel();
          gestureSelection.current = undefined;
          const direction = value > (currentStop ?? value) ? 1 : -1;
          for (let stop = value + direction; stop >= 0 && stop < pairs.length; stop += direction) {
            const next = pairAtSliderStop(pairs, stop);
            if (next && !rankedPairStatus(next, props.models).issue) { void apply(next); return; }
          }
          setNotice(rankedPairStatus(pair, props.models).issue ?? "Preset unavailable");
          return;
        }
        setPreview({ value, selection });
      }} onValueCommitted={(value) => {
        const accepted = gestureSelection.current === selection;
        gestureSelection.current = undefined;
        setPreview(undefined);
        const pair = pairAtSliderStop(pairs, value);
        if (accepted && pair) void apply(pair);
      }}>
      <Slider.Control className="ranked-model-slider-control">
        <Slider.Track className="ranked-model-slider-track">
          <Slider.Indicator className="ranked-model-slider-fill" />
          <div className="ranked-model-slider-stops" aria-hidden="true">{[...pairs].reverse().map((pair, stop) => <span key={JSON.stringify(pair)} className={rankedPairStatus(pair, props.models).issue ? "unavailable" : ""} style={{ left: `${pairs.length === 1 ? 100 : stop * 100 / (pairs.length - 1)}%` }} />)}</div>
          <Slider.Thumb className="ranked-model-slider-thumb" aria-label="Ranked model and effort" getAriaValueText={(_formatted, value) => {
            const pair = pairs.length === 1 ? pairs[0] : pairAtSliderStop(pairs, value);
            return pair ? `${label(pair)}, rank ${pairs.length === 1 ? 1 : pairs.length - value} of ${pairs.length}` : "Unavailable pair";
          }} />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root> : <>
      <p className="ranked-popup-status">{pairs.length ? (hasAvailable ? "Not in your list" : "Presets unavailable") : "No presets"}</p>
      {hasAvailable ? <div className="model-control-options" aria-label="Ranked model presets">{pairs.map((pair) => <Button unstyled type="button" className="model-control-option" key={JSON.stringify(pair)} disabled={disabled || !!rankedPairStatus(pair, props.models).issue} onClick={() => void apply(pair)}><span>{label(pair)}</span></Button>)}</div> : null}
    </>}
    {preview?.selection === selection && displayed ? <span className="sr-only" role="status">{label(displayed)}</span> : null}
    {notice ? <span className="ranked-slider-notice" role="alert">{notice}</span> : null}
  </div>;
}
