# Model settings in the configuration registry

How model-related settings use the registry. Part of
[Configuration registry](configuration-registry.md).

## Progressive model tools

`self_config_read` supports:

1. `search` — compact matching definitions, without current values or schemas;
2. `describe` — one definition's current public value, revision, and operation schemas;
3. `read` — one selected read operation.

`self_config_update` accepts a stable outer envelope:

```json
{
  "config": "core.credential_routes",
  "operation": "create",
  "expectedRevision": 0,
  "input": {}
}
```

The outer `input` is intentionally unknown until the config and operation are selected. The registry
then strictly parses it with that operation's canonical schema. Models are instructed to search,
describe one relevant config, and pass the described revision before updating. Every model-requested
mutation goes through `InteractionBroker`; the model cannot approve its own change.

## Credential routes

`core.credential_routes` stores only environment-variable names and injection policy. It never stores
or returns values. A route allows one exact DNS host over TLS, an optional path-segment prefix, and one of:

- `Authorization: Bearer <credential>`;
- a validated named header;
- Basic authentication with a non-secret configured username.

The host resolves enabled route values only when dispatching a sandbox worker and sends them through
the worker's inherited private pipe, not argv, request/event IPC, or command environment. The worker
attaches a trusted TLS-only header mutator to Sandbox Runtime. Every request is matched against the
canonical destination host and normalized URL path after TLS termination; path matching requires an
exact segment boundary, and redirects are matched again. The
sandbox child receives no route placeholder or real value. Plaintext HTTP never invokes the mutator.

Sandbox Runtime 0.0.73 does not expose a trusted TLS header-mutation callback, so Promi carries a
small pinned patch that composes one after built-in sentinel substitution and passes the canonical
request path. The callback is attached only inside the trusted one-shot worker and is never accepted
from stored or sandbox-controlled configuration.

## Compaction model

`core.compaction` stores `{ model, thinking }`. An empty `model` with `inherit` effort (the
default) keeps Pi's own compaction with each chat's model; an empty `model` with an explicit effort
summarizes with the chat's model at that effort. Its `set` mutation and the Settings PATCH both reject a model
that `ModelSettings.isAllowed` does not know or that is disabled; that check reaches the registry
through the optional `ConfigRuntimeContext.modelEnabled`, which `serve.ts` attaches after model
settings load. The value is read at every compaction, so a change needs no reload effect.

`compaction-model.ts` is a built-in extension that handles `session_before_compact`. It calls Pi's
exported `compact()` with the chosen model and Pi's own preparation, so the prompt, summary format,
file lists, kept entry, token count and usage stay identical. Pi marks extension results
`fromHook` and ignores their file lists in the next preparation, so the extension tags its
`details` with `summaryModel` and adds its previous file lists back itself. It returns nothing,
letting Pi summarize with the chat's model, when the model is missing, disabled, virtual, not
signed in, fails, returns an empty summary, or exceeds two minutes, and it shows a warning notice.
A caller abort returns `{ cancel: true }`. Branch summaries
(`session_before_tree`) are out of scope: Promi's rewind and replay never request them, and the
rare extension navigation that does keeps using the chat's model.

## Ranked model selector

`core.model_selector` stores the opt-in toggle and ordered explicit model/effort pairs in the same
profile document. Settings uses its published config revision to reject stale whole-list writes;
open row editors remount when that revision changes. It has no runtime effects: changing presets must never select a chat model.
`ComposerModelSelector` alone uses this configuration; form-field pickers remain unchanged. Rank 1
maps to the right endpoint. Stale pairs stay stored and retain their stop positions, but are not
selectable. Custom/unavailable chat selections fall back to the existing picker.

The Chord `Chat.setModelEffort` command validates the target model and supported effort before
changing either. It holds the existing prompt reservation across Pi model selection and effort
application, rejects active work, and never sends a prompt. Chat selection stays in Pi’s transcript
and the existing chat metadata, not in global preset configuration.
