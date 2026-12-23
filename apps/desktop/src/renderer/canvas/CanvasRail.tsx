import { Tooltip } from "@base-ui/react/tooltip";

import { Button } from "../components/ui/button.js";
import { defaultCanvasTabLauncher, launchableCanvasTabs, type CanvasTab, type LaunchableCanvasTab } from "./registry.js";

/** Registry-driven shortcuts: plugin panels participate through the same discovery as the tab picker. */
export function CanvasRail({ defaultTabs, activeTabId, extraLaunchers, onOpen }: {
  /** The default tabs this chat shows, in their tab-strip order. */
  defaultTabs: readonly CanvasTab[];
  activeTabId: string | undefined;
  extraLaunchers: readonly LaunchableCanvasTab[];
  onOpen(tab: CanvasTab): void;
}) {
  const launchers = [
    ...defaultTabs.flatMap((tab) => defaultCanvasTabLauncher(tab) ?? []),
    ...launchableCanvasTabs, ...extraLaunchers,
  ];
  return <Tooltip.Provider delay={250}>
    <nav className="canvas-rail" aria-label="Canvas shortcuts" data-testid="canvas-rail" data-semantic-id="canvas-rail">
      {launchers.map(({ label, icon: Icon, tab }) => <Tooltip.Root key={tab.id}>
        <Tooltip.Trigger render={<Button unstyled type="button" className="canvas-rail-action" />}
          data-testid="canvas-rail-action" data-kind={tab.request.kind} data-selected={activeTabId === tab.id} aria-label={label} onClick={() => onOpen(tab)}>
          <Icon aria-hidden="true" />
        </Tooltip.Trigger>
        <Tooltip.Portal><Tooltip.Positioner side="left" sideOffset={12}>
          <Tooltip.Popup className="workspace-tooltip" data-testid="canvas-rail-tooltip">{label}</Tooltip.Popup>
        </Tooltip.Positioner></Tooltip.Portal>
      </Tooltip.Root>)}
    </nav>
  </Tooltip.Provider>;
}
