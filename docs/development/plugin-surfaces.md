# Plugin surfaces

The parts of a plugin that show up in Promi's interface or run alongside it. Part of
[Developing and testing plugins](promi://dev/plugins.md).

## Linked chat surfaces

A `chatSurface` is an approved plugin page in place of a conversation, not another chat list. `promi.linkChat` in `system/plugins/services.ts` binds the verified native source to a resource through `SessionStore.linkSurface`. Only the provider and page are public; the channel gets the opaque reference from the host. `system/product-tools/domain.ts` checks binding, active source, archive status and per-view consent. Page capabilities are scripts and channels only. Use [the page contract](promi://plugins/pages.md) and the built-in Terminal package as the reference. Its browser assets are bundled in core's Vite build.

Keep linked chats on the normal metadata paths. Exclude them from Pi startup, attachment, transcript operations, project roles and empty-chat reuse. Verify with an isolated local terminal manager and a disposable program, never a private pane. Check typed input, stale-target rejection, archive revocation, and that reopening the link after restarting the core requires fresh access.

## Computer providers

Plugin host API 4 adds optional source-bound desktop adapters, independent human/agent grants and a host-owned computer canvas. It adds no real device driver or native setup. See [computer provider hooks](computer-providers.md) for the fixed backend/tool/host-service contract, transport limits, teardown and fake-provider workflow. Generic plugin pages keep their existing network/device isolation.

## Page permission and document boundary

Canvas pages declare an optional contribution `permissions` object: bounded `capabilities`
(`scripts`, `file.read`, `file.save`, `downloads`, `tools.call`), an optional `tools` name list
that limits `tools.call`, and a user-facing `reason`. Discovery rejects
unknown privileges; legacy pages request scripts/read/save but still require explicit page approval.
The host-owned canvas consent view supports Always allow, Allow once, and Deny. Settings
lists and revokes remembered page approvals independently from trusted extension activation.

`PluginPageAccess` owns private versioned approvals at `AppPaths.pluginPageApprovalsFile`, not
under model-visible `state/`. Approvals bind to a SHA-256 fingerprint of canonical plugin source,
manifest, contribution binding/permissions and exact HTML. Every document fetch and bridge operation
rechecks the currently enabled contribution's fingerprint. Changed/disabled/revoked pages cannot
reuse grants. Persistence is atomic and invalid/forward-version documents fail closed. Per-open
bridge authority is bounded, session-bound and expires; it is never placed in plugin HTML or its URL.

Plugin frames must use a single-use document capability URL, not `srcDoc`: `srcDoc` inherits the
app's strict `script-src 'self'` and cannot relax it with child meta CSP. Document responses have
an isolated CSP derived only from approved capabilities, plus a header-level opaque-origin sandbox
and device Permissions Policy. The parent app CSP remains unchanged. No same-origin, external code,
network, forms or popup privilege is supported. Host file reads/writes use the separate approved
bridge token and fixed bound path, retaining normal filesystem trust and revision checks.

`tools.call` pages receive a core-inserted `window.tools.call()` helper (after any doctype) that
only posts `promi:tools.call` to the parent. The renderer forwards it with the bridge token to
`POST /app/sessions/:id/plugin-pages/tools`; core rechecks the approval and `tools` list, then
`NativeProductDomain.callPluginPageTools()` checks the permission fingerprint and ordered tool calls.
The native dispatch checks source authority and tool policies. Page calls stay outside the model
transcript.

The real core lifecycle E2E workflow covers separate page approval, once-only and remembered grants,
single-use document/CSP responses without app credentials, scoped absent/read/save/conflict handling,
cross-chat refusal, revocation and reapproval after plugin updates. Pure store tests cover corrupt
approvals, expiry, source/capability changes, denial and least-privilege policies. A DOM-only game
harness does not establish browser CSP correctness; inspect the actual response boundary.

## Live page channels

A `channels` grant adds a manifest allowlist of named `receive` or `duplex` channels. Native factories
register handlers on their exact approved `NativePluginHost`. `PluginPageAccess`, the product domain,
and `NativePluginManager` bind each open to the live view grant, chat, declaration and loaded source.
Source retirement, page revocation and maintenance abort handlers; close and disconnect do not replay
frames. The host-side renderer bridges each approved frame via a dedicated `MessagePort`, without
giving it page tokens or changing its CSP. An authenticated `/plugin-page-channels` Socket.IO
namespace uses the existing engine path from a separate connection, not the chat-state invalidation
connection. Bounded binary frames are acknowledged only as the receiver advances its iterator.

The portable `examples/canvas-channels-plugin` provides duplex echo and a receive-only greeting.
The built-core `plugin-page-channels.e2e.test.ts` workflow turns it on through Settings, exercises
page approvals and the real authenticated namespace, and verifies direction, credit and teardown.
See the [page author contract](promi://plugins/pages.md#live-channels) for the API.

## Panel references

The optional [panel reference catalogue](promi://plugins/panels.md#references) is data, not a URL
handler or a composer action. Manifest discovery and the contributions response share
`pluginReferencesSchema` in protocol's `core/plugin-ui.ts`. `NativePluginManager.contributions()`
publishes references only from offered panels of bundled or explicitly enabled plugins, removing
all ambiguous schemes. No plugin receives the search or insertion request.

The composer and chat consume the same settings-revision canvas query. Markdown keeps the default
URL sanitizer; a blocked destination can only match an exact catalogue key. The preview uses text,
and its explicit Open uses the owning `plugin_panel` request, not a URI-provided path or tool.
Check `packages/core/test/fixtures/reference-panel` with the two `plugin-references.test.ts`
units (host discovery and renderer interaction); neither installs a plugin.

## Composer actions

`packages/core/src/core/system/plugins/manifest.ts` parses `composerAction` contributions.
`NativeProductDomain.runComposerAction()` in `packages/core/src/core/system/product-tools/domain.ts`
validates the request and checks the per-plugin send approval, then hands off to the native
composer workflow. Audio and file inputs use private temporary files under
`cache/composer-actions/`. Dispatch rechecks the active plugin source and the hidden tool's
parameter schema, keeping host-owned actions outside the model transcript.

The renderer owns the buttons and all input collection (`renderer/composer-actions/`), including
the speech gate and the in-page file picker. Electron grants the microphone only while
`coreHasAudioAction` sees an audio action. Test with a built-in composer action (none and
selection actions) and Voice's dictation in an isolated copy; drive recordings with Chromium's
`--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<16 kHz WAV>`.

## Voice mode and speech outputs

Voice is core (`packages/core/src/features/voice-mode/voice.ts`, settings `core.voice`, page
Settings → Voice). It keeps the owner id `voice-mode` for its `dictate` action and `voice` speech
output, so existing send approvals still apply, and plugins can't use that id. Dictation calls the
chosen service directly through the `voice:transcription` private credential slot: one exact
endpoint per service (Deepgram adds one exact `?model=…&language=…` query per language). Local
speech runs in the same owner. `packages/core/src/core/system/contributions/speech-output.ts`
bounds execution time and validates the returned WAV for Voice and for plugin voices alike.

The renderer side is `renderer/voice/`: `speech-text.ts` (sentence splitting and Markdown to
speech, pure), `speech-player.ts` (lookahead queue, gapless scheduling, fallback, stop; pure with
an injected sink), `speech-sinks.ts` (Web Audio and `speechSynthesis`), `voice-mode.ts` (status,
talk and interrupt decisions, `ReplyReader`), and `use-voice-mode.ts`, which wires them to the
composer recorder and the chat session. `components/VoiceMode.tsx` draws the toggle, the bar and the
approval dialog. Voice mode dispatches `promi-voice` window events (`sentence`, the player's
`synthesized`/`started`/`ended`/`fallback`/`stopped`, `talk`, `release`, `interrupt`, with
`performance.now()` times) for end-to-end checks; nothing listens in
normal use.

Test with a fake microphone (`--use-fake-device-for-media-stream
--use-file-for-fake-audio-capture=<16 kHz WAV>`) in an isolated profile; without speakers, assert on
the `promi-voice` events and the WAVs the speech route returns. The local voice needs a saved
`localVoice: true` before synthesis or download; until then voice mode shows the setup offer.
Focused coverage is `native-voice.test.ts` (routes, key slot, migration) and the built-core
`native-voice-physical-production.e2e.mjs`.

## MCP Apps

MCP Apps forward `tools/call` and `resources/read` through the authenticated core. Core ties each request to the originating chat, the presenting MCP connection and a live canvas view. The host passes no MCP client or bearer into the frame.

Tool visibility follows `_meta.ui.visibility`, which defaults to both model and app. App-only tools stay outside the chat's tool catalog. Resource reads are limited to the connection's admitted resource catalog and require resource exposure to be enabled. Calls run through the native tool pipeline with the chat's policies and approvals. Closing a view, retiring the chat or revoking the source aborts its outstanding calls.
