# Credentials Vault development

This is a host-owned encrypted store and an explicit private-consumer boundary, not a general
string interpolator. Product instructions: [Credentials Vault](promi://features/vault.md).

## Boundaries

- `packages/protocol/src/vault.ts`: non-secret names/references/metadata and dedicated private HTTP
  input schemas. A reference is one complete `{{key.path}}` token; no prefixes, operators or
  prototype segments. Ordinary text is never scanned or expanded.
- `packages/core/src/core/vault/store.ts`: one profile owner, encrypted UUID-backed entries/bindings,
  revisions, bounded unlocked sessions and enrollment leases. Parent retains the existing
  profile-wide single-writer lock. `withBoundValue` is an internal closure, never a transport tool.
- `codec.ts`, `crypto-worker.mjs`, `age-operations.mjs` in `packages/core/src/core/vault/`:
  age-encryption 0.3.1 standard format. A random
  X25519 identity encrypts the private payload; the recovery password scrypt-wraps a small identity
  capsule. Production uses age's default logN18 and rejects attacker-supplied work factors above18
  before deriving. KDF/crypto runs in a worker, not the conversation event loop.
- `packages/core/src/core/transport/routes/host.ts` dispatches authenticated private JSON routes
  to `packages/core/src/core/vault/http.ts`, with contract/generation
  fencing, bounded bodies, no-store responses, fixed errors and KDF admission limits. There is no
  read-value route. `/requests/:id` completes a live private input ticket, not a generic response.
- `system/product-tools/plugin-key-approval.ts`: `settings` → `authorize_plugin` presents the
  enabled plugin's declared `apiKey` access in `CredentialSelection`. Private setup, creation and
  unlock use the existing Vault forms. A host approval is bound to the displayed Vault ID, unlock
  epoch, selected UUID/revision and hosts. See [plugin keys](plugin-keys.md).
- `packages/core/src/core/vault/requests.ts`: interactive `settings` → `request_secret` accepts only key
  name/operation/purpose. Form values
  travel directly to private HTTP; the model sees saved/cancelled and a reference. No automation
  run gets this UI-dependent tool. A generic response cannot manufacture a successful private save.
- Renderer `Vault*`, `vault-query.ts`, `vault-private-action.ts`: leaf-owned metadata queries and
  ephemeral masked DOM input, not secret React state/mutation variables, draft persistence or
  browser storage. Settings invalidation refreshes Vault descendants across windows.

The browser front door validates actual TLS or local-loopback transport, exact Host/Origin, JSON
mutation content type and Fetch Metadata **before** proxy Origin rewriting. It never trusts
X-Forwarded-Proto as proof of TLS. Direct Core remains authenticated loopback; Electron's file
origin is supported there. Remote plaintext private entry is refused, not silently downgraded.

## File and lock semantics

`AppPaths.vaultFile` is `credentials.age.json` under the private profile root. The minimal public
JSON envelope holds version, vaultId, revision/epoch floor and encrypted capsules. Entry names,
values, descriptions, hint tags, stable UUIDs and bindings are encrypted. Non-secret selected references in ordinary plugin
configuration remain text. The Core canonicalizes the existing parent path; leaf/ancestor symlinks,
unsafe ownership/permissions, hardlinked/nonregular files, corruption, unsupported versions and
oversized input fail closed. No plaintext fallback or automatic credential migration exists.

POSIX writes use exclusive random0600 ciphertext temp files, file fsync, complete previous-byte
comparison, final epoch/signal guard, atomic rename and directory fsync. No await separates that
final guard from rename/publication. Status disk refreshes share the writer queue; lock revocation itself never waits behind it. Bulk I/O is asynchronous. Two owners in one process serialize
by path; cross-process ownership still belongs to the profile lock. This does not defend against
an actively compromised same-UID account or administrator, or prove power-loss recovery.

Metadata listing does not renew unlock. The renderer tracks noticed settings revisions instead of
polling Vault metadata on every unchanged revision sync, and re-reads an already in-flight snapshot
after a lock notice. Lock/expiry/close invalidates the runtime generation synchronously, so late unlock/crypto cannot
publish an unlocked session or start a new credential use. A request already sent cannot be
revoked retroactively. JavaScript strings cannot be physically zeroized. Epoch is a runtime guard
with a persisted floor, not an external anti-rollback trust anchor. Treat encrypted backups as
security-sensitive; complete-file rollback revocation is not claimed.

`bind` authorizes the current entry UUID, not name lookup. Replacing a value clears native plugin approvals in the same write; other consumers keep their rotation policy. See [plugin keys](plugin-keys.md) for restart and reapproval rules. Explicit reselection can atomically
replace a source-owned slot's prior grants. Deletion leaves a tombstone; recreating the spelling
cannot reconnect it. `unbind` is host-only and removes one source-owned slot prefix. There is no
HTTP/model-controlled arbitrary-consumer binding or generic resolver.

## Private plugin operation

API2 introduced `format:"secret-ref"`; API3 adds generic private check/select/request operations
and conditional `credentialTargets`. A field has an empty default and one fixed `credentialEndpoint`,
`credentialEndpointSetting`, or declared enum case map. Source identity comes from Pi's loader, not
caller-provided plugin IDs. A grant fingerprints package source, plugin, field metadata and canonical
exact HTTPS base endpoint. Hint matching uses name OR explicit entry tags, not authority. Config text
alone does not authorize use. Selection pins the displayed UUID/revision; Settings additionally sends
the published consumer/destination consistency context. Core rejects stale source/destination pages
before binding. Endpoint changes never create permission. Approved uses are separately revocable.

The maintained Pi1.4 patch exports typed `ExtensionRunnerCallbacks` and
`HostServiceInvocationContext`; its runner mints a unique invocation scope for exact current
registrations. Normal wrappers and hidden `runRegisteredTool` executions use it. A retained method,
forged registration, obsolete runner, abort, callback rebind or settled tool cannot keep authority.
The private callback bypasses model tools, hooks, shared events and transcripts. Promi installs it
on fresh/native frames and before reloaded session-start, revoking old services before reload.
All existing caller validation/exposure/policy duties remain outside this private SDK method.

Native plugins without a host policy use their key through the keyed proxy; see
[plugin keys](plugin-keys.md). Voice keeps its own route policy.

`packages/core/src/core/vault/plugin-private.ts` owns source-bound selection and private operations.
Readiness checks never renew unlock. Selection opens host-owned setup/unlock/choice UI; saving
an entry alone grants nothing. Core verifies the selected UUID/revision and unchanged source/destination;
only references may be saved to settings. Unattended runs cannot prompt. The request owner checks the
current source, field, reference and grant across awaits.
`packages/core/src/core/vault/plugin-json-http.ts` injects the policy's header/prefix privately,
requires the exact pinned URL and method, sends only `Accept`/`Content-Type` headers, blocks
redirects, accepts only JSON responses, bounds request/response/time, drops raw errors,
and withholds ordinary direct/JSON/URL/base64 credential reflections. It returns no response headers.
A final per-use revision/UUID fence withholds a response after revocation/reapproval or UUID ABA.
It conservatively invalidates old results after any private Vault mutation (including metadata edits),
without automatic retries. A late approval is fenced by invocation signal/source assertions at the
atomic ciphertext commit and before configuration publication. Dispatched effects cannot be undone. **The plugin receives response data, never the key.** This is not arbitrary DLP against a
malicious approved endpoint. The older `transcribe` namespace remains a transcription-only projection.

Core Voice has separate private slots for cloud transcription and installing VoxNexus. The
Hugging Face preset is metadata only. `core/vault/hugging-face.ts` binds a host-defined bundle to
exact revisioned GET destinations and holds the Vault grants across all files. Only the original
Hugging Face requests carry authorization. A single approved HTTPS storage redirect is fetched
without credentials. Neither signed URLs nor remote errors leave the transport. The Voice installer
checks all pinned digests before staging or loading the bounded bytes. Offline recognition never
opens the Vault. Do not enable binary responses or redirects on the generic JSON/SSE transport.

The SDK is a trusted same-Node capability, not a sandbox for malicious plugins. Node plugins can
already access process code/files. Never claim this isolates an actively malicious installed
plugin. Add new consumer operation adapters deliberately; do not smuggle keys through model-facing
MCP, literal API-key placeholders, context casts or global environment mutation.

## Native/passkey wrapping

The browser lazily uses age WebAuthn PRF under an explicit gesture. File-origin Electron is not a
WebAuthn relying party; it keeps password unlock rather than advertising an unusable passkey flow. Required user verification
protects PRF material. Password reauthentication prepares a short-lived identity lease; the browser
creates a credential, encrypts that identity, verifies a decrypt round trip, then commits the
capsule once. The carrier is bounded base64 UTF-8 JSON `{version:1,credential,ciphertext}` where the
ciphertext is base64 standard age FIDO2PRF data. The handle is public credential metadata, not a key.
The worker validates its framing; the server cannot prove an opaque PRF capsule is decryptable.
An identity unlock must decrypt/authenticate the actual vault payload and vaultId, not trust a
WebAuthn success flag. Recovery password remains independent. Address/browser/authenticator changes
may require it. No real Touch ID, Hello, Linux native prompt or hardware execution is certified by
the source tests. Windows private-file dispatch remains gated on native ACL/NTFS acceptance.

## Verification and packaging

Follow the [development and final gates](verification.md). Focused checks:

```sh
pnpm exec vitest run packages/core/test/vault-store.test.ts packages/core/test/native-private-authority.test.ts packages/protocol/src/vault.test.ts
```

For built scratch-core workflows, see `packages/core/test/native-vault-built.e2e.mjs` for Vault
conversion and reopen. Dictation's key slot is covered by `packages/core/test/native-voice.test.ts`.
Use disposable profiles and synthetic provider fixtures; never call a paid provider or read a
live profile. Isolated SDK tests are not substitutes for these workflows, and test codecs
are not encryption evidence. Native hardware/platform checks remain separate.

Core builds must place `crypto-worker.mjs` and `age-operations.mjs` beside emitted Core chunks.
Keep the worker URL nonliteral to avoid Vite library-mode data-URL inlining; relative worker helper
imports require real file assets. Both assets are in CLI inventories/import checks; age-encryption
must remain resolvable from the deployed worker. Do not package the fixture worker.
New crypto dependency versions and upstream LICENSE bytes are covered in THIRD_PARTY_NOTICES;
passing its gate is not a release SBOM, security audit or publication authorization.

## Model providers and HTTP connections

Explicit Vault selection supports distribution-native OpenAI Responses, Anthropic Messages,
OpenRouter's OpenAI-completions/Anthropic-messages routes, Mistral conversations and TypeSafe
classification through the finite plans in `packages/core/src/core/models/auth.ts`. It does not grant a provider ID,
compatible endpoint or extension registration native authority. Bound catalogues remain static.
`core.private_credentials` persists references only; approval binds the displayed source, complete
exact destination/header/method plan, entry UUID, Vault revision and selection context.

The maintained runtime policy is installed before authentication and inherited through the public
`ModelRuntime.createChild()` / `ModelRegistry.createChildRuntime()` seam used by subagents.
A logical operation retains its original authority through vendor retries, streamed callbacks,
default/configured compaction and final publication. Selected denial never falls back to the old
store. Native HTTP/SSE transport choices remain bounded; custom authentication/fetch/endpoint or
WebSocket overrides cannot acquire the private transport. See the host policy and compaction
integration in `packages/core/src/core/vault/private-authority.ts` and
`packages/core/src/core/chats/compaction-model.ts`.

The encrypted auto-lock setting defaults to five minutes. Metadata reads and service rotations never extend the deadline; interactive credential use can. The restart option has no timer. Manual lock also works after idle expiry. The private status exposes a count, not service credentials.

MCP OAuth shares the Vault file, age worker and serialized writer. The private `mcpOAuth` directory is separate from named keys. Each entry binds a service scope (name, resolved URL, definition and source) to a random ID and an independent age identity. The envelope exposes random IDs and ciphertext sizes/count only. Each service ciphertext authenticates the vault ID, service ID and scope inside. Older inline records migrate on write or successful authentication while unlocked. Older strict readers cannot open Vaults using these fields; back up before upgrade.

Only a live authenticated service may keep its own key and login in Core memory across idle expiry. It cannot open the general payload, enroll another service or extend the deadline while locked. Rotation replaces only that encrypted record under the source, signal, grant and previous-byte guards; it does not advance the named-key revision. Sign-out clears the login with an encrypted empty record. During a tool refresh or reconnect, `McpVaultStores` can hand the live grant to one replacement transport for the same approved service. The old transport loses access immediately. A separate source pin covers the gap; the replacement must match the original scope. Disable, source retirement, manual lock, replacement of the file, faults and shutdown revoke grants. A new owner must unlock again. No adapter cache, second credential file, or OS fallback.

MCP does not run the recursive Vault reflection scanner over tool catalogues or results. The host checks only for literal echoes of that service’s OAuth login (including common encoded forms) before publication or disk spill. Result shape and node count are not evidence of a leaked login.

Connections still blocks saved MCP API-key selectors before opening a transport. The selector and Vault entry remain on disk.

## Explicit limits and migration

Existing provider keys, OAuth/MCP stores and external password-manager values are not automatically
migrated or erased. Model-provider OAuth, unsupported providers/operations and arbitrary independently constructed
unbound runtimes do not gain Vault access: every embedding root must install the policy, then use
the child seam. Same-process extensions remain trusted code and can still use their own legacy
capabilities; this boundary is not a Node sandbox. There is no live 1Password integration here.
A named reference is never permission to retrieve arbitrary secrets.
