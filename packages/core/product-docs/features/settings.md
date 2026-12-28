# Settings

Open Settings from the utility bar or the mobile menu. **Close Settings** (×) returns to the chat, project or Automations page you came from, even after visiting multiple settings pages. From a direct link it opens the normal chat page. Unsaved edits still prompt before leaving. The navigation groups related pages by purpose. Select an inner page to see one focused topic; group headings are not long pages containing every control. On desktop, clicking a closed group expands it and selects its first available page. Opening another group animates the previous one closed. Clicking the open group collapses it without changing the current page; reopening starts at its first page. Reduced-motion preferences disable these animations.

- **General:** Profile (including Personalization), Appearance, and Dictation when available.
- **Appearance:** Theme and Plugin styles.
- **Models:** Providers & models, Model Selector, and Conversation summaries. See [model accounts](promi://configs/model-accounts.md) for private sign-in and subscription limits.
- **Extensions:** Connections when available, Plugins, and Skills.
- **Workspace:** Folders & access and archived chats and projects.
- **Credentials:** [Vault](promi://features/vault.md), with private named-key entry and supported credential-field references.
- **Security:** Command sandbox, Tool policies, and Policy judge.
- **App:** Name & icon, Install app, Notifications, and App & updates. Browser-only pages are absent in Electron.

**Personalization** in General → Profile holds notes about you and standing preferences for how Promi should work. Chats use them as defaults; a specific request in chat takes priority. Keep secrets out. See [Personalization](promi://configs/personalization.md) for assistant-proposed edits.

On a phone, choose a group and then a page, or search from the Settings overview. The top-left link returns to the parent group or overview. **Close Settings** stays available at the top right while you scroll. Switching pages or closing with unsaved changes asks whether to discard them or keep editing.

**Refresh all** in Providers & models or Model Selector checks all connected providers' online model lists immediately, bypassing the normal cache interval. Each provider also has its own **Refresh** button in Providers & models. Results distinguish updated, failed and skipped lists. Offline, unconnected and plugin-managed/static lists may be skipped; failed requests retain cached models. Refresh does not enable a provider/model, change the current model, alter ranked pairs or send inference. It may contact catalogue/provider endpoints and renew an existing login. New models may still need explicit enablement; existing chats import the refreshed catalogue when you choose a model, without requiring a plugin Reload.

In Providers & models, **Enabled only** is on by default. Turn it off to browse or connect disabled providers without searching. Search respects this toggle and matches provider or model names. Expanded providers show pages of models with previous and next controls below the list. Only the model rows scroll; the filter and page controls stay outside that scroll area. Changing a filter never changes which models are enabled. First-run connection setup starts with the toggle off so providers are discoverable before any are connected.

**Disable all** turns off every model across all pages of the expanded provider without disconnecting it. In **All**, **Enable all** turns them all on. Clear the search to see these actions. Newly disabled rows stay in place for individual changes until you reset the corresponding filter or leave the page.

On desktop, the scope below each page title explains whether it affects this device, the shared profile, this address or the running instance. Existing settings retain their original scope; reorganizing the menu does not change saved values or permissions. Chat-experience controls explain the shared chat overrides separately from device defaults.

In **Skills**, Promi’s bundled core skills are always on. Open **Edit** on a skill installed in your profile to change its main `SKILL.md`; reference files aren’t touched. Managed skills are view-only.

Plugin source chips and skill categories remain filters within their pages. Each plugin row has an On/Off switch and a **…** button. The button opens that plugin’s Configuration, Access, and Manage settings. Manage includes available version and removal actions for plugins you built; turning a plugin off is separate from removing it. See [configuration](promi://configs.md) for safe assistant-requested mutations, [PWA identity](promi://features/pwa.md) for app names/icons and [maintenance](promi://features/maintenance.md) before lifecycle actions.

Open **Settings** or go to `/settings`. Click the Promi orb in the header to toggle Main Chat on the right; on a phone it opens a sheet. Ask for a supported change and review the proposed update in chat; approved changes reflect in Settings as they save. Collaboration doesn’t send the current page or its values to the chat, bypass approval, or grant control over browser-only preferences or private sign-in.
