import { Group, Panel } from "react-resizable-panels";
import { useCallback, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";

import { useMobileLayout } from "../use-mobile-layout.js";
import { useSettingsNavigation } from "./SettingsNavigation.js";
import { MobileComposerContext, MobileComposerHost } from "./MobileComposerWorkspace.js";
import { createSidebarGroup, Sidebar, SidebarGroupContext, toggleSidebar, useSidebarState, type SidebarHandle, type SidebarState } from "./Sidebar.js";
import { WorkspaceBackground } from "./ThemeBackdrop.js";
import { useWorkspaceNavigation, WorkspaceNavigationProvider } from "./WorkspaceNavigation.js";

const SIDEBAR_SIZES = { default: 288, collapsed: 0, collapseThreshold: 100, max: 420 };

interface SidebarLayoutProps {
  readonly utilityBar: ReactNode;
  readonly mobileMainComposer?: ReactNode;
  /** Ask Promi beside the page: a right-edge column on desktop, a sheet on mobile. */
  readonly assistant?: ReactNode;
  /** Content of the bar above the whole shell (the activity island). */
  readonly appBar?: ReactNode;
  readonly composerView?: "conversation" | "main";
  readonly centerDockedChat?: boolean;
  readonly sidebar: ReactNode;
  readonly sidebarRef?: Ref<SidebarHandle>;
  readonly children: ReactNode;
  readonly canvasAvailable: boolean;
  readonly onOpenConversation: () => void;
}

/** Mobile surface selection is local navigation, never a persisted desktop panel preference. */
export function SidebarLayout({ sidebarRef, canvasAvailable, onOpenConversation, ...props }: SidebarLayoutProps) {
  const leftSidebar = useRef<SidebarHandle>(null);
  const sidebarState = useSidebarState("promi-sidebar");
  const [sidebarGroup] = useState(createSidebarGroup);
  useImperativeHandle(sidebarRef, () => ({
    collapse: () => leftSidebar.current?.collapse(),
    expand: () => leftSidebar.current?.expand(),
    closeOnNavigation: () => leftSidebar.current?.closeOnNavigation(),
  }), []);
  const toggleChats = useCallback(() => toggleSidebar(leftSidebar.current, sidebarState.collapsed), [sidebarState.collapsed]);
  return <WorkspaceNavigationProvider toggleChats={toggleChats} chatsCollapsed={sidebarState.collapsed} canvasAvailable={canvasAvailable} onOpenConversation={onOpenConversation}>
    <SidebarGroupContext value={sidebarGroup}>
      <WorkspaceFrame {...props} sidebarRef={leftSidebar} sidebarState={sidebarState} />
    </SidebarGroupContext>
  </WorkspaceNavigationProvider>;
}

function WorkspaceFrame({ utilityBar, assistant, appBar, mobileMainComposer, composerView = "conversation", centerDockedChat, sidebar, sidebarRef, sidebarState, children }: Omit<SidebarLayoutProps, "canvasAvailable" | "onOpenConversation"> & { sidebarState: SidebarState }) {
  const mobile = useMobileLayout();
  const { surface } = useWorkspaceNavigation();
  const { settingsOpen } = useSettingsNavigation();
  const [composerHost, setComposerHost] = useState<HTMLDivElement | null>(null);
  const conversationVisible = surface === "conversation" && composerView === "conversation" && !settingsOpen;
  const content = (
    <div className="app" data-semantic-id="workspace-shell"
      data-testid="workspace-shell" data-mobile={mobile} data-surface={surface}
      data-center-docked-chat={centerDockedChat || undefined}>
      {appBar ? <div className="app-bar" data-semantic-id="app-bar">{appBar}</div> : null}
      <div className="app-body">
      {utilityBar}
      <Group className="app-panels" orientation="horizontal">
        {sidebar ? (
          <Sidebar ref={sidebarRef} id="sidebar" side="left" storageKey="promi-sidebar"
            sizes={SIDEBAR_SIZES} label="Chats" className="sidebar-panel" state={sidebarState} toggle={false}>
            {sidebar}
          </Sidebar>
        ) : null}
        <Panel id="conversation" minSize={mobile ? 0 : 320} className="chat-panel" data-flash="conversation">
          {children}
        </Panel>
      </Group>
      {assistant}
      {mobile ? <MobileComposerHost onHost={setComposerHost}>
        {!settingsOpen && !conversationVisible ? mobileMainComposer : null}
      </MobileComposerHost> : null}
      </div>
    </div>
  );
  return <MobileComposerContext value={{ host: composerHost, conversationVisible }}>
    <div className="app-shell">
      <WorkspaceBackground />
      {document.documentElement.dataset.electronTitlebar === "true" ?
        <div className="electron-title-strip" data-semantic-id="electron-title-strip" /> : null}
      {content}
    </div>
  </MobileComposerContext>;
}
