import { fetchCompactionSummary } from "@promi/client";
import type { ConversationMarker } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { ChatMarkdown } from "./ChatMarkdown.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog.js";
import { Marker, MarkerContent } from "./ui/marker.js";

export function CompactionMarker({
  sessionId,
  marker,
}: {
  sessionId?: string;
  marker: ConversationMarker;
}) {
  const connection = useCoreConnection();
  const [open, setOpen] = useState(false);
  const summary = useQuery({
    queryKey: ["compaction-summary", connection?.httpOrigin, sessionId, marker.id],
    enabled: open && connection !== undefined && sessionId !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: () => {
      if (!connection || !sessionId) throw new Error("Promi is not connected");
      return fetchCompactionSummary(connection, sessionId, marker.id);
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Marker variant="separator" className="compaction-marker">
        <MarkerContent>
          <DialogTrigger
            className="compaction-marker-trigger"
            disabled={!connection || !sessionId}
          >
            Compacted
          </DialogTrigger>
        </MarkerContent>
      </Marker>
      <DialogContent className="compaction-summary-dialog sm:max-w-3xl">
        <DialogTitle>Compaction summary</DialogTitle>
        <DialogDescription>
          This replaced the older conversation context on {formatTimestamp(marker.timestamp)}.
        </DialogDescription>
        <div className="compaction-summary-content markdown">
          {summary.isPending ? (
            <p className="placeholder">Loading summary…</p>
          ) : summary.error ? (
            <p className="plugin-error">
              {summary.error instanceof Error
                ? summary.error.message
                : "Could not load the compaction summary."}
            </p>
          ) : summary.data?.summary ? (
            <ChatMarkdown>{summary.data.summary}</ChatMarkdown>
          ) : (
            <p className="placeholder">No summary was recorded for this compaction.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function formatTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
}
