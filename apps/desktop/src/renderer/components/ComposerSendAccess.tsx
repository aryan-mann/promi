import { setComposerSendAllowed } from "@promi/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useCoreConnection } from "../app-state-query.js";
import {
  composerSendApprovalsOptions,
  invalidateComposerSendAccess,
  useComposerActionList,
} from "../composer-actions/actions-query.js";
import { Button } from "./ui/button.js";

/**
 * A plugin's (or core Voice's) permission to send messages from its composer actions and, for
 * dictation, from voice mode. Shown when the plugin has an action that sends or holds the permission;
 * revoking means Promi asks again next time.
 */
export function ComposerSendAccess({ plugin }: { plugin: string }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const actions = useComposerActionList().filter((action) => action.plugin === plugin);
  const senders = actions.filter((action) => action.result === "send");
  // Voice mode sends what an audio action hears, with the same permission.
  const listens = actions.some((action) => action.input === "audio");
  const approval = useQuery({
    ...composerSendApprovalsOptions(connection),
    select: (approvals) => approvals.find((entry) => entry.plugin === plugin),
  }).data;
  const revoke = useMutation({
    mutationFn: () => {
      if (!connection) throw new Error("Unable to connect");
      return setComposerSendAllowed(connection, plugin, false);
    },
    onSuccess: () => invalidateComposerSendAccess(queryClient, connection),
  });
  if (senders.length === 0 && !approval) return null;
  const names = [...senders.map((action) => `“${action.label}”`), ...(listens ? ["voice mode"] : [])].join(", ");
  return (
    <section className="plugin-page-approvals" data-semantic-id="composer-send-access" aria-label="Sending messages">
      <div className="plugin-page-access-row">
        <span>
          {approval
            ? `Can send messages from ${names || "its composer actions"} without showing them to you first.`
            : `Asks before ${names} first sends a message for you.`}
        </span>
        {approval ? (
          <Button
            variant="outline"
            size="sm"
            aria-label="Revoke permission to send messages"
            title="Promi asks again the next time this plugin wants to send"
            disabled={!connection || revoke.isPending}
            onClick={() => revoke.mutate()}
          >{revoke.isPending ? "Revoking…" : "Revoke"}</Button>
        ) : null}
      </div>
      {revoke.error ? <p className="error" role="alert">{revoke.error.message}</p> : null}
    </section>
  );
}
