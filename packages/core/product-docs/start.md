# Promi product guide

Promi is a local AI assistant available through browser, desktop, and command-line clients. Its exact capabilities depend on the tools, skills, plugins, policies, and trusted directories active in the current chat.

Use this as a lookup, not a checklist. If you already know the relevant guide, go straight to it; for an ordinary task, use the relevant tool or skill without reading this index.

| If the user asks to… | Start here |
| --- | --- |
| Connect an MCP URL or check a connection | [Connections](promi://connections.md); keep the exact endpoint and use host sign-in only. |
| Change a setting | Search `settings` with `kind: "search"`, then describe the matching resource for its live operations. See [Configuration](promi://configs.md) only if needed. |
| Reload, restart, or recover Promi | [Maintenance](promi://features/maintenance.md). |
| Change Promi's code or contribute a fix upstream | [Development](promi://dev/start.md) · [Prepare a pull request](promi://dev/contributing.md). |

Settings and the live tools show which capabilities are available and which approvals they require.

## Where to go

- [Event subscriptions](promi://subscriptions.md) — collect while a chat sleeps, inspect silent history or queue a review.

- [Inline displays](promi://ui.md) and [React apps](promi://apps.md) — choosing a surface, presets, components and permissions.

- [Chats](promi://features/chats.md) — Main Chat, regular, temporary, and automation-run contexts; links to the chat list, sub-threads, voice mode, commands and check-ins.
- [Getting to know the user](promi://onboarding.md) — the short first conversation in Main Chat and how it saves `user-info.md`.
- [Projects](promi://features/projects.md) — a coordinator chat, named threads, and file-backed planning.
- [Subagents](promi://subagents.md) — delegate bounded work with isolated workspaces and the smallest safe capability set.
- [Temporary tools](promi://temporary-tools.md) — start one reviewed local MCP server and grant narrow, request-scoped tools to subagents.
- [Files and output](promi://features/files-and-output.md) — trusted files, artifacts, inline UI, and canvas presentation.
- [Showing things in a reply](promi://ui.md) — choosing between Markdown, inline pages and images, forms, and the canvas, with working examples.
- [Local review discussions](promi://features/reviews.md) — branch-scoped threads shared with assistants through a dedicated local database.
- [Automations](promi://features/automations.md) — saved manual and scheduled work.
- [Settings](promi://features/settings.md) — grouped navigation with one focused page per topic, search and setting scopes.
- [Installable browser app](promi://features/pwa.md) — Per-address app names and generated icon colors, installation and update limits.
- [Plugins](promi://plugins/start.md) — discover and build skills, tools, commands, integrations, and interface additions.
- [Remote access](promi://features/remote-access.md) — private access from your own devices through Tailscale Serve, with owner filtering and login.
- [Data and privacy boundaries](promi://features/data-and-privacy.md) — local state, model providers, integrations, and protected credentials.
- For a named skill, read its `SKILL.md` before acting.
