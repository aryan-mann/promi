# Canvas ownership and extension boundaries

Status: implemented; this document describes the current canvas rather than the earlier proposed
core-owned tab service.

Canvas is a non-blocking view beside or over a conversation. Opening a tab does not park model
work, disable the composer, or create another transcript.

## Owners

- `canvas/registry.tsx` maps validated requests to compiled views, stable tab IDs, titles, default
  tabs and pin eligibility. Built-in kinds are project, todo, file tree, file, review, plugin panel,
  and MCP App. Plugin implementations do not add branches for particular plugin IDs.
- `CanvasSession` owns one chat's open tab descriptors and selection. Recent chat descriptors are
  retained in a bounded, five-chat memory cache. A cached descriptor owns no frame, page grant or
  running process; returning to a chat constructs fresh views.
- `canvas-tab-layout.ts` owns device-local default-tab visibility, pinned descriptors and ordering.
  Closing a default tab closes it across chats on that device. Pinning a plugin panel repeats its
  launcher in each chat, where it binds to that chat's data; it does not share live authority.
- Core presents bounded resource descriptors through the activity resource. `PresentationDelivery`
  combines core `openedAt` with page-local delivery records so a presented item opens once and a
  closed tab does not reopen on navigation. Resource bodies are fetched separately.
- Text, Markdown and table editors own their unsaved drafts separately from disposable tab layout.
  Tab descriptors are not a durable workspace snapshot.

## Visibility and lifetime

A hidden tab is still open. Selecting another tab, collapsing the canvas, or dismissing its overlay
must not revoke an approved page, reset its form, or cancel its tool calls. Explicit tab removal,
chat navigation, a changed page identity, or switching a file away from its plugin viewer ends that
view. Overlay dismissal hides the view; an MCP App's explicit End app action ends its adapter session.

Views mount lazily on first selection. The registry defaults to suspending hidden effects through
React Activity. Embedded-capable file, todo, plugin-panel and MCP-App views retain their mounted
lifetime while hidden: their iframe and parent message bridge must remain alive together. File
polling is disabled when hidden, and native file-editor effects can suspend independently. Keeping
an embedded page open is not a promise that its JavaScript is paused.

`PageApproval` owns one plugin-page lifetime. Acquisition intentionally remains observable after
close so a late successful response can immediately release its grant. A newer open retires the
previous grant; each grant owns a cancellation signal for file and tool requests. Closing a grant
never removes a remembered approval. Consent revocation and changed source fingerprints remain
core-enforced on every bridge operation. The host never persists a bridge token in tab descriptors.

`ViewerFrame` owns the DOM/message bridge and uses that grant's cancellation signal. A view that
tries to navigate away is stopped and its grant is retired. Retiring a view aborts admitted client
requests; already-completed side effects are not rolled back.

## Existing plugin surfaces

Thread panels, sidebar entries and file viewers use the same isolated page bridge. Panel files are
resolved by the host; viewers bind to the human-selected file. Capabilities are `scripts`,
`file.read`, `file.save`, `downloads`, and `tools.call`, optionally limited to named tools.
Approval binds to the contribution and exact source fingerprint. Pages have no app bearer,
app-origin access or direct network permission. See [Plugins](development/plugins.md).

MCP Apps use their adapter's host page and bridge, with separate adapter session ownership.
Their current loopback host URL is accessible only from the Promi computer. This is not the
plugin-page transport and should not be merged merely because both render an iframe.

## Future process-backed views

A terminal is a process-backed resource, not just a new iframe. Before adding one, define core-owned
process lifetime, explicit input and resize authorization, bounded output and reconnect replay,
shutdown/cancellation, and whether closing the view detaches or terminates the process. Reuse the
existing tab registry and scoped host contracts when those semantics are decided; do not introduce
a second tab framework or infer process ownership from React mount state.
