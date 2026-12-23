import { cancelLifecycle, confirmLifecycle, fetchLifecycleStatus, interruptLifecycle, prepareLifecycle } from "@promi/client";
import type { LifecycleAction, LifecyclePhase, LifecyclePrepareResult, SupervisorStatus } from "@promi/protocol";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Hammer, LoaderCircle, type LucideIcon, Power, Square, Undo2, X } from "lucide-react";
import { SettingsIconButton, SettingsInfo, SettingsRow } from "./SettingsSection.js";
import { SettingsReloadButton } from "./SettingsReloadButton.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

const ACTION_COPY: Record<LifecycleAction, { description: string; icon: LucideIcon }> = {
  restart: { description: "Restart with the current build.", icon: Power },
  rebuild: { description: "Build and start from local source.", icon: Hammer },
  rollback: { description: "Go back to the previous build.", icon: Undo2 },
};

const actions: Record<LifecycleAction, { title: string; label: string; confirmation: string }> = {
  restart: {
    title: "Restart Promi", label: "Restart",
    confirmation: "Restart the app without applying local changes.",
  },
  rebuild: {
    title: "Apply local changes", label: "Apply",
    confirmation: "Install the dependencies required by your local changes, build them, and restart. Required packages may be downloaded. This replaces the saved previous version, even if the update fails.",
  },
  rollback: {
    title: "Previous version", label: "Restore",
    confirmation: "Restore the previous app version. Chats and settings stay unchanged.",
  },
};
const phases: Record<LifecyclePhase, string> = {
  installing: "Installing dependencies", building: "Building update", draining: "Waiting for active work", cancelling: "Cancelling…",
  stopping: "Stopping", starting: "Starting", publishing: "Finishing update", succeeded: "Complete", failed: "Failed", cancelled: "Cancelled",
};
const electronStatus: SupervisorStatus = {
  supported: false, reason: "Use the launcher to restart this app.",
  generation: null, rollbackAvailable: false, job: null,
  applicationState: "stopped", availableActions: [], recoveryRequired: false,
};

function lifecycleStatusOptions() {
  return queryOptions({
    queryKey: ["host", "lifecycle"],
    queryFn: ({ signal }) => window.promi ? Promise.resolve(electronStatus) : fetchLifecycleStatus(signal),
    // Host status stays available while the application is restarting.
    refetchInterval: 2_000,
    refetchOnMount: "always",
    retry: false,
  });
}

/** Read host availability at the failure UI without depending on core state. */
export function SupervisorRecoveryLink() {
  const { data } = useQuery(lifecycleStatusOptions());
  return data?.supported ? <a href="/__supervisor" target="_blank" rel="noopener noreferrer">Open recovery</a> : null;
}

/** Skips the rest of the wait; replacement then stops whatever is still running. */
function StopActiveWork({ jobId, disabled }: { jobId: string; disabled: boolean }) {
  const queryClient = useQueryClient();
  const { queryKey } = lifecycleStatusOptions();
  const [confirming, setConfirming] = useState(false);
  const interrupt = useMutation({
    mutationFn: interruptLifecycle,
    retry: false,
    onSuccess: (value) => queryClient.setQueryData(queryKey, value),
    onSettled: () => { setConfirming(false); void queryClient.invalidateQueries({ queryKey }); },
  });
  return (
    <>
      <Button type="button" variant="destructive" size="icon-sm" disabled={disabled || interrupt.isPending}
        aria-label="Stop work now" title="Stop work now" data-semantic-id="lifecycle-stop-work" onClick={() => { interrupt.reset(); setConfirming(true); }}>
        {interrupt.isPending ? <LoaderCircle className="spin" aria-hidden="true" /> : <Square fill="currentColor" aria-hidden="true" />}
      </Button>
      {interrupt.error ? <p className="maintenance-error" role="alert">{interrupt.error.message}</p> : null}
      {confirming ? (
        <Dialog open onOpenChange={(open) => { if (!open && !interrupt.isPending) setConfirming(false); }}>
          <DialogContent showCloseButton={false} data-semantic-id="lifecycle-stop-work-confirmation">
            <DialogTitle>Stop all active work?</DialogTitle>
            <DialogDescription>
              Replies being written, running commands and background tasks stop now, in every chat. Everything
              said so far is kept, and interrupted steps are marked so you can run them again.
            </DialogDescription>
            <div className="dialog-actions">
              <Button type="button" variant="outline" disabled={interrupt.isPending} onClick={() => setConfirming(false)}>Keep waiting</Button>
              <Button type="button" variant="destructive" disabled={disabled || interrupt.isPending} onClick={() => interrupt.mutate({ jobId })}>
                {interrupt.isPending ? "Stopping…" : "Stop work"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

/** The supervisor supplies plain progress messages, without per-line outcomes or timestamps. */
function OperationLog({ logs }: { logs: readonly string[] }) {
  if (!logs.length) return null;
  return (
    <pre className="maintenance-logs" data-semantic-id="lifecycle-logs">
      {logs.map((line, index) => {
        const verb = /^(Building|Installing|Compiling|Checking|Waiting|Stopping)\b/.exec(line)?.[0];
        return (
          <span key={index}>
            {index > 0 ? "\n" : null}
            {verb ? <b data-step={verb}>{verb}</b> : null}
            {line.slice(verb?.length ?? 0)}
          </span>
        );
      })}
    </pre>
  );
}

/** Mounted only on the visible App & updates page. Reload effects stay in their own row. */
export function LifecycleSettings({ onReloaded }: { onReloaded(): void }) {
  const queryClient = useQueryClient();
  const options = lifecycleStatusOptions();
  const statusQuery = useQuery(options);
  const status = statusQuery.data;
  const job = status?.job;
  const jobActive = job && !["succeeded", "failed", "cancelled"].includes(job.phase);
  const [prepared, setPrepared] = useState<{ value: LifecyclePrepareResult; requestId: string }>();
  const refreshStatus = () => { void queryClient.invalidateQueries({ queryKey: options.queryKey }); };
  const prepare = useMutation({
    mutationFn: (action: LifecycleAction) => {
      if (!status?.supported || statusQuery.isError || jobActive) throw new Error("Check app status before trying again.");
      return prepareLifecycle({ action, expectedGeneration: status.generation, ...(status.boundedDrainAvailable ? { interruptAfterGrace: true } : {}) });
    },
    retry: false,
    onSuccess: (value) => setPrepared({ value, requestId: crypto.randomUUID() }),
    onSettled: refreshStatus,
  });
  const confirm = useMutation({
    mutationFn: confirmLifecycle,
    retry: false,
    onSuccess: (value) => queryClient.setQueryData(options.queryKey, value),
    onSettled: () => { setPrepared(undefined); refreshStatus(); },
  });
  const cancel = useMutation({
    mutationFn: cancelLifecycle,
    retry: false,
    onSuccess: (value) => queryClient.setQueryData(options.queryKey, value),
    onSettled: refreshStatus,
  });
  const canCancel = job?.phase === "installing" || job?.phase === "building" || job?.phase === "draining";
  const cancelling = job?.phase === "cancelling"
    || (canCancel && cancel.isPending && cancel.variables.jobId === job.id);
  const requestError = prepare.error ?? confirm.error ?? (cancel.variables?.jobId === job?.id ? cancel.error : null);
  const unavailable = !status?.supported || statusQuery.isError || Boolean(jobActive)
    || prepare.isPending || confirm.isPending || cancel.isPending || Boolean(prepared);
  const confirmationStale = prepared && status?.generation !== prepared.value.expectedGeneration;

  return (
    <section className="maintenance-page" data-semantic-id="lifecycle-settings">
      <div className="settings-section-head"><h3>Restart & update</h3></div>
      <div className="maintenance-actions settings-card">
        <SettingsReloadButton onReloaded={onReloaded} />
        {(["restart", "rebuild", "rollback"] as const).map((action) => (
          <SettingsRow key={action} semanticId={`lifecycle-${action}`} title={actions[action].title}
            description={ACTION_COPY[action].description}
            status={action === "rollback" && status?.supported && !status.rollbackAvailable ? "No previous version available." : undefined}
            info={actions[action].confirmation}
            control={<SettingsIconButton label={actions[action].label} icon={ACTION_COPY[action].icon}
              spinning={prepare.isPending && prepare.variables === action}
              disabled={unavailable || !status?.availableActions.includes(action)}
              onClick={() => { confirm.reset(); cancel.reset(); prepare.mutate(action); }} />} />
        ))}
      </div>
      {status?.supported ? <p className="maintenance-diagnostics"><a href="/__supervisor" target="_blank" rel="noopener noreferrer">Open recovery and diagnostics</a></p> : null}
      {statusQuery.isPending ? <p className="maintenance-note" role="status">Checking app status…</p> : null}
      {statusQuery.isError ? (
        <div className="maintenance-feedback maintenance-error" role="alert">
          <p>Couldn’t check app status.</p>
          <Button type="button" variant="ghost" size="sm" disabled={statusQuery.isFetching} onClick={() => { void statusQuery.refetch(); }}>
            Check again
          </Button>
        </div>
      ) : null}
      {status && !status.supported ? <p className="settings-footnote">Restart and updates aren't available in this version of Promi. <SettingsInfo title="Why">{status.reason ?? "These controls are unavailable here."}</SettingsInfo></p> : null}
      {requestError ? (
        <div className="maintenance-error" role="alert" data-semantic-id="lifecycle-request-error">
          <p>{requestError.message}</p>
        </div>
      ) : null}
      {job ? <div className="settings-section-head"><h3>{jobActive ? "In progress" : "Last operation"}</h3></div> : null}
      {job ? (
        <div className="maintenance-job" data-semantic-id="lifecycle-job">
          <div className="maintenance-job-heading">
            <strong>{actions[job.action].label}</strong>
            <div className="maintenance-job-status">
              <span className="maintenance-phase" data-phase={cancelling ? "cancelling" : job.phase} role="status">
                {cancelling ? phases.cancelling : job.phase === "draining" && status?.drainDeadline
                  ? `Wrapping up · ${Math.max(0, Math.ceil((status.drainDeadline - Date.now()) / 1000))}s left`
                  : phases[job.phase]}
              </span>
              {canCancel || cancelling ? (
                <SettingsIconButton
                  label={cancelling ? "Cancelling…" : `Cancel ${job.action === "rebuild" ? "update" : actions[job.action].label.toLowerCase()}`}
                  icon={cancelling ? LoaderCircle : X}
                  spinning={cancelling}
                  disabled={cancelling || statusQuery.isError || !status?.supported}
                  onClick={() => { prepare.reset(); confirm.reset(); cancel.mutate({ jobId: job.id }); }}
                />
              ) : null}
            </div>
            {job.phase === "draining" && !cancelling ? (
              <StopActiveWork key={job.id} jobId={job.id} disabled={statusQuery.isError || !status?.supported} />
            ) : null}
          </div>
          {job.error ? <p className="maintenance-error" role="alert">{job.error}</p> : null}
          <OperationLog logs={job.logs} />
        </div>
      ) : null}
      {prepared ? (
        <Dialog open onOpenChange={(open) => { if (!open && !confirm.isPending) setPrepared(undefined); }}>
          <DialogContent showCloseButton={false} data-semantic-id="lifecycle-confirmation">
            <DialogTitle>{prepared.value.action === "rollback" ? "Restore previous version" : actions[prepared.value.action].title}?</DialogTitle>
            <DialogDescription>{actions[prepared.value.action].confirmation}</DialogDescription>
            <p className="maintenance-note">{prepared.value.interruptAfterGrace
              ? "Affects all chats. Promi asks active assistants to wrap up and interrupts remaining work after 60 seconds."
              : "Affects all chats. Waits for active work to finish."}</p>
            {confirmationStale ? <p className="maintenance-error" role="alert">The app changed. Close this dialog and try again.</p> : null}
            <div className="dialog-actions">
              <Button type="button" variant="outline" disabled={confirm.isPending} onClick={() => setPrepared(undefined)}>Cancel</Button>
              <Button type="button" disabled={confirm.isPending || statusQuery.isError || !status?.supported || Boolean(jobActive) || Boolean(confirmationStale)}
                onClick={() => confirm.mutate({ confirmation: prepared.value.confirmation, requestId: prepared.requestId })}>
                {confirm.isPending ? "Requesting…" : actions[prepared.value.action].label}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
