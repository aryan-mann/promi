# Renderer changes

Before writing or reviewing code under `apps/desktop/src/renderer/`, read
`.agents/skills/react-typescript-best-practices/SKILL.md` and the relevant rule files.
For routing and attachment ownership see `docs/navigation.md`.

## Open a chat from a cold tab

A URL must work after refresh, on another device and after the runtime has been evicted.
The core owns durable state, visibility, access checks and [transcript projection](promi://dev/transcripts.md).
Never parse session files, load plugins or reconstruct conversation trees in React.

1. Paint the frame immediately. If JavaScript startup is slow, supply an accurate HTML/CSS
   skeleton. Don't hide a request waterfall behind it.
2. Prioritize the URL's resource. For a direct chat, request the bounded read-only trajectory
   as soon as authenticated. Start independent metadata and live connection work concurrently.
3. Enable mutations only with the authoritative attachment. Replace the preview without
   clearing the transcript or losing scroll. Keep useful content visible while reconnecting.
   Only the newest navigation intent may publish, even when an earlier plugin starts slowly.
4. Defer secondary catalogues, settings and diagnostics. Measure paint, connection,
   first content, hydration and interaction separately using [local diagnostics](promi://dev/performance.md).
   Don't weaken validation, authentication or `no-store` to save time.

Use typed TanStack Router navigation. TanStack Query owns HTTP resources and mutations;
Socket.IO state invalidations prompt authenticated refetches. Keep live `ChatClient` and
`ChatSession` subscriptions separate. Chord replicates bounded core operations; don't add
a second streaming reducer, resend snapshots for every delta or replay writes on reconnect.
See `docs/message-queue.md` for uncertain delivery.

## Give each control one job

- Address the user, not the implementation. Prefer “Choose a model” to “No runtime
  configured.” Empty states offer a next step or stay quiet. Diagnostics may identify
  the failing component. Don't invent usage breakdowns that the runtime doesn't supply.
- Use Lucide icons, theme tokens and existing shadcn/Base UI controls. Update registry
  components with the shadcn CLI from `apps/desktop`. In `components/ui/`,
  `MessageScroller` owns scroll and anchors, `Message` and `Bubble` own rows, and
  `Marker` owns status. Keep transport out. Add stable `data-semantic-id` role names
  to meaningful containers, not every descendant or as a substitute for test selectors.
- Use `tool-presentation.ts` for activity labels. Prefer a tool's own `usage`, then
  the transcript's `usageHint`, then the registered description. `runtime/src/foundation.ts`
  installs Meta Harness on discovery and codemode. Its `intent` (a leading `// @intent:`
  in raw JavaScript) stays on the assistant call, not in execution arguments. Direct tools
  use the provider adapter in `core/models/tool-usage.ts` for unions, exact recovery proofs
  and inline display validation. Both paths use the same label reader. Never use hints as
  approval evidence. Keep original arguments and results available in details without
  rewriting the transcript. Command completion inserts
  text only; submission still uses normal admission.
- Register typed interaction views in `components/Interaction.tsx`. Return only the
  validated choice to the [host](promi://dev/host-boundaries.md). Never serialize a
  component function or accept arbitrary UI code. Show credential availability, not values.
  Don't expand preload beyond core connection discovery.

## Persistent chat UI

**No large sticky UI except during a Promi rebuild.** Only an active Promi rebuild may keep a progress card visible. Unpin it on success, failure or cancellation. Keep the confirmation and final result inline, not sticky.

For everything else on desktop and mobile, do not pin status cards, banners or panels to the transcript or composer. Show nothing by default. If ongoing activity needs a visible control, use at most one small `ComposerChip` per feature in the existing strip. Group related items behind a count. Open details and actions only on request, without pushing the conversation aside. Hide the chip when nothing remains.

**One composer chip row, always.** Use `ComposerChipStrip` in the conversation and Ask Promi. Draft-owned actions such as Picks join it through `ComposerDraftChips`, never a separate row above the input. Keep Options at the end and scroll the other chips horizontally instead of wrapping. An empty strip takes no space.

For example, three unexpired watches share one **3 watches** chip. Expired watches take no space. Pause lives in the popover and checks the owner and displayed revision.

## Decision cards

Keep requests for a decision inline, not sticky. Use `CardFaces` for optional technical details. Keep the question, consequences and approval controls on the front. The inactive face is inert. Do not place private fields on the back. Match asynchronous updates by host receipt, never by display name. A tool returning approval is not evidence that the change applied. A failed status read can be retried; an uncertain mutation cannot be replayed.

## Generated message context

Keep the person's own words readable as Markdown. When a UI adds structured context to a
message, prefer a complete, standalone `<promi:…>` block over generated prose, code fences or
raw IDs. Reuse a matching tag first. For a new kind, register a strict attribute schema, body
policy and renderer in `apps/desktop/src/renderer/components/XmlContent.tsx` (`xmlContentRegistry`).
See `promi:ui-reply` and its producer in `packages/core/src/core/system/product-tools/message-ui.ts`.
Escape interpolated data, validate structured bodies and keep them opaque to nested UI.
Leave unknown or invalid content inspectable; never infer a special block from ordinary prose.
Keep generated blocks out of slash-template arguments: argument parsing strips quotes and
normalizes whitespace. For a simple labeled prompt, reuse the existing `quick-message` format.

- Show supporting context as a small, inspectable label or count. Keep notes and sources
  reachable. Use a card when the content itself is the message. Avoid an empty bubble when
  there's no prose. `ChatContent` renders segments in place; placement outside a mixed user
  bubble belongs in `Message.tsx`, not the serializer. Register the optional `sent` projection on the XML
  entry for a chip; return no projection for invalid data. See `packages/protocol/src/sent-context.ts`
  for shared readers and `packages/protocol/src/message-preview.ts` for text-only labels.
- Check context alone, with text or images, and as a literal fenced example. Check queue,
  search and usage previews too: they need readable text labels, not raw XML or interactive
  cards. Preserve original content for the model, editing and replay.
- Markup never establishes authorship, permission or consent. Keep model handoffs, automation
  and notifications on their attributed host paths. Don't turn them into human messages.

## Keep presentation distinct from permission

Use `FolderPicker.tsx` across surfaces. Browsing names grants no access. Separate inherited
roots from removable chat-only grants. Core validates paths and revisions. Preserve drafts,
confirm deletes, protect top-level roots and never render truncated HTML or SVG as complete.
A canvas, image or review preview isn't model access.

Render HTML with a fresh single-use capability, never the app bearer or `srcDoc`.
Preserve the opaque sandbox, parent CSP and restrictions on network, devices, forms and
child frames. [Plugin surfaces](promi://dev/plugin-surfaces.md) have separate grants.
Discover contributions from metadata, not plugin names.

The host collects composer input. Insert and replace never send; sending, including
voice, requires revocable per-source approval and core revalidation. Keep playback and
interrupts in the host. Local speech download and synthesis require saved opt-in.
Electron permits single-device media only from the app main frame: an available audio
action for microphone, explicit confirmation per camera request, plus OS consent.
Never extend this to plugin frames.

Test a Promi invariant such as one visible copy of a turn after reconnect, not Chromium's
ability to click or retain input. Use a browser only when a lower layer can't prove the
behavior. Follow [Verification](promi://dev/verification.md) and obtain separate launch approval.

## Inline apps

Assistant prose is Markdown, not a message-component registry. A direct `promi_ui` call becomes an inline block only after a completed matching result carrying `details.presented === true` and validated input. Preserve the original call identity across streamed deltas. Discovery, errors and other calls retain the ordinary tool path. This does not change host-generated user context.

`RuntimeAppView` serves both chat and Canvas. The trusted UI receives a single-use document URL and, separately, optional tool authority. Only a MessagePort crosses the opaque frame boundary; never pass a connection, token, host component or general RPC handle. See [runtime apps](runtime-apps.md).
