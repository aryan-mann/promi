import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { submitMessageUiAnswer } from "@promi/client";
import { parseMessageUi } from "@promi/protocol";
import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { useOptionalCanvas } from "../canvas/actions.js";
import { messageUiRegistryOptions } from "../message-ui-query.js";
import { MessageUiView, type MessageUiOrigin } from "./MessageUiView.js";
import { ChatContent } from "./ChatContent.js";

export function MessageUiContent({ source, origin }: { readonly source: string; readonly origin?: MessageUiOrigin }) {
  const connection = useCoreConnection();
  const canvas = useOptionalCanvas();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const registry = useQuery(messageUiRegistryOptions(connection, settingsRevision));
  const parsed = useMemo(() => {
    if (!registry.data) return null;
    try { return parseMessageUi(source, registry.data.components, origin?.streaming ?? false); }
    catch { return null; }
  }, [source, registry.data, origin?.streaming]);
  if (!registry.data || !parsed) return <section className="message-ui"><p>{registry.data ? "This interface could not be displayed." : registry.isError ? "This interface could not be loaded." : "Loading this interface…"}</p><pre className="message-ui-source">{source}</pre></section>;
  if (!parsed.length) return <ChatContent>{source}</ChatContent>;
  const result = [];
  let at = 0;
  for (const document of parsed) {
    if (document.start > at) result.push(<ChatContent key={`prose-${at}`}>{source.slice(at, document.start)}</ChatContent>);
    result.push(<MessageUiView key={JSON.stringify([connection?.serverId, connection?.httpOrigin, canvas?.sessionId, origin?.messageId, document.id, document.errors.length ? document.start : "valid", registry.data.revision])}
      document={document} {...(origin ? { origin } : {})}
      canSubmit={!!connection && !!canvas && !registry.isError && !registry.isFetching}
      submit={async (values) => {
        if (!connection || !canvas || !origin || origin.streaming || !registry.data) throw new Error("Connect to this conversation before replying.");
        try {
          await submitMessageUiAnswer(connection, canvas.sessionId, { messageId: origin.messageId, uiId: document.id, registryRevision: registry.data.revision, values: { ...values } });
        } catch (error) {
          // A rejected reply never retries automatically. Fetch authoritative components before
          // allowing another click; changed registry revisions remount only that form's drafts.
          void registry.refetch();
          throw error;
        }
      }} />);
    at = document.end;
  }
  if (at < source.length) result.push(<ChatContent key={`prose-${at}`}>{source.slice(at)}</ChatContent>);
  return result;
}
