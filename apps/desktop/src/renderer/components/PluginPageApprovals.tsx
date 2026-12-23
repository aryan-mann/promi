import { listPluginPageApprovals, revokePluginPageApproval } from "@promi/client";
import type { PluginPageApproval } from "@promi/protocol";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";

const selectRevision = (state: { revision: number }) => state.revision;

export function PluginPageApprovals({ plugin }: { plugin: string }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const revision = useQuery({ ...settingsStateOptions(connection), select: selectRevision }).data;
  const key = useMemo(() => ["plugin-page-approvals", connection?.serverId, connection?.httpOrigin] as const,
    [connection?.serverId, connection?.httpOrigin]);
  const selectApprovals = useCallback((approvals: PluginPageApproval[]) =>
    approvals.filter((approval) => approval.plugin === plugin), [plugin]);
  const approvals = useQuery({
    queryKey: key,
    queryFn: connection ? ({ signal }) => listPluginPageApprovals(connection, signal) : skipToken,
    select: selectApprovals,
  });
  useEffect(() => { void queryClient.invalidateQueries({ queryKey: key }); }, [queryClient, revision, key]);

  return (
    <section className="plugin-page-approvals" data-semantic-id="plugin-page-approvals" aria-label="Remembered page access">
      {!connection ? <p className="plugin-section-empty" role="status">Connect to manage page access.</p> : null}
      {connection && approvals.isPending ? <p role="status">Loading access…</p> : null}
      {connection && !approvals.error && approvals.data?.length === 0 ? (
        <p className="plugin-section-empty">No remembered page access.</p>
      ) : null}
      {approvals.data?.map((approval) => <PluginPageApprovalRow key={approval.fingerprint} approval={approval} />)}
      {approvals.error ? (
        <div role="alert">
          <p className="error">{approvals.error.message}</p>
          <Button variant="outline" size="sm" disabled={!connection || approvals.isFetching} onClick={() => void approvals.refetch()}>Try again</Button>
        </div>
      ) : null}
    </section>
  );
}

function PluginPageApprovalRow({ approval }: { approval: PluginPageApproval }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => {
      if (!connection) throw new Error("Unable to connect");
      return revokePluginPageApproval(connection, approval.fingerprint);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["plugin-page-permission"] });
      return queryClient.invalidateQueries({ queryKey: ["plugin-page-approvals"] });
    },
  });
  return (
    <div data-semantic-id="plugin-page-access">
      <div className="plugin-page-access-row">
        <span>{approval.title}</span>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Revoke access for ${approval.title}`}
          title="Closes open copies and requires approval next time"
          disabled={!connection || revoke.isPending}
          onClick={() => revoke.mutate()}
        >{revoke.isPending ? "Revoking…" : "Revoke"}</Button>
      </div>
      {revoke.error ? <p className="error" role="alert">{revoke.error.message}</p> : null}
    </div>
  );
}
