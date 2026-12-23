import { updateConfig } from "@promi/client";
import type { CoreStateEnvelope, ModelSelectorPair, ModelSelectorSettingsUpdate } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState, type PointerEvent } from "react";

import { invalidateCoreState, modelStateOptions, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { enabledModelOptions, type ModelOption } from "../model-options.js";
import { moveRankedPair, rankAfterDrop, rankedDropSlot, rankedPairStatus, sameModelPair } from "../ranked-model-options.js";
import { Button } from "./ui/button.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { isThinkingLevel, ModelEffortPopover, thinkingLevelLabel } from "./ui/model-selector.js";
import { Switch } from "./ui/switch.js";
import { SettingsIconButton, SettingsRow } from "./SettingsSection.js";

const selectSelector = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) => ({ selector: envelope.state.config.value.modelSelector, revision: envelope.state.config.revisions["core.model_selector"] ?? 0 });
type RankDrag = { pointer: number; rank: number; revision: number; startY: number };

const selectModels = (envelope: Extract<CoreStateEnvelope, { section: "models" }>) => enabledModelOptions(envelope.state.modelProviders);

export function RankedModelSettings() {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const { data: state } = useQuery({ ...settingsStateOptions(connection), select: selectSelector });
  const { data: models = [] } = useQuery({ ...modelStateOptions(connection), select: selectModels });
  const [adding, setAdding] = useState(false);
  const dragRef = useRef<RankDrag | undefined>(undefined);
  const [dragRank, setDragRank] = useState<number>();
  const [dropSlot, setDropSlot] = useState<number>();
  const [announcement, setAnnouncement] = useState("");
  const save = useMutation({
    mutationFn: (update: ModelSelectorSettingsUpdate) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { modelSelector: { ...update, expectedRevision: state?.revision } });
    },
    onError: () => {
      if (connection) void invalidateCoreState(queryClient, connection, "settings");
    },
    onSuccess: async () => {
      if (connection) await invalidateCoreState(queryClient, connection, "settings");
    },
  });
  if (!state) return null;
  const { selector, revision } = state;
  const disabled = !connection || save.isPending;
  const controlsDisabled = disabled || dragRank !== undefined;
  const move = (from: number, to: number) => {
    if (disabled || from === to) return;
    save.mutate({ pairs: moveRankedPair(selector.pairs, from, to) }, {
      onSuccess: () => setAnnouncement(`Moved rank ${from + 1} to rank ${to + 1}`),
    });
  };
  const clearDrag = (pointer: number) => {
    if (dragRef.current?.pointer !== pointer) return;
    dragRef.current = undefined;
    setDragRank(undefined);
    setDropSlot(undefined);
  };
  const slotAt = (event: PointerEvent<HTMLOListElement>, drag: RankDrag) => {
    const list = event.currentTarget;
    const { clientX, clientY } = event;
    if (drag.revision !== revision || Math.abs(clientY - drag.startY) < 4 ||
        !list.contains(list.ownerDocument.elementFromPoint(clientX, clientY))) return undefined;
    const slot = rankedDropSlot(Array.from(list.children, row => {
      const bounds = row.getBoundingClientRect();
      return bounds.top + bounds.height / 2;
    }), clientY);
    return rankAfterDrop(drag.rank, slot) === drag.rank ? undefined : slot;
  };
  return (
    <section className="settings-group ranked-model-settings" data-semantic-id="model-selector-settings" aria-busy={save.isPending}>
      <SettingsRow title="Show in chat" description="Order your models from strongest to weakest. Drag or use the arrows to reorder."
        info="The quick switcher in chat uses this order. You can rank the same model at different effort levels."
        control={<>
          <SettingsIconButton label="Add model and effort" icon={Plus} disabled={controlsDisabled || adding || selector.pairs.length >= 50} onClick={() => setAdding(true)} />
          <Switch checked={selector.enabled} disabled={controlsDisabled} aria-label="Show quick switcher in chat" onCheckedChange={(enabled) => save.mutate({ enabled })} />
        </>} />
      {selector.pairs.length === 0 ? <p className="settings-card-empty">Use + to add a model and effort level.</p> : (
        <ol className="ranked-model-list" onPointerMove={(event) => {
          const drag = dragRef.current;
          if (drag?.pointer === event.pointerId) setDropSlot(slotAt(event, drag));
        }} onPointerUp={(event) => {
          const drag = dragRef.current;
          if (drag?.pointer !== event.pointerId) return;
          const slot = slotAt(event, drag);
          clearDrag(event.pointerId);
          if (drag.revision !== revision) setAnnouncement("The list changed during this drag. Review it and drag again.");
          else if (slot !== undefined) move(drag.rank, rankAfterDrop(drag.rank, slot));
        }} onPointerCancel={(event) => clearDrag(event.pointerId)} onLostPointerCapture={(event) => clearDrag(event.pointerId)}>
          {selector.pairs.map((pair, rank) => (
            <li key={JSON.stringify(pair)} data-semantic-id="ranked-model-pair" data-drag-source={dragRank === rank || undefined}
              data-drop={dropSlot === rank ? "before" : dropSlot === selector.pairs.length && rank === selector.pairs.length - 1 ? "after" : undefined}>
              <span className="ranked-model-drag" aria-hidden="true" title="Drag to reorder; use arrow buttons to move by keyboard" onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0 || disabled || selector.pairs.length < 2 || dragRef.current) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                dragRef.current = { pointer: event.pointerId, rank, revision, startY: event.clientY };
                setDragRank(rank);
                setAnnouncement("");
              }}><GripVertical /></span>
              <RankedPairRow key={revision} pair={pair} models={models} disabled={controlsDisabled} pairs={selector.pairs} onSave={(replacement) => save.mutateAsync({ pairs: selector.pairs.map((value, index) => index === rank ? replacement : value) }).then(() => undefined)} />
              <div className="ranked-model-actions">
                <Button type="button" variant="ghost" size="icon-sm" disabled={controlsDisabled || rank === 0} aria-label={`Move rank ${rank + 1} up`} onClick={() => move(rank, rank - 1)}><ArrowUp /></Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={controlsDisabled || rank === selector.pairs.length - 1} aria-label={`Move rank ${rank + 1} down`} onClick={() => move(rank, rank + 1)}><ArrowDown /></Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={controlsDisabled} aria-label={`Remove rank ${rank + 1}`} onClick={() => save.mutate({ pairs: selector.pairs.filter((_, index) => index !== rank) })}><Trash2 /></Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {adding ? <PairEditor key={revision} models={models} pairs={selector.pairs} disabled={controlsDisabled} onCancel={() => setAdding(false)} onSave={async (pair) => {
        await save.mutateAsync({ pairs: [...selector.pairs, pair] });
        setAdding(false);
      }} /> : null}
      <span className="sr-only" role="status">{announcement}</span>
      {save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null}
    </section>
  );
}

function RankedPairRow({ pair, models, disabled, pairs, onSave }: {
  pair: ModelSelectorPair;
  models: readonly ModelOption[];
  disabled: boolean;
  pairs: readonly ModelSelectorPair[];
  onSave(pair: ModelSelectorPair): Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const { model, issue } = rankedPairStatus(pair, models);
  if (editing) return <PairEditor initial={pair} models={models} pairs={pairs} disabled={disabled} onCancel={() => setEditing(false)} onSave={async (next) => { await onSave(next); setEditing(false); }} />;
  return <div className="ranked-model-pair-content">
    <div className="ranked-model-pair-label"><strong>{model?.name ?? pair.model}</strong><span>{pair.thinking === "off" && model?.supportedThinkingLevels.length === 1 ? "No effort" : thinkingLevelLabel(pair.thinking)}</span>{issue ? <small className="ranked-model-issue">{issue}</small> : null}</div>
    <Button type="button" variant="ghost" size="icon-sm" disabled={disabled} aria-label={`Edit ${model?.name ?? pair.model}, ${thinkingLevelLabel(pair.thinking)}`} onClick={() => setEditing(true)}><Pencil /></Button>
  </div>;
}

/** An unsaved pair is a local draft; nothing is auto-added or recommended. */
function PairEditor({ initial, models, pairs, disabled, onSave, onCancel }: {
  initial?: ModelSelectorPair;
  models: readonly ModelOption[];
  pairs: readonly ModelSelectorPair[];
  disabled: boolean;
  onSave(pair: ModelSelectorPair): Promise<void>;
  onCancel(): void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<ModelSelectorPair>(initial ?? { model: "", thinking: "off" });
  useSettingsDraft(initial ? !sameModelPair(initial, draft) : draft.model !== "");
  const { model, issue } = rankedPairStatus(draft, models);
  const duplicate = pairs.some((pair) => (!initial || !sameModelPair(pair, initial)) && sameModelPair(pair, draft));
  return <div className="ranked-pair-editor" data-semantic-id="ranked-pair-editor">
    <ModelEffortPopover models={models} model={{ value: draft.model, label: model?.name ?? (draft.model || "Choose a model") }} effort={model && model.supportedThinkingLevels.some((level) => level !== "off") ? {
      value: draft.thinking,
      choices: model.supportedThinkingLevels.map((value) => ({ value, label: thinkingLevelLabel(value) })),
    } : undefined} trigger={{ id, className: "model-field-trigger", label: "Choose model and effort for pair", disabled, content: <><span className="model-field-name">{model?.name ?? (draft.model || "Choose a model")}</span>{draft.model ? <span className="model-field-effort">{model?.supportedThinkingLevels.length === 1 && draft.thinking === "off" ? "No effort" : thinkingLevelLabel(draft.thinking)}</span> : null}</> }} placement={{ side: "bottom", align: "start" }} onModelChange={(ref) => {
      const next = models.find((option) => `${option.provider}/${option.id}` === ref);
      if (next) setDraft({ model: ref, thinking: next.supportedThinkingLevels.includes(draft.thinking) ? draft.thinking : next.supportedThinkingLevels[0] ?? "off" });
    }} onEffortChange={(thinking) => { if (isThinkingLevel(thinking)) setDraft({ ...draft, thinking }); }} />
    <div className="ranked-pair-editor-actions"><Button type="button" size="sm" disabled={disabled || !!issue || duplicate} onClick={() => void onSave(draft).catch(() => { /* parent owns the save error */ })}>{initial ? "Save" : "Add"}</Button><Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onCancel}>Cancel</Button></div>
    {duplicate || (draft.model && issue) ? <small role="status" className="ranked-model-issue">{duplicate ? "This model and effort pair is already in the list." : issue}</small> : null}
  </div>;
}
