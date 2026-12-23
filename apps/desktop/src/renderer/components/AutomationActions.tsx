import { deleteAutomation, runAutomation, updateAutomation } from "@promi/client";
import type { Automation } from "@promi/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

import { errorMessage } from "../api.js";
import { invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog.js";
import { Label } from "./ui/label.js";
import { Textarea } from "./ui/textarea.js";

interface AutomationActionsProps {
  automation: Automation;
  variant: "row" | "header";
  onEdit: () => void;
  onDeleted?: () => void;
}

/** Mutations stay with the controls, and always target the displayed revision. */
export function AutomationActions({ automation, variant, onEdit, onDeleted }: AutomationActionsProps) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [runInputOpen, setRunInputOpen] = useState(false);
  const [runInputText, setRunInputText] = useState("{}");
  const [runInputError, setRunInputError] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const refresh = async (): Promise<void> => {
    if (connection) await invalidateCoreState(queryClient, connection, "automations");
  };
  const onError = (error: unknown): void => setNotice({ text: errorMessage(error), error: true });
  const run = useMutation({
    mutationFn: async (inputArguments: Record<string, unknown> | undefined) => {
      if (!connection) throw new Error("Promi is still connecting");
      return runAutomation(connection, automation.id, automation.revision, inputArguments);
    },
    onSuccess: async () => {
      setRunInputOpen(false);
      setRunInputError(undefined);
      setNotice({ text: "Run started in a new chat", error: false });
      await refresh();
    },
    onError: (error) => {
      if (automation.inputSchema) setRunInputError(errorMessage(error));
      else onError(error);
    },
  });
  const toggle = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateAutomation(connection, automation.id, { enabled: !automation.enabled }, automation.revision);
    },
    onSuccess: async () => {
      setNotice(undefined);
      setOpen(false);
      await refresh();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is still connecting");
      await deleteAutomation(connection, automation.id, automation.revision);
    },
    onSuccess: async () => {
      await refresh();
      onDeleted?.();
    },
    onError,
  });
  const pending = run.isPending || toggle.isPending || remove.isPending;
  const disabled = !connection || pending;
  const pauseLabel = toggle.isPending ? "Updating…" : automation.enabled ? "Pause" : "Enable";
  const submitRun = (event: FormEvent): void => {
    event.preventDefault();
    let value: unknown;
    try { value = JSON.parse(runInputText); }
    catch { setRunInputError("Input arguments must be valid JSON."); return; }
    if (!value || Array.isArray(value) || typeof value !== "object") {
      setRunInputError("Input arguments must be a JSON object.");
      return;
    }
    setRunInputError(undefined);
    run.mutate(value as Record<string, unknown>);
  };

  return (
    <div className={`automation-actions automation-actions-${variant}`} aria-busy={pending}>
      <div className="automation-action-buttons">
        {variant === "header" && <>
          <Button variant="outline" disabled={disabled} onClick={() => toggle.mutate()}>{pauseLabel}</Button>
          <Button variant="outline" disabled={pending} onClick={onEdit}>Edit</Button>
        </>}
        <Button
          variant={variant === "header" ? "default" : "outline"}
          disabled={disabled}
          aria-label={`Run ${automation.name} now`}
          onClick={() => {
            setNotice(undefined);
            if (automation.inputSchema) { setRunInputError(undefined); setRunInputOpen(true); }
            else run.mutate(undefined);
          }}
        >{run.isPending ? "Starting…" : "Run now"}</Button>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button variant="ghost" size="icon" aria-label={`More actions for ${automation.name}`} />}>
            <Ellipsis aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent align="end" className="automation-actions-popover">
            <PopoverTitle className="sr-only">Actions for {automation.name}</PopoverTitle>
            {variant === "row" && <>
              <Button variant="ghost" disabled={pending} onClick={() => { setOpen(false); onEdit(); }}><Pencil aria-hidden="true" /> Edit</Button>
              <Button variant="ghost" disabled={disabled} onClick={() => toggle.mutate()}>
                {automation.enabled ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{pauseLabel}
              </Button>
            </>}
            <Button variant="destructive" disabled={disabled} onClick={() => {
              if (window.confirm(`Delete “${automation.name}”? Existing run chats will be kept.`)) {
                setOpen(false);
                setNotice(undefined);
                remove.mutate();
              }
            }}><Trash2 aria-hidden="true" />{remove.isPending ? "Deleting…" : "Delete automation"}</Button>
          </PopoverContent>
        </Popover>
      </div>
      {notice && <p className={`automation-notice${notice.error ? " error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {automation.inputSchema && <Dialog open={runInputOpen} onOpenChange={setRunInputOpen}>
        <DialogContent className="automation-run-dialog" data-semantic-id="automation-run-input-dialog">
          <DialogHeader>
            <DialogTitle>Run “{automation.name}”</DialogTitle>
            <DialogDescription>Enter JSON arguments matching this automation’s schema. Each run starts a new chat.</DialogDescription>
          </DialogHeader>
          <details className="automation-detail-input"><summary>View input schema</summary><pre>{JSON.stringify(automation.inputSchema, null, 2)}</pre></details>
          <form onSubmit={submitRun} className="automation-field">
            <Label htmlFor={`automation-run-arguments-${automation.id}`}>Input arguments (JSON)</Label>
            <Textarea id={`automation-run-arguments-${automation.id}`} value={runInputText} disabled={run.isPending}
              onChange={(event) => setRunInputText(event.target.value)} spellCheck={false} />
            {runInputError && <p className="automation-notice error" role="alert">{runInputError}</p>}
            <div className="automation-run-dialog-actions">
              <Button type="button" variant="outline" disabled={run.isPending} onClick={() => setRunInputOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={!connection || run.isPending}>{run.isPending ? "Starting…" : "Run automation"}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>}
    </div>
  );
}
