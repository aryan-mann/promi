import { AppRoute } from "../../../scripts/app-routes.mjs";
import { workspaceRouteId } from "../app-route-ids.js";
import { CloseWorkspacePage, DiscardPageChanges, WorkspacePageHeader } from "./WorkspacePageHeader.js";
import { Link, useBlocker, useNavigate, useSearch } from "@tanstack/react-router";
import { SettingsReloadButton } from "./SettingsReloadButton.js";
import { type ReactNode, useEffect, useState } from "react";
import { isWebAppEnvironment } from "../pwa.js";
import { SETTINGS_PAGES, availableSettingsGroups, searchSettingsGroups, settingsLocation, settingsDestination, settingsPageFor, type SettingsGroupId, type SettingsView } from "../settings-layout.js";
import { SETTINGS_GROUP_ICONS } from "../settings-icons.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import type { Theme } from "../theme.js";
import { ArchivedSettings } from "./ArchivedSettings.js";
import { useAskPromiBesidePage } from "./AskPromiPanel.js";
import { CompactionModelSettings } from "./CompactionModelSettings.js";
import { ConnectionSettings } from "./ConnectionSettings.js";
import { AboutYouSettings, AppearanceSettings } from "./GeneralSettings.js";
import { VoiceSettings } from "./VoiceSettings.js";
import { LifecycleSettings } from "./LifecycleSettings.js";
import { ModelSettings } from "./ModelSettings.js";
import { PluginSettings, PluginStylesSettings } from "./PluginMarketplace.js";
import { PwaIdentitySetting } from "./PwaIdentitySetting.js";
import { InstallSetting, NotificationSetting } from "./PwaSettings.js";
import { RankedModelSettings } from "./RankedModelSettings.js";
import { SandboxSettings } from "./SandboxSettings.js";
import { SecurityJudgeSettings, SecurityPolicySettings } from "./SecuritySettings.js";
import { SettingsDisclosure, SettingsSaveStatus, SettingsSection, SettingsSubpageProvider } from "./SettingsSection.js";
import { SettingsDraftProvider, useSettingsDirty } from "./SettingsDraftGuard.js";
import { SkillSettings } from "./SkillSettings.js";
import { WorkspaceSettings } from "./WorkspaceSettings.js";
import { VaultSettings } from "./VaultSettings.js";
import { WebSignInSettings } from "./RemoteLogin.js";
import { DesktopSharingSettings } from "./DesktopSharingSettings.js";
import { TailscaleSharingSettings } from "./TailscaleSharingSettings.js";
import { ChevronRight, Search } from "lucide-react";
import { Input } from "./ui/input.js";

export interface AppSettingsProps {
  onReloaded(): void;
  theme: Theme;
  onThemeChange(theme: Theme): void;
  onRestore(id: string): void;
  onDelete(id: string): void;
}

const settingsRoute = workspaceRouteId(AppRoute.Settings);

/** The workspace owns the rails; this route only owns Settings content and navigation. */
export function AppSettings(props: AppSettingsProps) {
  return <SettingsDraftProvider><SettingsContents {...props} /></SettingsDraftProvider>;
}

function SettingsRouteLeaveGuard() {
  const dirty = useSettingsDirty();
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => dirty && (next.routeId !== settingsRoute ||
      current.routeId !== settingsRoute || current.search.section !== next.search.section || current.search.view !== next.search.view),
    enableBeforeUnload: dirty,
    withResolver: true,
  });
  return blocker.status === "blocked" ? <DiscardPageChanges page="settings" onKeep={blocker.reset} onDiscard={blocker.proceed} /> : null;
}

/** The Settings groups and pages this app can show, for Settings itself and its island menu. */
export function useAvailableSettingsGroups() {
  return availableSettingsGroups({
    web: isWebAppEnvironment(),
    desktopSharing: window.location.protocol === "file:" && navigator.platform.startsWith("Mac"),
  });
}

function SettingsContents(props: AppSettingsProps) {
  const mobile = useMobileLayout();
  const { section, view: requestedView } = useSearch({ from: settingsRoute });
  const groups = useAvailableSettingsGroups();
  const location = settingsLocation(groups, section, requestedView);
  const view = mobile ? location.view : settingsPageFor(groups, section, requestedView);
  const group = view ? groups.find((item) => item.pages.includes(view)) : location.group;
  const page = view ? SETTINGS_PAGES[view] : undefined;
  const title = page?.label ?? group?.label ?? "Settings";
  const navigate = useNavigate();
  // Desktop opens a leaf even at an overview URL. Record that choice without adding
  // history so narrowing the window doesn't turn a live editor back into a menu.
  useEffect(() => {
    if (!view || location.view === view) return;
    void navigate({ to: AppRoute.Settings, state: true, search: (current) => ({ ...current, ...settingsDestination(view) }), replace: true });
  }, [location.view, navigate, view]);

  const [search, setSearch] = useState("");
  const searching = search.trim() !== "";
  const matched = searchSettingsGroups(groups, search);
  const searchField = <div className={mobile ? "automation-search" : "automation-search settings-split-search"}>
    <Search aria-hidden="true" /><Input type="search" value={search}
      placeholder="Find a setting…" aria-label="Find a setting" onChange={(event) => setSearch(event.target.value)}
      onKeyDown={(event) => {
        const first = matched[0]?.pages[0];
        if (!mobile && event.key === "Enter" && first) void navigate({ to: AppRoute.Settings, state: true, search: settingsDestination(first) });
      }} />
  </div>;
  // Promi beside the page takes the menu's room; the Settings button in the left rail still navigates.
  const promiOpen = useAskPromiBesidePage()?.open ?? false;
  return <main className={mobile ? "automations-page settings-workspace-page" : "automations-page settings-workspace-page settings-split-page"}
    data-semantic-id="app-settings" aria-label="Settings">
    <div className={mobile ? undefined : "settings-split"} data-promi-open={(!mobile && promiOpen) || undefined}>
      {!mobile ? <aside className="settings-split-nav" data-semantic-id="settings-nav">
        <h1 className="settings-split-title">Settings</h1>
        {searchField}
        <nav aria-label="Settings pages" className="settings-split-groups">
          {matched.map((item) => {
            const Icon = SETTINGS_GROUP_ICONS[item.id as SettingsGroupId];
            return <div key={item.id} className="settings-split-group" data-semantic-id="settings-nav-group">
              <h2><Icon aria-hidden="true" />{item.label}</h2>
              {item.pages.map((id) => <Link key={id} to={AppRoute.Settings} state search={settingsDestination(id)} className="settings-split-link"
                aria-current={id === view ? "page" : undefined} data-semantic-id="settings-nav-link">{SETTINGS_PAGES[id].label}</Link>)}
            </div>;
          })}
          {matched.length === 0 ? <p role="status" className="settings-split-empty">No matching settings.</p> : null}
        </nav>
      </aside> : null}
      <div className={mobile ? "automation-page-shell settings-workspace-shell" : "settings-split-content"} key={view ? `leaf:${view}` : group ? `group:${group.id}` : "overview"}>
        <WorkspacePageHeader title="Settings">
          {group ? <nav className="settings-workspace-path" aria-label="Settings breadcrumb" data-semantic-id="settings-breadcrumb">
            <Link to={AppRoute.Settings} state search={view ? { section: group.id } : {}}>{view ? group.label : "Settings"}</Link>
          </nav> : null}
        </WorkspacePageHeader>
        <header className="automation-page-header">
          <div>
            {!mobile && group ? <p className="settings-split-eyebrow">{group.label}</p> : null}
            {mobile ? (group ? <h1>{title}</h1> : null) : <h2 className="settings-split-heading">{title}</h2>}
            <p>{page?.description ?? (group ? group.pages.map((id) => SETTINGS_PAGES[id].label).join(" · ") : "Manage how Promi works for you.")}</p>
            {!mobile && page ? <p className="settings-split-scope">{page.scope}</p> : null}
          </div>
          <div className="settings-page-actions"><SettingsSaveStatus />{!mobile ? <CloseWorkspacePage title="Settings" /> : null}</div>
        </header>
        {view ? <SettingsLeaf view={view} {...props} /> : <>
          {!group ? searchField : null}
          <nav className="settings-workspace-options" aria-label={group ? `${group.label} options` : "Settings options"}>
            {group ? group.pages.map((id) => <SettingsOption key={id} label={SETTINGS_PAGES[id].label} description={SETTINGS_PAGES[id].description} search={settingsDestination(id)} />)
              : searching ? matched.flatMap((item) => item.pages.map((id) => <SettingsOption key={id} label={SETTINGS_PAGES[id].label}
                description={`${item.label} · ${SETTINGS_PAGES[id].description}`} search={settingsDestination(id)} />))
              : groups.map((item) => <SettingsOption key={item.id} label={item.label} description={item.pages.map((id) => SETTINGS_PAGES[id].label).join(" · ")} search={{ section: item.id }} />)}
          </nav>
          {!group && searching && matched.length === 0 ? <p role="status">No matching settings.</p> : null}
        </>}
      </div>
    </div>
    <SettingsRouteLeaveGuard />
  </main>;
}

function SettingsOption({ label, description, search }: { label: string; description: string; search: ReturnType<typeof settingsDestination> }) {
  return <Link to={AppRoute.Settings} state search={search} className="settings-workspace-option">
    <span><strong>{label}</strong><small>{description}</small></span><ChevronRight aria-hidden="true" />
  </Link>;
}

function SettingsLeaf({ view, ...props }: AppSettingsProps & { view: SettingsView }) {
  const content = useSettingsContent(props);
  const [subpageHost, setSubpageHost] = useState<HTMLDivElement | null>(null);
  return <section className="settings-panel settings-main settings-workspace-leaf" data-semantic-id="settings-content">
    <div className="settings-main-scroll" data-semantic-id={`settings-page-${view}`}>
      <div ref={setSubpageHost} className="settings-subpage-host" />
      <SettingsSubpageProvider host={subpageHost} page={SETTINGS_PAGES[view].label}>
        <div className="settings-main-column">{content[view]}</div>
      </SettingsSubpageProvider>
    </div>
  </section>;
}

/** Every Settings page's contents, keyed by page. Merged pages render their host page. */
function useSettingsContent({ onReloaded, theme, onThemeChange, onRestore, onDelete }: AppSettingsProps): Record<SettingsView, ReactNode> {
  const web = isWebAppEnvironment();
  const profile = <AboutYouSettings />;
  const appearance = <AppearanceSettings theme={theme} onThemeChange={onThemeChange} notifications={web ? <NotificationSetting /> : null} />;
  const archive = <ArchivedSettings onRestore={onRestore} onDelete={onDelete} />;
  const modelPreferences = <>
    <SettingsSection title="Quick switcher"><RankedModelSettings /></SettingsSection>
    <SettingsSection title="Conversation summaries"><CompactionModelSettings /></SettingsSection>
    <SettingsSection title="Policy judge"><SecurityJudgeSettings /></SettingsSection>
  </>;
  const security = <>
    <SettingsSection title="Command sandbox"><SandboxSettings /></SettingsSection>
    <SecurityPolicySettings />
  </>;
  const extras = <>
    {web ? <SettingsSection title="This device">
      <InstallSetting />
      <SettingsDisclosure title="Name, icon & login" summary="Customize how this address looks and installs"><PwaIdentitySetting /></SettingsDisclosure>
    </SettingsSection> : null}
    <SettingsSection title="Recovery"><PluginStylesSettings /></SettingsSection>
  </>;
  // Legacy destinations resolve to their host page through settingsDestination.
  const content: Record<SettingsView, ReactNode> = {
    general: profile,
    voice: <VoiceSettings />,
    dictation: <VoiceSettings />,
    "chat-experience": appearance,
    appearance,
    notifications: appearance,
    "chat-import": extras,
    "plugin-styles": extras,
    "app-identity": extras,
    installation: extras,
    "remote-access": web ? <>
      {window.location.protocol === "https:" ? <WebSignInSettings /> :
        <p>Open your Tailscale HTTPS address to set up passkeys. The CLI manages your local server password.</p>}
      <TailscaleSharingSettings />
    </> : <DesktopSharingSettings />,
    models: <ModelSettings />,
    "model-selector": modelPreferences,
    compaction: modelPreferences,
    "security-judge": modelPreferences,
    connections: <SettingsSection title="Connected services" action={<SettingsReloadButton header onReloaded={onReloaded} />}><ConnectionSettings /></SettingsSection>,
    plugins: <PluginSettings />,
    skills: <SkillSettings />,
    workspace: <WorkspaceSettings />,
    archived: archive,
    "archived-projects": archive,
    vault: <VaultSettings />,
    security,
    policies: security,
    maintenance: <LifecycleSettings onReloaded={onReloaded} />,
  };
  return content;
}
