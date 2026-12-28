import { pauseChatSubscription } from "@promi/client";
import type { CoreConnection, PauseSubscription, SubscriptionCardState } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CirclePause, Radio } from "lucide-react";
import { memo, useEffect, useReducer } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { subscriptionsOptions } from "../subscriptions-query.js";
import { ComposerChip } from "./ComposerChip.js";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.js";
import { CardFaces } from "./CardFaces.js";
import { Button } from "./ui/button.js";
import "./subscription-cards.css";

const statusText: Record<SubscriptionCardState["status"], string> = {
  listening: "Watching", "awaiting-baseline": "Finding the starting point…", paused: "Paused", expired: "Expired",
  "source-unavailable-or-changed": "Source unavailable or changed. Check the plugin before creating a new watch.",
  locked: "Unlock Vault to continue.", "not-configured": "Choose a key in the plugin’s settings.",
  "approval-required": "Approve the key in the plugin’s settings.", "missing-hosts": "Check the key’s allowed sites in Vault.",
  unavailable: "Can’t reach the source.", "invalid-path": "The plugin requested an unsupported address.",
  "rate-limited": "The service asked us to slow down.", forbidden: "Check the account’s access to this source.",
  "invalid-response": "The service returned unexpected data.", timeout: "The check took too long.",
  cancelled: "The last check was interrupted.", "poll-failed": "Couldn’t check this source. Check the account and watch settings.",
};

function readable(value: string) {
  return value.replace(/[_.-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function scope(watch: SubscriptionCardState) {
  return Object.entries(watch.params).map(([key, value]) =>
    `${readable(key)}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(" · ");
}

function Watch({ watch, sessionId, connection, disabled }: {
  watch: SubscriptionCardState; sessionId: string; connection: CoreConnection; disabled: boolean;
}) {
  const client = useQueryClient();
  const pause = useMutation({
    mutationFn: (input: PauseSubscription) => pauseChatSubscription(connection, sessionId, input),
    retry: false,
    networkMode: "always",
    // Even a lost reply may have paused it. Refresh the exact owner before offering another attempt.
    onSettled: () => client.invalidateQueries({ queryKey: subscriptionsOptions(connection, sessionId).queryKey, exact: true }),
  });
  const { id, revision, status, pending, mode } = watch;
  const stopped = status === "paused" || status === "expired";
  const problem = !stopped && status !== "listening" && status !== "awaiting-baseline";
  const Icon = stopped ? CirclePause : problem ? CircleAlert : Radio;
  const source = readable(watch.source);
  const title = watch.name.trim() || source;
  const params = scope(watch);
  const target = [watch.name.trim() && source, params].filter(Boolean).join(" · ");
  const failed = pause.isError && pause.variables.revision === revision && !stopped;
  return (
    <article className="subscription-card" data-semantic-id="subscription-watch" data-status={status}>
      <CardFaces label={title} details={<>
        <strong>{watch.source}</strong>
        {params && <span>{params}</span>}
        <span>{watch.filtered ? "Custom filter" : "All source events"} · {mode === "live" ? "Matches wake this chat when idle." : "Test only. Collects without waking this chat."}</span>
        <span>{watch.expiresAt === null ? "No expiry" : `Expires ${new Date(watch.expiresAt).toLocaleString()}`}</span>
        <span>Pausing keeps history but discards pending matches. Resuming starts fresh. This watch does not authorize replies.</span>
      </>}>
        <div className="subscription-heading">
          <Icon aria-hidden="true" data-problem={problem} />
          <strong>{title}</strong>
        </div>
        {target && <div className="subscription-target">{target}</div>}
        <div className="subscription-actions">
          <div role="status">
            <span>{statusText[status]}{watch.retryAt !== null && ` Next try after ${new Date(watch.retryAt).toLocaleTimeString()}.`}</span>
            <div className="subscription-impact">
              {stopped ? "History kept" : mode === "test" ? "Silent test" : "Matches wake this chat"}
              {watch.filtered && " · Filtered"}
              {!stopped && mode === "live" && (pending ? ` · Pause clears ${pending} pending` : " · Pause clears pending matches")}
            </div>
          </div>
          {!stopped && <Button type="button" size="sm" variant="outline" disabled={disabled || pause.isPending}
            aria-label={`${failed ? "Retry pause for" : "Pause"} ${title}`} onClick={() => pause.mutate({ id, revision })}>
            {pause.isPending ? "Pausing…" : failed ? "Retry pause" : "Pause"}
          </Button>}
        </div>
        {failed && <span className="subscription-error" role="alert">{disabled ? "Couldn’t confirm the pause." : "This watch is still on. Try pausing again."}</span>}
      </CardFaces>
    </article>
  );
}

/** Keep the transcript free of persistent watch UI. Even many watches share one chip. */
export const SubscriptionChip = memo(function SubscriptionChip({ sessionId, readOnly }: { sessionId: string; readOnly: boolean }) {
  const connection = useCoreConnection();
  const query = useQuery(subscriptionsOptions(connection, sessionId));
  // Paused watches don't poll, so their deadline may pass without an activity notification.
  const [tick, refresh] = useReducer((n: number) => n + 1, 0);
  const now = Date.now();
  const watches = query.data?.filter(w => w.status !== "expired" && (w.expiresAt === null || w.expiresAt > now)) ?? [];
  const expires = Math.min(...watches.map(w => w.expiresAt ?? Infinity));
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const timer = window.setTimeout(refresh, Math.min(2_147_483_647, Math.max(0, expires - Date.now())));
    return () => window.clearTimeout(timer);
  }, [expires, tick]);
  if (!connection || !watches.length) return null;
  const label = watches.length === 1 ? "1 watch" : `${watches.length} watches`;
  const icon = watches.every(w => w.status === "paused") ? CirclePause : Radio;
  return <Popover key={`${connection.serverId}:${sessionId}`}>
    <PopoverTrigger aria-label={`${label} for this chat`} data-semantic-id="subscription-chip"
      render={<ComposerChip icon={icon}>{label}</ComposerChip>} />
    <PopoverContent side="top" align="end" sideOffset={6} className="subscription-popover" data-semantic-id="subscription-watches">
      <PopoverTitle className="sr-only">Watches in this chat</PopoverTitle>
      {query.isError && <div className="subscription-error" role="alert">
        Couldn’t refresh watches. <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry</Button>
      </div>}
      {watches.map(watch => <Watch key={watch.id} watch={watch} sessionId={sessionId} connection={connection} disabled={readOnly || query.isError} />)}
    </PopoverContent>
  </Popover>;
});
