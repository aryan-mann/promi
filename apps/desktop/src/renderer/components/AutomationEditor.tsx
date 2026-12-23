import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AppRoute } from "../../../scripts/app-routes.mjs";
import { useMobileLayout } from "../use-mobile-layout.js";
import { automationView, showAutomation, type AutomationView } from "../workspace-page.js";
import { WorkspacePageHeader } from "./WorkspacePageHeader.js";

import { errorMessage } from "../api.js";
import { automationStateOptions, useCoreConnection } from "../app-state-query.js";
import { AutomationDetails } from "./AutomationDetails.js";
import { AutomationForm } from "./AutomationForm.js";
import { AutomationOverview } from "./AutomationOverview.js";
import { Button } from "./ui/button.js";

export function AutomationEditor({ onOpenChat }: { onOpenChat: (id: string) => void }) {
  const connection = useCoreConnection();
  const query = useQuery(automationStateOptions(connection));
  const mobile = useMobileLayout();
  const navigate = useNavigate();
  const view = automationView(useLocation({ select: location => location.state }));
  const setView = (next: AutomationView) => {
    void navigate({ to: AppRoute.Automations, search: {}, replace: true, state: showAutomation(next) });
  };
  const state = query.data?.state;
  const overview = (): void => setView({ kind: "overview" });
  const selected = "id" in view ? state?.automations.find((automation) => automation.id === view.id) : undefined;

  if (!state) return (
    <div className="automation-page-shell">
      <WorkspacePageHeader title="Automations" />
      {!mobile ? <header className="automation-page-header"><h1>Automations</h1></header> : null}
      {query.error ? <div className="automation-empty-state" role="alert"><p>{errorMessage(query.error)}</p><Button variant="outline" disabled={!connection || query.isFetching} onClick={() => void query.refetch()}>Try again</Button></div>
        : <p className="automation-notice" role="status">{connection ? "Loading automations…" : "Connecting to Promi…"}</p>}
    </div>
  );

  const cancel = () => selected ? setView({ kind: "details", id: selected.id }) : overview();
  const back = view.kind === "edit" && selected ? cancel : overview;
  return (
    <div className="automation-page-shell">
      <WorkspacePageHeader title="Automations">
        {view.kind !== "overview" ? <Button type="button" unstyled onClick={back}>
          {view.kind === "edit" && selected ? selected.name : "All automations"}
        </Button> : null}
      </WorkspacePageHeader>
      {view.kind === "overview" ? <AutomationOverview automations={state.automations} runs={state.runs}
        onCreate={() => setView({ kind: "create" })}
        onOpen={(id) => setView({ kind: "details", id })}
        onEdit={(id) => setView({ kind: "edit", id })} />
      : view.kind === "create" || (view.kind === "edit" && selected) ? (
        <AutomationForm key={selected?.id ?? "new"} automation={selected}
          onSaved={(automation) => setView({ kind: "details", id: automation.id })}
          onCancel={cancel} />
      ) : <>
        {!mobile ? <Button variant="ghost" className="automation-back" onClick={overview}><ArrowLeft aria-hidden="true" />All automations</Button> : null}
        {selected ? <AutomationDetails automation={selected} runs={state.runs}
          onEdit={() => setView({ kind: "edit", id: selected.id })} onDeleted={overview} onOpenChat={onOpenChat} />
          : <p className="automation-notice" role="status">This automation is no longer available.</p>}
      </>}
    </div>
  );
}
