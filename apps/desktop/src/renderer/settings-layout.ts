export interface SettingsPage {
  readonly label: string;
  readonly description: string;
  readonly scope: string;
  readonly keywords: string;
  readonly available?: "web" | "desktop";
}

/** One leaf is one focused page. Scope explains a setting; it does not organize navigation. */
export const SETTINGS_PAGES = {
  general: { label: "Profile", description: "Personalization and timezone.", scope: "Shared across devices", keywords: "instructions response style all chats personalization preferences profile user info name timezone time zone audio speech language vocabulary transcription about you" },
  "chat-experience": { label: "Chat experience", description: "Choose how conversations look.", scope: "Device defaults · chat overrides are shared", keywords: "main chat simple default display bubbles reasoning messages" },
  dictation: { label: "Dictation", description: "Your spoken language and words Promi should spell correctly.", scope: "Shared across devices", keywords: "voice microphone audio speech language vocabulary transcription" },
  voice: { label: "Voice", description: "Choose how Promi transcribes speech and reads replies.", scope: "Shared across devices", keywords: "dictation dictate microphone mic audio speech to text text to speech voxnexus hugging face huggingface download kokoro browser cloud engine transcription service provider cohere deepgram groq openai openrouter api key language vocabulary local voice spoken replies read aloud speed send right away" },
  appearance: { label: "Appearance", description: "Choose a theme, color mode and chat display.", scope: "This device", keywords: "theme appearance wallpaper background sign-in login aurora valley water lilies great wave night city cyberpunk afterglow neon stillwater ocean canopy forest rainfall rain glass city lights midnight reef ocean underwater fish manta coral auto light dark system color colour chat experience ask promi main chat simple default display bubbles reasoning messages plugin styles css stylesheet design recovery noPluginStyles" },
  "plugin-styles": { label: "Plugin styles", description: "Control whether plugins can restyle Promi's interface.", scope: "This device", keywords: "appearance theme css stylesheet design recovery noPluginStyles" },
  models: { label: "Providers & models", description: "Connect providers and choose which models appear in your pickers.", scope: "Shared across devices", keywords: "api keys authentication sign in openai anthropic openrouter enable visibility catalogue refresh" },
  "model-selector": { label: "Model preferences", description: "Rank models for the quick switcher and choose models for summaries and policy checks.", scope: "Shared across devices", keywords: "quick switcher favorites favourites ranked pairs thinking effort strongest weakest model roles compaction compact context memory summary judge classifier security policy evaluation" },
  compaction: { label: "Model roles", description: "Models used for conversation summaries and security checks.", scope: "Shared across devices", keywords: "compaction compact context memory summary thinking effort judge classifier security policy evaluation" },
  connections: { label: "Connections", description: "Sign into connected services and check their connection status.", scope: "Shared across devices", keywords: "mcp integrations authentication reconnect connected apps servers enable disable" },
  plugins: { label: "Plugins", description: "Manage installed capabilities and each plugin's configuration and access.", scope: "Shared across devices", keywords: "extensions integrations marketplace built by you optional core capabilities permissions" },
  skills: { label: "Skills", description: "Manage reusable instructions and workflows available to Promi.", scope: "Shared across devices", keywords: "user packages extras core instructions workflows skill files" },
  workspace: { label: "Folders", description: "See the shared workspace and choose additional folders Promi can access.", scope: "All chats · chat-specific grants stay separate", keywords: "files directories trusted read write permissions workspace paths" },
  "chat-import": { label: "Device & recovery", description: "Install Promi, customize this address, and recover from broken plugin styles.", scope: "Varies by setting", keywords: "other extras install app home screen standalone pwa identity logo accent hue name icon login background wallpaper plugin styles css recovery noPluginStyles" },
  archived: { label: "Archive", description: "Restore or permanently delete archived chats and projects.", scope: "Shared across devices", keywords: "archived chats projects archive restore history delete recover conversations" },
  "archived-projects": { label: "Archived projects", description: "Restore a project and return it to your project list.", scope: "Shared across devices", keywords: "archive restore history recover projects" },
  vault: { label: "Vault", description: "Save named keys and select them in credential fields.", scope: "Stored on this Promi server", keywords: "credentials secrets passwords api keys unlock keychain passkey touch id hardware recovery reference autocomplete hugging face huggingface token" },
  security: { label: "Sandbox & policies", description: "Limit what commands can reach and when tools need approval.", scope: "Shared across devices", keywords: "bash protection sandbox github credentials token terminal programs policies permissions rules ask deny allow json logic" },
  policies: { label: "Tool policies", description: "Choose when tool calls are allowed, blocked or need confirmation.", scope: "Shared defaults · chats can have overrides", keywords: "security permissions rules ask deny allow json logic test call judge classifier model policy evaluation" },
  "security-judge": { label: "Policy judge", description: "Choose the model that evaluates plain-language security rules.", scope: "Shared across devices", keywords: "judge classifier configuration security model policy evaluation" },
  "app-identity": { label: "This app", description: "Name, icon, installation, notifications and remote access.", scope: "This address", keywords: "pwa identity logo accent hue colour color branding installed name login background wallpaper image url install app home screen standalone iphone safari android notifications alerts background completion tailscale serve remote access sharing owner email private network", available: "web" },
  "remote-access": { label: "Sign-in & remote access", description: "Manage how you sign in from other devices.", scope: "This Promi instance", keywords: "tailscale serve sharing remote access owner port password private network login sign in passkey passkeys 1password" },
  installation: { label: "Install app", description: "Add Promi to this device for a standalone app window.", scope: "This device", keywords: "pwa install home screen standalone iphone safari android", available: "web" },
  notifications: { label: "Notifications", description: "Receive completion notifications while Promi is in the background.", scope: "This device", keywords: "response finished notification permission background completion alerts", available: "web" },
  maintenance: { label: "App & updates", description: "Reload resources, apply local changes or recover this running app.", scope: "This running instance", keywords: "reload resources restart rebuild rollback update logs diagnostics recovery restore version" },
} as const satisfies Record<string, SettingsPage>;

export type SettingsView = keyof typeof SETTINGS_PAGES;
export interface SettingsGroup {
  readonly id: string;
  readonly label: string;
  readonly pages: readonly SettingsView[];
}
export const SETTINGS_GROUPS = [
  { id: "general", label: "You", pages: ["general", "appearance"] },
  { id: "models", label: "Models", pages: ["models", "model-selector"] },
  { id: "extensions", label: "Capabilities", pages: ["plugins", "skills", "connections", "voice"] },
  { id: "security", label: "Access & safety", pages: ["workspace", "security", "vault"] },
  { id: "chats", label: "Chats", pages: ["archived"] },
  { id: "other", label: "This app", pages: ["remote-access", "chat-import", "maintenance"] },
] as const satisfies readonly SettingsGroup[];
export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

export interface SettingsAvailability {
  readonly web: boolean;
  readonly desktopSharing?: boolean;
}

export function availableSettingsGroups(availability: SettingsAvailability): SettingsGroup[] {
  return SETTINGS_GROUPS.map((group) => ({ ...group, pages: group.pages.filter((id) => {
    if (id === "remote-access") return availability.web || availability.desktopSharing === true;
    const page: SettingsPage = SETTINGS_PAGES[id];
    return !page.available || (page.available === "desktop" ? !availability.web && availability.desktopSharing === true : availability.web);
  }) })).filter((group) => group.pages.length > 0);
}

/** Parent names, leaf copy and control keywords all participate in multi-word search. */
export function searchSettingsGroups(groups: readonly SettingsGroup[], search: string): SettingsGroup[] {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...groups];
  return groups.map((group) => ({ ...group, pages: group.pages.filter((id) => {
    const page = SETTINGS_PAGES[id];
    const text = `${group.label} ${page.label} ${page.description} ${page.keywords}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  }) })).filter((group) => group.pages.length > 0);
}

/** Former standalone pages now shown as a section of a broader page. Deep links still land there. */
export const MERGED_SETTINGS_PAGES: Partial<Record<SettingsView, SettingsView>> = {
  "chat-experience": "appearance",
  notifications: "appearance",
  dictation: "voice",
  "archived-projects": "archived",
  compaction: "model-selector",
  "security-judge": "model-selector",
  policies: "security",
  "plugin-styles": "chat-import",
  "app-identity": "chat-import",
  installation: "chat-import",
};

export function availableSettingsView(requested: SettingsView, groups: readonly SettingsGroup[]): SettingsView {
  const target = MERGED_SETTINGS_PAGES[requested] ?? requested;
  return groups.some((group) => group.pages.includes(target)) ? target : "general";
}

/** Mobile shows the current section's pages, or every matching destination during search. */
export function mobileSettingsPages(groups: readonly SettingsGroup[], view: SettingsView, searching: boolean): readonly SettingsView[] {
  return searching ? groups.flatMap((group) => group.pages) : groups.find((group) => group.pages.includes(view))?.pages ?? [];
}

/** Only the selected page's group can be expanded outside search results. */
export interface SettingsSelection {
  readonly view: SettingsView;
  readonly expanded: boolean;
}

export function toggleSettingsGroup(current: SettingsSelection, availablePages: readonly SettingsView[]): SettingsSelection {
  const first = availablePages[0];
  if (!first) return current;
  if (availablePages.includes(current.view) && current.expanded) return { ...current, expanded: false };
  return { view: first, expanded: true };
}

/** URL state is the single source of truth for Settings navigation and browser history. */
export function settingsDestination(view?: SettingsView): { section?: string; view?: SettingsView } {
  if (!view) return {};
  const target = MERGED_SETTINGS_PAGES[view] ?? view;
  const group = SETTINGS_GROUPS.find(({ pages }) => (pages as readonly SettingsView[]).includes(target));
  return group ? { section: group.id, view: target } : {};
}

/** Desktop always shows a page: the requested one, else its section's first page, else the first page. */
export function settingsPageFor(groups: readonly SettingsGroup[], section?: string, view?: string): SettingsView | undefined {
  const requested = groups.flatMap((group) => group.pages).find((page) => page === view);
  return requested ?? groups.find(({ id }) => id === section)?.pages[0] ?? groups[0]?.pages[0];
}

export function settingsLocation(groups: readonly SettingsGroup[], section?: string, view?: string) {
  const group = groups.find(({ id }) => id === section);
  return { group, view: group?.pages.find((page) => page === view) };
}
