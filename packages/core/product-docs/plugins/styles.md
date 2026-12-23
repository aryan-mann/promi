# App-wide styles

A plugin can restyle Promi's main window with one CSS file: new accent colours, a different font, a
denser sidebar. This is different from the CSS inside a plugin's own pages, which only affects that
page.

## Declare it

```json
"extensions": {
  "com.promi": {
    "category": "Appearance",
    "stylesheet": "./com.promi/theme.css"
  }
}
```

`stylesheet` must name a `.css` file in the plugin's `com.promi/` folder. A
plugin with only `plugin.json` and the CSS file is a complete plugin. Prepare refuses the plugin
if the stylesheet is missing, outside the folder, larger than 256 KB, or breaks the rules below.

## Rules

Styles must never make network requests, so the file may not:

- use `@import` (put every rule in the one file);
- use `url(...)` for anything but a `data:` URL (inline small images and fonts as `data:` URLs);
- use `image-set()`, `src()`, `image()` or `cross-fade()`;
- use backslash escapes outside quoted strings (write the characters directly).

Promi loads the installed copy, never the source folder: change the CSS, prepare and activate
again. Styles load after Promi's own, in plugin-name order, and apply without a page refresh when
the plugin is activated, updated, rolled back, disabled or removed.

Built-in styles use named cascade layers (`theme`, `base`, `components`, `utilities`, `promi`,
`promi-layout`). Keep plugin rules unlayered: normal unlayered CSS outranks normal host rules,
without specificity contests or `!important`. Inline dimensions from resizable panels and explicit
`!important` rules are exceptions. Prefer tokens for appearance and the hooks below for components;
class names and DOM nesting remain implementation details.

## Theme tokens

Promi sets its tokens on `:root` for the dark theme and on `:root[data-theme="light"]` for the
light theme. `data-theme` is always `dark` or `light`. An unlayered plugin can override either
with a plain `:root` rule; use theme selectors when the two themes should differ:

```css
/* Both themes. */
:root[data-theme] { --radius: 6px; --font: "IBM Plex Sans", system-ui, sans-serif; }
/* One theme. */
:root[data-theme="dark"] { --accent: #5aa7ff; --accent-soft: rgba(90, 167, 255, 0.14); --ring: #5aa7ff; }
:root[data-theme="light"] { --accent: #256fb8; --accent-soft: rgba(37, 111, 184, 0.12); --ring: #256fb8; }
```

| Token | Used for | Dark | Light |
| --- | --- | --- | --- |
| `--bg` | Window background | `#0e1116` | `#f8f7f4` |
| `--bg-raised` | Cards, menus, the composer | `#151a21` | `#ffffff` |
| `--bg-sidebar` | Sidebar | `#0b0e13` | `#f0efeb` |
| `--border` | Normal borders and inputs | `#232a33` | `#cbc7bd` |
| `--border-soft` | Quiet separators | `#1b222b` | `#dcd7ce` |
| `--border-strong` | Emphasised borders | `#303945` | `#887863` |
| `--text` | Main text | `#e6e9ee` | `#292622` |
| `--text-dim` | Secondary text | `#98a2b0` | `#6d5f4f` |
| `--text-faint` | Hints and placeholders | `#67717f` | `#796b58` |
| `--accent` | Links, focus, highlights | `#f0803c` | `#602c35` |
| `--accent-soft` | Selected and hovered backgrounds | `rgba(240, 128, 60, 0.14)` | `#e9dcd1` |
| `--accent-contrast` | Text on accent backgrounds | `#ffffff` | `#ffffff` |
| `--primary` | Primary buttons | `#b94e16` | `#602c35` |
| `--ring` | Focus rings (defaults to `--accent` in dark) | `var(--accent)` | `var(--accent)` |
| `--danger` / `--danger-text` | Errors and destructive actions | `#f2555a` / `#f7a3a6` | `#c93f45` / `#ad343a` |
| `--success` / `--success-text` | Success states | `#4bb679` / `#8fdcb0` | `#278454` / `#267349` |
| `--warning` | Warnings | `#e3b341` | `#8a6100` |
| `--status-working` / `--status-attention` | Chat status dots | `#5aa7ff` / `#f26d4b` | `#256fb8` / `#c94f32` |
| `--thread-idle` / `--thread-running` / `--thread-attention` | Thread states in the sidebar | `#5aa7ff` / `#e8b83f` / `#f2555a` | `#2f74c0` / `#c99412` / `#cf3f45` |
| `--project-color-1` … `--project-color-6` | Project colours | | |
| `--code-bg` | Code blocks | `#0a0d12` | `#efede8` |
| `--tool-bg` | Tool call cards | `rgba(21, 26, 33, 0.6)` | `rgba(239, 237, 232, 0.72)` |
| `--radius` | Corner radius | `10px` | `10px` |
| `--font` / `--mono` | Text and code fonts | system UI / system monospace | same |

Component tokens (`--background`, `--card`, `--popover`, `--muted`, `--input` and similar) are
derived from these, so changing the tokens above is usually enough. In a Promi checkout,
`apps/desktop/src/renderer/styles.css` is the source of truth; read it when you need a token or
selector not listed here.

## Component appearance and state

Workspace appearance tokens also live at the root:

- `--radius-control`, `--radius-surface`, `--radius-composer`, `--radius-pill`: control, surface, composer and chip corners.
- `--space-unit`, `--workspace-gap`, `--workspace-control-size`, `--workspace-touch-size`: spacing and target sizes.
- `--surface-hover`, `--surface-selected`: hover and selected backgrounds.
- `--status-idle`, `--status-running`, `--status-waiting`, `--status-attention`: chat status colours.
- `--tooltip-bg`, `--tooltip-text`, `--tooltip-shadow`: rail labels.
- `--mobile-chat-surface`, `--mobile-chat-field`, `--mobile-chat-border`, `--mobile-chat-text`, `--mobile-chat-muted`, `--mobile-chat-radius`, `--mobile-chat-card-radius`, `--mobile-chat-hit-target`: mobile settings and composer.

The Promi (Main Chat) sidebar entry uses `--ask-promi-entry-height`, `--ask-promi-entry-radius` and the `--ask-promi-entry-idle`, `--ask-promi-entry-working`, `--ask-promi-entry-attention` border colours. Idle artwork is static; CSS must not add idle motion or hide approval controls.

Use `data-testid` to identify a group, then its state attributes rather than text or child positions:

| Hook | State / purpose |
| --- | --- |
| `workspace-shell` | `data-mobile="true\|false"`, `data-surface="chats\|conversation\|canvas"` |
| `utility-bar`, `chat-sidebar`, `chat-navigation-list` | Global navigation and chat groups |
| `sidebar-panel`, `sidebar-toggle` | `data-side="left\|right"`, `data-collapsed="true\|false"` |
| `chat-navigation-row` | `data-kind`, `data-selected`, `data-status="idle\|running\|waiting\|attention"` |
| `chat-navigation-row` | Also `data-snoozed="true\|false"` |
| `conversation`, `chat-header`, `chat-header-actions` | Conversation and its header |
| `ask-promi-navigation` | `data-status="idle\|working\|attention"`, `data-selected`, native `disabled` |
| `message-composer`, `composer-input`, `composer-context-strip` | Editor, text input and context actions |
| `message-composer` | `data-layout="desktop\|mobile"`, `data-settings-placement="composer\|header"` |
| `chat-settings-sheet`, `chat-settings-fields`, `chat-settings-actions` | Mobile-only chat menu |
| `dynamic-island` | Activity island in the persistent top bar; `data-open="true\|false"` |
| `ask-promi-panel`, `ask-promi-toggle` | Main Chat beside the page; `data-placement="column\|sheet"` |
| `persistent-composer`, `ask-promi-launcher` | Mobile footer host and the Promi launcher shown off a conversation |
| `canvas`, `canvas-tabs`, `canvas-rail` | Canvas groups |
| `canvas-tab`, `canvas-tab-panel`, `canvas-rail-action` | `data-kind` (canvas registry kind), `data-selected` |

These hooks are repeated component identifiers, not unique DOM IDs. Existing `data-semantic-id`
attributes remain available. Native disabled, expanded and selected accessibility attributes still
describe the actual controls; styling must not change their meaning.

```css
:root {
  --radius-control: 6px;
  --radius-composer: 16px;
  --surface-selected: color-mix(in srgb, var(--accent) 12%, var(--bg));
}

[data-testid="chat-navigation-row"][data-status="waiting"] {
  outline: 1px solid var(--status-waiting);
}
[data-testid="canvas-tab"][data-selected="true"] {
  background: var(--surface-selected);
}
```

## Safety

App-wide CSS is trusted appearance customisation, not a sandbox: it can hide buttons, warnings or
confirmations. Activation tells the user the plugin restyles the main window. If a style makes
Promi hard to use, the user can turn **Plugin styles** off in Settings → Plugins, or open Promi
with `?noPluginStyles=1` in the address (this keeps styles off in that browser until they are
turned back on). Tell the user both before asking them to activate a plugin with a stylesheet.

## Example

```text
ocean-theme/
  plugin.json
  com.promi/theme.css
```

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "ocean-theme",
  "version": "0.1.0",
  "description": "Blue accents for Promi.",
  "extensions": { "com.promi": { "category": "Appearance", "stylesheet": "./com.promi/theme.css" } }
}
```

Prepare and activate it like any plugin. Try both themes (Settings → Appearance) before reporting
that it works.
