import { AppRoute } from "../../scripts/app-routes.mjs";
import { workspaceRouteId } from "./app-route-ids.js";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { createContext, use, type ReactNode } from "react";

import { AutomationsPage } from "./AutomationsPage.js";
import { bootstrapStateOptions, useCoreConnection } from "./app-state-query.js";
import { buttonVariants } from "./components/ui/button.js";

/** The persistent workspace supplies the conversation view; route changes own its mounting. */
export const ConversationPageContent = createContext<ReactNode>(null);

export function ConversationPage() {
  return use(ConversationPageContent);
}

export const SettingsRouteContent = createContext<ReactNode>(null);

export function SettingsRoutePage() {
  return use(SettingsRouteContent);
}

export function AutomationsRoutePage() {
  const navigate = useNavigate();
  return (
    <AutomationsPage
      onOpenChat={(chat) => {
        void navigate({ to: AppRoute.Chat, search: (current) => ({ ...current, chat }) });
      }}
    />
  );
}

export function ProjectRoutePage() {
  const { projectId } = useParams({ from: workspaceRouteId(AppRoute.Project) });
  const connection = useCoreConnection();
  const bootstrap = useQuery(bootstrapStateOptions(connection));
  const project = bootstrap.data?.state.projects.find((item) => item.id === projectId);
  if (bootstrap.isPending) return <main className="project-loading"><p>Loading project…</p></main>;
  if (!project) return <main className="fatal"><h1>Project not found</h1><p>This project may have been removed.</p><Link to={AppRoute.Chat} search={{}}>Open chats</Link></main>;
  return <ConversationPage />;
}

export function NotFoundPage() {
  return (
    <main className="fatal" data-semantic-id="page-not-found">
      <h1>Page not found</h1>
      <p>This address does not point to a page in Promi.</p>
      <Link to={AppRoute.Chat} search={{}} className={buttonVariants({ variant: "outline" })}>
        Open chats
      </Link>
    </main>
  );
}

export function InvalidLinkPage() {
  return (
    <main className="fatal" data-semantic-id="invalid-page-link">
      <h1>Could not open this page</h1>
      <p>Check the address, or return to your chats.</p>
      <Link to={AppRoute.Chat} search={{}} className={buttonVariants({ variant: "outline" })}>
        Open chats
      </Link>
    </main>
  );
}

export function DebugUnavailablePage() {
  return (
    <main className="fatal" data-semantic-id="debug-unavailable">
      <h1>Transcript debugger unavailable</h1>
      <p>
        Use the local browser development server. If you just updated Promi, restart it with pnpm
        dev.
      </p>
      <Link to={AppRoute.Chat} search={{}} className={buttonVariants({ variant: "outline" })}>
        Open chats
      </Link>
    </main>
  );
}
