import { cancelDeferredWait } from "@promi/client";
import type { ScheduledDeferredWait } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import { deferredWaitsOptions } from "../deferred-waits-query.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog.js";

export function DeferredWaitsDialog({ sessionId, open, onOpenChange }: {
  sessionId: string;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? <DeferredWaitsContent key={sessionId} sessionId={sessionId} /> : null}
    </Dialog>
  );
}

function DeferredWaitsContent({ sessionId }: { sessionId: string }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const options = deferredWaitsOptions(connection, sessionId);
  const query = useQuery({ ...options, refetchOnMount: "always", retry: false });
  const cancel = useMutation({
    mutationFn: (id: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return cancelDeferredWait(connection, sessionId, id);
    },
    onSuccess: () => {
      if (connection) void invalidateCoreState(queryClient, connection, "activity");
    },
  });
  const waits = query.data?.waits;

  return (
    <DialogContent className="deferred-waits-dialog" data-semantic-id="scheduled-check-ins-dialog">
      <DialogHeader>
        <DialogTitle>Scheduled check-ins</DialogTitle>
        <DialogDescription>Upcoming returns and condition checks for this chat.</DialogDescription>
      </DialogHeader>
      {!connection ? <p>Promi is reconnecting…</p> : query.isPending ? <p>Loading check-ins…</p> : null}
      {query.isError ? (
        <div className="deferred-waits-notice" role="alert">
          <p>{errorText(query.error)}</p>
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : null}
      {cancel.isError ? <p className="deferred-waits-notice" role="alert">{errorText(cancel.error)}</p> : null}
      {cancel.data && !cancel.data.cancelled ? (
        <p className="deferred-waits-notice" role="status">This check-in has already returned or is being delivered.</p>
      ) : null}
      {waits?.length === 0 ? <p>No scheduled check-ins.</p> : null}
      {waits && waits.length > 0 ? (
        <ul className="deferred-waits-list" data-semantic-id="scheduled-check-ins-list">
          {waits.map((wait) => {
            const title = scheduledWaitTitle(wait);
            const canCancel = scheduledWaitCanCancel(wait);
            return (
              <li key={wait.id} data-semantic-id="scheduled-check-in">
                <div className="deferred-wait-copy">
                  <strong>{title}</strong>
                  <time dateTime={new Date(wait.dueAt).toISOString()}>
                    {wait.poll ? "Next check: " : null}{new Date(wait.dueAt).toLocaleString()}
                  </time>
                  {wait.intervalMs === undefined ? null : <span>{waitRepeatText(wait.intervalMs)}</span>}
                  {wait.poll ? <span>{waitCheckText(wait.poll)}</span> : null}
                  {wait.poll?.lastNote ? <span className="wrap-anywhere">Last note (check data): {boundedWaitText(wait.poll.lastNote)}</span> : null}
                  {wait.lastError ? <span className="wrap-anywhere">Last error: {boundedWaitText(wait.lastError)}</span> : null}
                  {wait.status === "delivering" ? (
                    <span>{wait.poll ? "Checking or returning now · Cancel stops future checks" : canCancel ? "Returning now · Cancel stops future returns" : "Returning now"}</span>
                  ) : null}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!connection || cancel.isPending || !canCancel}
                  aria-label={`Cancel ${title}`}
                  onClick={() => cancel.mutate(wait.id)}
                >{cancel.isPending && cancel.variables === wait.id ? "Cancelling…" : "Cancel"}</Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </DialogContent>
  );
}

export function scheduledWaitTitle(wait: Pick<ScheduledDeferredWait, "title" | "intervalMs" | "poll">): string {
  return wait.title ?? (wait.poll ? "Condition check-in" : wait.intervalMs === undefined ? "Check-in" : "Recurring check-in");
}

export function scheduledWaitCanCancel(wait: Pick<ScheduledDeferredWait, "status" | "intervalMs" | "poll">): boolean {
  return wait.status !== "delivering" || wait.intervalMs !== undefined || wait.poll !== undefined;
}

export function waitCheckText(poll: NonNullable<ScheduledDeferredWait["poll"]>): string {
  return `Checks ${String(poll.checkCount)}/${String(poll.maxChecks)}`;
}

export function boundedWaitText(value: string): string {
  return value.length > 500 ? `${value.slice(0, 500)}…` : value;
}

export function waitRepeatText(intervalMs: number): string {
  const minutes = intervalMs / 60_000;
  if (minutes % 1_440 === 0) return `Every ${minutes / 1_440} day${minutes === 1_440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `Every ${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  if (Number.isInteger(minutes)) return `Every ${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `Every ${intervalMs / 1_000} seconds`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
