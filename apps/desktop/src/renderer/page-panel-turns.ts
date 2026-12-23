/** What one render of a page without a chat (Settings, Automations) shows on each side. */
export interface PagePanels {
  /** A page without a chat is open. */
  readonly page: boolean;
  readonly settingsOpen: boolean;
  /** Promi is open beside the page on the right. */
  readonly promiOpen: boolean;
  /** A peek is pinned open on the left. */
  readonly docked: boolean;
}

export type PagePanelTurn = "suspend-peek" | "close-promi" | "restore-peek";

/**
 * On pages without a chat, the pinned left peek and Promi on the right take turns: whichever opens
 * second closes the other. Settings brings its own navigation, so a pinned peek also steps aside when
 * Settings opens. A peek that stepped aside comes back pinned once you leave these pages.
 */
export function pagePanelTurn(before: PagePanels, now: PagePanels, peekSuspended: boolean): PagePanelTurn | undefined {
  if (!now.page) return before.page && peekSuspended && !now.docked ? "restore-peek" : undefined;
  if (!now.docked) return undefined;
  if (now.settingsOpen && !before.settingsOpen) return "suspend-peek";
  if (now.promiOpen && (!before.promiOpen || !before.page)) return "suspend-peek";
  if (now.promiOpen && !before.docked) return "close-promi";
  return undefined;
}
