import { setProjectSnoozedTill, updateChat } from "@promi/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Clock3 } from "lucide-react";
import { createContext, use, useId, useState, type FormEvent, type ReactNode } from "react";
import { invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import {
  CHAT_SNOOZE_PRESETS, WEEKDAY_SNOOZE_PRESETS, customSnoozedTill, isChatSnoozed,
  localSnoozeFields, nextWeekdaySnooze, snoozedTillFromNow,
} from "../chat-snooze.js";
import { Button } from "./ui/button.js";
import {
  ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger,
} from "./ui/context-menu.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { Input } from "./ui/input.js";

export interface SnoozeTarget {
  kind: "chat" | "project";
  id: string;
  snoozedTill?: number;
}

function useSnoozeActions(onComplete: () => void) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [customTarget, setCustomTarget] = useState<SnoozeTarget>();
  const mutation = useMutation({
    mutationFn: async ({ target, snoozedTill }: { target: SnoozeTarget; snoozedTill: number | null }) => {
      if (!connection) throw new Error("Promi is not connected");
      if (target.kind === "project") await setProjectSnoozedTill(connection, target.id, snoozedTill);
      else await updateChat(connection, target.id, { snoozedTill });
    },
    onSuccess: (_result, { target }) => {
      if (connection) void invalidateCoreState(queryClient, connection, target.kind === "project" ? "bootstrap" : "chats");
      setCustomTarget(undefined);
      onComplete();
    },
  });
  const openCustom = (target: SnoozeTarget) => {
    mutation.reset();
    // Dismiss mobile action dialogs before opening the independent custom modal.
    onComplete();
    setCustomTarget(target);
  };
  return { mutation, customTarget, setCustomTarget, openCustom, disconnected: !connection };
}

type SnoozeActions = ReturnType<typeof useSnoozeActions>;
const SnoozeContext = createContext<SnoozeActions | undefined>(undefined);
function useActions() {
  const actions = use(SnoozeContext);
  if (!actions) throw new Error("Snooze controls require SnoozeActionsProvider");
  return actions;
}

/** Keep modal/mutation state outside menu portals, which unmount after selection. */
export function SnoozeActionsProvider({ children, onComplete }: { children: ReactNode; onComplete: () => void }) {
  const actions = useSnoozeActions(onComplete);
  return <SnoozeContext value={actions}>
    {children}
    <Dialog open={Boolean(actions.customTarget)} onOpenChange={(open) => {
      if (!open && !actions.mutation.isPending) actions.setCustomTarget(undefined);
    }}>
      <DialogContent className="edit-chat-dialog" data-semantic-id="custom-snooze-dialog">
        {actions.customTarget ? <CustomSnoozeForm key={`${actions.customTarget.kind}:${actions.customTarget.id}`} target={actions.customTarget} /> : null}
      </DialogContent>
    </Dialog>
  </SnoozeContext>;
}

export function CustomSnoozeForm({ target }: { target: SnoozeTarget }) {
  const actions = useActions();
  const id = useId();
  const [fields, setFields] = useState(() => localSnoozeFields(Date.now() + 60 * 60 * 1_000));
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      const snoozedTill = customSnoozedTill(fields.date, fields.time);
      setError(undefined);
      actions.mutation.mutate({ target, snoozedTill });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const message = error ?? actions.mutation.error?.message;
  return <form className="snooze-custom-form" onSubmit={submit}>
    <DialogTitle>Snooze until</DialogTitle>
    <DialogDescription>Choose a future date and time in your local timezone.</DialogDescription>
    <div className="snooze-custom-field"><label htmlFor={`${id}-date`}>Date</label>
      <Input id={`${id}-date`} type="date" required autoFocus value={fields.date}
        onChange={(event) => setFields({ ...fields, date: event.target.value })} /></div>
    <div className="snooze-custom-field"><label htmlFor={`${id}-time`}>Time</label>
      <Input id={`${id}-time`} type="time" required value={fields.time}
        onChange={(event) => setFields({ ...fields, time: event.target.value })} /></div>
    {message ? <p role="alert">{message}</p> : null}
    <div className="dialog-actions">
      <Button type="button" variant="outline" disabled={actions.mutation.isPending} onClick={() => actions.setCustomTarget(undefined)}>Cancel</Button>
      <Button type="submit" disabled={actions.disconnected || actions.mutation.isPending}>{actions.mutation.isPending ? "Snoozing…" : "Snooze"}</Button>
    </div>
  </form>;
}

export function SnoozeError() {
  const actions = useActions();
  return actions.mutation.error && !actions.customTarget
    ? <p className="sidebar-empty" role="alert">{actions.mutation.error.message}</p> : null;
}

export function SnoozeMenu({ target }: { target: SnoozeTarget }) {
  const actions = useActions();
  const disabled = actions.disconnected || actions.mutation.isPending;
  return <ContextMenuSub>
    <ContextMenuSubTrigger><Clock3 />{isChatSnoozed(target) ? "Snoozed" : "Snooze"}</ContextMenuSubTrigger>
    <ContextMenuSubContent>
      {isChatSnoozed(target) ? <>
        <ContextMenuItem disabled={disabled} onClick={() => actions.mutation.mutate({ target, snoozedTill: null })}>Unsnooze</ContextMenuItem>
        <ContextMenuSeparator />
      </> : null}
      {CHAT_SNOOZE_PRESETS.map((preset) => <ContextMenuItem key={preset.label} disabled={disabled}
        onClick={() => actions.mutation.mutate({ target, snoozedTill: snoozedTillFromNow(preset.durationMs) })}>{preset.label}</ContextMenuItem>)}
      {WEEKDAY_SNOOZE_PRESETS.map((preset) => <ContextMenuItem key={preset.label} disabled={disabled}
        onClick={() => actions.mutation.mutate({ target, snoozedTill: nextWeekdaySnooze(preset.weekday) })}>{preset.label}</ContextMenuItem>)}
      <ContextMenuItem disabled={disabled} onClick={() => actions.openCustom(target)}>Custom…</ContextMenuItem>
    </ContextMenuSubContent>
  </ContextMenuSub>;
}

/** When a snooze would end, shortly: "Today 4:30 PM", "Fri 9:00 AM", "Dec 2". */
function untilLabel(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days < 7) return `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The snooze choices as a list, each showing when it would end. */
export function SnoozeButtons({ target }: { target: SnoozeTarget }) {
  const actions = useActions();
  const disabled = actions.disconnected || actions.mutation.isPending;
  const choices = [
    ...CHAT_SNOOZE_PRESETS.map((preset) => ({ label: preset.label, until: snoozedTillFromNow(preset.durationMs) })),
    ...WEEKDAY_SNOOZE_PRESETS.map((preset) => ({ label: preset.label, until: nextWeekdaySnooze(preset.weekday) })),
  ];
  return <div className="snooze-options" role="group" aria-label="Snooze">
    {isChatSnoozed(target) ? <button type="button" className="chat-action-row" data-accent disabled={disabled}
      onClick={() => actions.mutation.mutate({ target, snoozedTill: null })}>
      <Clock3 aria-hidden="true" /><span className="chat-action-row-label">Unsnooze</span>
    </button> : null}
    {choices.map((choice) => <button type="button" className="chat-action-row" key={choice.label} disabled={disabled}
      onClick={() => actions.mutation.mutate({ target, snoozedTill: choice.until })}>
      <span className="chat-action-row-label">{choice.label}</span>
      <span className="chat-action-row-meta">{untilLabel(choice.until)}</span>
    </button>)}
    <button type="button" className="chat-action-row" disabled={disabled} onClick={() => actions.openCustom(target)}>
      <span className="chat-action-row-label">Custom…</span>
      <span className="chat-action-row-meta">Pick a date and time</span>
    </button>
  </div>;
}
