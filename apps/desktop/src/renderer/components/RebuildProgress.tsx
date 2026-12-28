import type { LifecyclePhase, TranscriptItem } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Clock3, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { lifecycleStatusOptions } from "../lifecycle-query.js";
import { recordValue, toolPayload } from "../tool-presentation/helpers.js";
import { normalizeToolActivity, resultForPresentation } from "../tool-presentation/normalize.js";
import { CardFaces } from "./CardFaces.js";
import { Button } from "./ui/button.js";

// An accepted job is not a successful rebuild. Only the matching host note retires its receipt.
export function outstandingRebuild(messages: readonly TranscriptItem[]) {
  const delivered = new Set<string>();
  for (let i = messages.length - 1; i >= 0; --i) {
    const row = messages[i];
    if (row?.role === "notification" && row.notificationId) delivered.add(row.notificationId);
    if (row?.role !== "tool" || row.status !== "complete" || (row.toolName !== "app" && row.toolName !== "call_tools")) continue;
    const activity = normalizeToolActivity({ id: row.id, toolName: row.toolName, input: row.input, result: row });
    if (activity.toolName !== "app" || activity.input.kind !== "rebuild" || activity.input.op) continue;
    const payload = toolPayload(resultForPresentation(activity));
    const job = recordValue(payload.job);
    if (job.action !== "rebuild" || typeof job.id !== "string" || typeof payload.receiptId !== "string") continue;
    if (delivered.has(payload.receiptId)) return;
    return { jobId: job.id, receiptId: payload.receiptId };
  }
}

const stages: Partial<Record<LifecyclePhase, string>> = {
  installing: "Installing packages", building: "Building Promi", draining: "Waiting for active work",
  stopping: "Stopping Promi", starting: "Starting Promi", publishing: "Switching versions", cancelling: "Cancelling rebuild",
};

function Deadline({ until }: { until: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return <p>{seconds ? `Unfinished work stops in ${seconds}s.` : "Wrapping up…"}</p>;
}

export function RebuildProgress({ jobId }: { jobId: string }) {
  const query = useQuery({ ...lifecycleStatusOptions(), refetchInterval: ({ state }) => {
    const job = state.data?.job;
    return state.status !== "error" && job?.id === jobId && job.action === "rebuild" && stages[job.phase] ? 2000 : false;
  } });
  const job = query.data?.job;
  if (query.isPending || (query.data && (job?.id !== jobId || job.action !== "rebuild"))) return null;
  const phase = job?.phase;
  const title = query.isError ? "Couldn’t check rebuild progress" : phase && stages[phase];
  if (!title) return null; // The durable outcome replaces this temporary card.
  const Icon = query.isError ? CircleAlert : phase === "draining" ? Clock3 : LoaderCircle;
  const step = phase && ["installing", "building", "draining", "stopping", "starting", "publishing"].indexOf(phase);
  return <section className="rebuild-progress" data-semantic-id="rebuild-progress">
    <CardFaces label="rebuild" details={<><strong>Rebuild Promi</strong><span>Job: {jobId}</span>
      {job && <span>Started {new Date(job.createdAt).toLocaleTimeString()}</span>}</>}>
      <div role="status"><Icon className={Icon === LoaderCircle ? "spin" : undefined} aria-hidden="true" />{title}</div>
      {query.isError ? <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry status check</Button> : <>
        {phase === "draining" && query.data?.drainDeadline && <Deadline until={query.data.drainDeadline} />}
        {step !== undefined && step >= 0 && <div className="rebuild-steps" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map(n => <span key={n} data-active={n <= step} />)}
        </div>}
      </>}
    </CardFaces>
  </section>;
}
