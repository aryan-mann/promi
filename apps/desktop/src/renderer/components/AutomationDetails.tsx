import type { Automation, AutomationRun } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";

import { modelStateOptions, useCoreConnection } from "../app-state-query.js";
import {
  automationNextRunLabel, automationRunDuration, automationRunLabels,
  automationRunTriggerLabels, automationTime, automationTriggerLabel,
} from "../automation-display.js";
import { AutomationActions } from "./AutomationActions.js";
import { AutomationIcon } from "./AutomationOverview.js";
import { Button } from "./ui/button.js";

interface AutomationDetailsProps {
  automation: Automation;
  runs: readonly AutomationRun[];
  onEdit: () => void;
  onDeleted: () => void;
  onOpenChat: (id: string) => void;
}

export function AutomationDetails({ automation, runs, onEdit, onDeleted, onOpenChat }: AutomationDetailsProps) {
  const history = runs.filter((run) => run.automationId === automation.id).sort((a, b) => b.triggeredAt - a.triggeredAt);
  return (
    <section className="automation-details" data-semantic-id="automation-details">
      <header className="automation-page-header">
        <div className="automation-detail-title">
          <span className="automation-icon"><AutomationIcon automation={automation} /></span>
          <div><h1>{automation.name}</h1><p>Every run starts a fresh chat.</p></div>
        </div>
        <AutomationActions automation={automation} variant="header" onEdit={onEdit} onDeleted={onDeleted} />
      </header>
      <dl className="automation-summary">
        <div><dt>Status</dt><dd>{automation.enabled ? "Enabled" : "Paused"}</dd></div>
        <div><dt>{automation.trigger.kind === "schedule" ? "Schedule" : "Trigger"}</dt><dd>{automationTriggerLabel(automation)}</dd>{automation.trigger.kind === "schedule" && <dd className="automation-muted">{automation.trigger.timezone} · {automation.trigger.cron}</dd>}</div>
        <div><dt>Next run</dt><dd>{automationNextRunLabel(automation)}</dd></div>
        <AutomationModelSummary automation={automation} />
      </dl>
      <section className="automation-detail-prompt" aria-label="Automation instructions">
        <p>{automation.prompt}</p>
        {automation.inputSchema && <details className="automation-detail-input" data-semantic-id="automation-input-schema">
          <summary>Input arguments schema</summary>
          <pre>{JSON.stringify(automation.inputSchema, null, 2)}</pre>
        </details>}
      </section>
      <section className="automation-runs" data-semantic-id="automation-run-history" aria-labelledby="automation-runs-title">
        <header><h2 id="automation-runs-title">Run history</h2><span>{history.length} recent {history.length === 1 ? "run" : "runs"}</span></header>
        <div className="automation-runs-scroll">
          {history.length === 0 ? <p>No runs yet. Run this automation to start a fresh chat.</p> : (
            <table className="automation-runs-table">
              <caption className="sr-only">Recent runs. Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}.</caption>
              <thead className="sr-only"><tr><th scope="col">Started</th><th scope="col">Status</th><th scope="col">Trigger</th><th scope="col">Duration</th><th scope="col">Chat</th></tr></thead>
              <tbody>{history.map((run) => <tr key={run.id}>
                <th scope="row"><time title={new Date(run.triggeredAt).toISOString()} dateTime={new Date(run.triggeredAt).toISOString()}>{automationTime(run.triggeredAt)}</time></th>
                <td><span className={`automation-run-label ${run.status}`}>{automationRunLabels[run.status]}</span>{run.error && <small className="automation-run-error">{run.error}</small>}</td>
                <td className="automation-muted">{automationRunTriggerLabels[run.triggerKind]}</td>
                <td className="automation-muted">{automationRunDuration(run)}</td>
                <td><Button variant="ghost" onClick={() => onOpenChat(run.sessionId)} aria-label={`Open chat for run ${automationTime(run.triggeredAt)}`}>Open chat<ArrowUpRight aria-hidden="true" /></Button></td>
              </tr>)}</tbody>
            </table>
          )}
        </div>
      </section>
    </section>
  );
}

function AutomationModelSummary({ automation }: { automation: Automation }) {
  const connection = useCoreConnection();
  const { data } = useQuery(modelStateOptions(connection));
  const provider = data?.state.modelProviders.find((item) => item.id === automation.model?.provider);
  const model = provider?.models.find((item) => item.id === automation.model?.id);
  return <div><dt>Model / Thinking</dt><dd>{model?.name ?? automation.model?.id ?? "Default model"} · {automation.thinkingLevel ?? "Default"}</dd></div>;
}
