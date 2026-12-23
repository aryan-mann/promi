# Configuration registry

Promi exposes product configuration as independently validated resources and discloses only the
resource a caller needs. A resource is either document-backed by `config.json` or delegated to an
existing authoritative owner. Presentation sections in Settings are separate from configuration
identity.

## Document-backed resources

`config.json` is one atomically replaced, mode-`0600` document:

```json
{
  "version": 4,
  "configs": {
    "core.sandbox": {
      "schemaVersion": 1,
      "revision": 2,
      "value": {
        "enabled": true,
        "passGithubToken": false
      }
    }
  }
}
```

The root schema checks entry envelopes. Definitions under `packages/core/src/core/config/entries/`
validate known values. Invalid entries fall back independently to safe defaults, except malformed
private credential selections, which block the file rather than restore legacy credentials.
Unknown entries survive untouched. Versions 1–3 migrate on load.

Each entry has an independent schema version and mutation revision. Schema versions select a
config-owned migration. A supplied revision must match at preparation, including the Model Selector
revision inside a patch. Commits refuse exhausted revisions. After approval the store compares the
captured revision and rechecks dependencies without rerunning preparation. New compaction and
subagent models must still be enabled and not disabled by the same batch. Existing references
can survive unrelated edits; selector pairs remain repairable.

## App updates and effects

`ProductConfigStore.update` validates the wire patch. Each definition's `appUpdate` maps its fields
to the same named mutation used by the catalogue. Only documents without generic mutations (model
and plugin preferences) can merge directly. That compatibility path does not select models, activate
plugins or grant credential access. A batch prepares fully before one durable replacement. The store
then refreshes cached sandbox credentials when requested and publishes the combined effects once;
existing invalidation listeners, including Bash cancellation, still receive every publication.
Effects are requirements, not evidence that a reload ran. The tool rejects unsupported effects
before asking for approval; it cannot silently turn a timezone change into initialization.

## One catalogue per settings call

`NativeProductConfigOwner` in `packages/core/src/core/system/product-tools/config-owner.ts` binds the
current caller's settings. `ProductConfigStore.catalogue` combines the visible document definitions
with delegated definitions in `ConfigCatalogue` (`core/config/registry.ts`). The catalogue is not a
second store. `toolAccess` explicitly selects internal, read-only or mutable documents. The catalogue
uses this same projection for discovery and dispatch. Trusted host operations may be broader.

The `settings` tool uses the same definitions for all four operations:

- `search` matches **all** query terms, case-insensitively, against each entry's own key, title,
  description and keywords. It returns metadata and operation names, not values or schemas. Folder
  access can match both chat grants and subagent presets; unrelated settings do not inherit its
  aliases. Searching does not open a conversation agent or read the user's notes.
- `describe` returns one revision, the validated public `get` result and operation schemas.
- `read` executes a named read against the selected snapshot. Inputs and outputs are checked with
  the definition's Zod schemas. A plugin's configuration fields come from its manifest and are
  validated by its owner, not a parallel host list.
- `update` selects a named mutation, checks the supplied revision when present, validates the input
  and prepares a change without writing. Unknown keys, unregistered operations and unsupported
  effects fail before confirmation. Only exact visible keys resolve; a failed lookup never falls
  through to a private document.

`NativeProductApprovalPlans` obtains and consumes a single-use receipt for
that exact confirmation object and call. Even a no-op plan needs approval. The original caller is
revalidated after waits; a revision is a comparison token, **not** an authority grant. Document
commits compare the captured entry revision before durable replacement. Delegated plans retain the
owner's own checks, including at deferred publication. A pending result is not proof of application.

## Scope and storage

- `core.personalization` is an internal document entry. Only a Main Chat principal on the profile
  row gets its delegated public projection. `get` reads the notes and content revision; `replace`
  confirms the complete proposed text and uses the existing `updateUserInfo` content check. Other
  chats receiving the notes in their prompt does not grant settings access.
- Regular chat rows receive `chat.model`, `chat.thinking` and `chat.trusted_directories`. Each is
  bound to the invoking chat, never a model-supplied target ID. Model and effort use the native
  selection owner. Access changes recheck the chat grants and canonical preview, not just the
  requested paths. Global roots and tooling are context, not editable through this operation.
  Title, description, tags and archive state are organization operations, not settings.
- `core.security` delegates to the policy store. Judge changes and Safety checks restoration wait
  for the original reply to complete and use the approved policy revision. `core.sandbox` remains
  internal. See [Security](security.md).
- Each Settings-visible plugin contributes `plugin.<id>` with only the applicable operations.
  The settings owner checks the plugin projection both after approval and in the queued operation;
  the plugin manager owns application. No generic document mutation can update `core.plugins`.
- Credential-route reads expose policy and availability, not secrets. Generic model writes to
  credential documents are not offered. Private credential selections and provider sign-in stay
  outside the catalogue; `request_secret` uses the separate Vault flow.

For storage details on model selection, compaction and routes, see
[Model settings](configuration-registry-models.md). Use the live catalogue for tool names and scope.

## Product documentation discovery

Stable explanatory guidance is bundled under a dedicated read-only Markdown root and exposed through
the existing `read` tool as `promi://` paths. `promi://start.md` is the compact entry point. The
resolver accepts only canonical lowercase Markdown paths, rejects traversal, encoding, query,
fragment, and symlink escapes, and never maps the scheme to the installation's general filesystem or
repository documentation. Other filesystem tools and sandboxed Bash do not resolve the virtual
scheme.

Product pages explain concepts and link back to live tool discovery. They do not duplicate operation
schemas or authorize actions. `settings` search and describe remain authoritative for the
current resource catalogue, values, revisions, and schemas. Selected catalog descriptions include a
focused `promi://configs/*.md` guide URI so a model can move from live discovery to bounded context.
The core build copies `packages/core/product-docs/` into `dist/product-docs/` and mounts
`docs/development/` beneath `dist/product-docs/dev/`; packaged CLI and desktop distributions receive
those same dedicated read-only trees through the core distribution.

## Adding a config

1. Choose the existing authoritative owner. For document data add a definition in `core/config/entries/`,
   register it in `entries/index.ts`, and supply defaults, schema, migration, `toolAccess` and any `appUpdate`.
2. For a delegated setting bind a `DelegatedConfig` in the scoped owner. Supply a public snapshot,
   a validated `get`, and only permitted operations. Do not add a second key switch for dispatch.
3. Keep secrets out of every value and confirmation. Capture the exact proposal and recheck the
   owner's revision at commit, including after any additional wait.
4. Check discovery, direct access, schema validation, stale approvals and effects. Focused coverage:
   `ownership-config.test.ts`, `settings-catalogue.test.ts`, `product-config.test.ts`, `private-credential-config.test.ts`,
   `native-product-approval-plans.test.ts` and `native-publication-tool-turn.test.ts` under `packages/core/test/`.

## Dictation

Dictation reads the current language and vocabulary for every recording, so no reload is needed.
The action's first language is used when its list omits the saved language.

`core.voice` stores Voice's own settings: `dictation`, the transcription `provider` (one of the
audited services in `VOICE_PROVIDERS`, empty until chosen, or a carried-over `custom` route with
its `endpoint`), `model`, and the local voice's `localVoice`, `voice` and `speed`. Its key is the
`voice:transcription` private credential slot, never part of the settings. Settings saved under
the retired Voice plugin are carried over once when the config loads.
