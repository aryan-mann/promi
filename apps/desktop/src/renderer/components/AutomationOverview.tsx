import type { Automation, AutomationRun } from "@promi/protocol";
import { CalendarClock, CirclePlay, Plus, Search } from "lucide-react";
import { motion } from "motion/react";
import { type CSSProperties, useEffect, useState } from "react";

import {
  automationNextRunLabel, automationRunLabels, automationTime, automationTriggerLabel,
  filterAutomations, latestAutomationRuns, type AutomationFilter,
} from "../automation-display.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { AutomationActions } from "./AutomationActions.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";

export function AutomationIcon({ automation }: { automation: Automation }) {
  const Icon = automation.trigger.kind === "schedule" ? CalendarClock : CirclePlay;
  return <Icon aria-hidden="true" />;
}

interface AutomationOverviewProps {
  automations: readonly Automation[];
  runs: readonly AutomationRun[];
  onCreate: () => void;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
}

export function AutomationOverview({ automations, runs, onCreate, onOpen, onEdit }: AutomationOverviewProps) {
  const mobile = useMobileLayout();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<AutomationFilter>("all");
  const visible = filterAutomations(automations, search, filter);
  const latest = latestAutomationRuns(runs);
  const enabledCount = automations.filter((automation) => automation.enabled).length;
  const filters = [
    { value: "all", label: "All", count: automations.length },
    { value: "enabled", label: "Enabled", count: enabledCount },
    { value: "paused", label: "Paused", count: automations.length - enabledCount },
  ] as const;

  return (
    <section className="automation-overview" data-semantic-id="automation-overview">
      <header className="automation-page-header">
        <div>{!mobile ? <h1>Automations</h1> : null}<p>Work that runs on your terms. Every run gets its own chat.</p></div>
        <Button onClick={onCreate}><Plus aria-hidden="true" />New automation</Button>
      </header>
      <div className="automation-overview-filters">
        <div className="automation-search">
          <Search aria-hidden="true" />
          <Input type="search" aria-label="Search automations" placeholder="Search automations" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <div className="automation-status-filters" role="group" aria-label="Filter automations by status">
          {filters.map((item) => <Button unstyled key={item.value} type="button" className="automation-filter" aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>
            {filter === item.value ? <motion.span layoutId="automation-filter-pill" className="automation-filter-pill" aria-hidden="true" transition={{ type: "spring", stiffness: 520, damping: 40 }} /> : null}
            <span className="automation-filter-label">{item.label}<span aria-hidden="true"> · {item.count}</span><span className="sr-only"> ({item.count})</span></span>
          </Button>)}
        </div>
      </div>
      {automations.length === 0 ? (
        <div className="automation-empty-state automation-empty-hero"><span className="automation-empty-icon"><CalendarClock aria-hidden="true" /></span><h2>Your work, on a schedule</h2><p>Create an automation to run a prompt on demand or on a recurring schedule.</p><Button variant="outline" onClick={onCreate}>Create your first automation</Button></div>
      ) : visible.length === 0 ? (
        <div className="automation-empty-state" role="status"><h2>No matching automations</h2><p>Try a different search or status filter.</p><Button variant="outline" onClick={() => { setSearch(""); setFilter("all"); }}>Clear filters</Button></div>
      ) : (
        <table className="automation-overview-table">
          <caption className="sr-only">Automations and their latest runs</caption>
          <thead><tr><th scope="col">Automation</th><th scope="col">Trigger / Next run</th><th scope="col">Latest run</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
          <tbody>{visible.map((automation, index) => {
            const run = latest.get(automation.id);
            return <tr key={automation.id} data-semantic-id={`automation-row-${automation.id}`} className="automation-row"
              style={{ "--stagger": `${Math.min(index, 10) * 30}ms` } as CSSProperties}>
              <th scope="row">
                <Button unstyled className="automation-table-name" aria-label={`View ${automation.name}`} onClick={() => onOpen(automation.id)}>
                  <span className="automation-icon"><AutomationIcon automation={automation} /></span>
                  <span><strong>{automation.name}</strong><small>{automation.prompt.slice(0, 180)}{automation.prompt.length > 180 ? "…" : ""}</small></span>
                </Button>
              </th>
              <td data-label="Trigger"><span>{automationTriggerLabel(automation)}</span><small>{automationNextRunLabel(automation)}</small>
                {automation.enabled && automation.nextRunAt ? <NextRunCountdown at={automation.nextRunAt} /> : null}</td>
              <td data-label="Latest run">{run ? <><span className={`automation-run-label ${run.status}`}>{automationRunLabels[run.status]}</span><small><time dateTime={new Date(run.triggeredAt).toISOString()}>{automationTime(run.triggeredAt)}</time></small></> : <span className="automation-muted">No runs yet</span>}</td>
              <td data-label="Status"><span className={`automation-status ${automation.enabled ? "enabled" : "paused"}`}>{automation.enabled ? "Enabled" : "Paused"}</span></td>
              <td className="automation-row-actions"><AutomationActions automation={automation} variant="row" onEdit={() => onEdit(automation.id)} /></td>
            </tr>;
          })}</tbody>
        </table>
      )}
    </section>
  );
}

/** A live "in 4m 12s" under the next run, ticking only when the run is within the hour. */
function NextRunCountdown({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  const remaining = at - now;
  const soon = remaining > 0 && remaining < 3_600_000;
  useEffect(() => {
    if (!soon) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [soon]);
  if (!soon) return null;
  const minutes = Math.floor(remaining / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1000);
  return <small className="automation-countdown" aria-live="off">in {minutes ? `${minutes}m ` : ""}{String(seconds).padStart(minutes ? 2 : 1, "0")}s</small>;
}
