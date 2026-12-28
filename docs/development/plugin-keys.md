# Plugin keys (developer notes)

Product rules and the SDK are in [plugin API keys](../../packages/core/product-docs/plugins/credentials.md).
This page is where they live in code.

Native plugins reach this through `packages/core/src/core/vault/plugin-credential-service.ts`:
the `promi.credentials.status` service and `host.credentialFetch` (SDK helpers `credentialStatus`
and `credentialFetch` in `@promi/runtime/plugins`) for any enabled plugin with an `apiKey`
secret-ref field and no host policy. Each Vault key carries `hosts` (exact or `*.` subdomain
patterns, `normalizeVaultKeyHost`/`vaultKeyHostAllowed` in protocol); the binding's `hosts` are the
endpoint host plus manifest `credentialHosts`, and its `auth` is the manifest's `credentialAuth`
(default `Authorization: Bearer`); requests can't choose a placement. `keyStatus` reports `missing-hosts` when the key
doesn't cover them. `PluginProxyHttp` (`plugin-proxy-http.ts`) is the streaming proxy: HTTPS on the
default port to hosts on both lists, manual redirects followed only to allowed hosts, the key in the declared header (with prefix)
or query parameter, which the plugin may not set, transport headers refused, and a
byte-level KMP echo check over the key's common encodings with a holdback of the longest needle.
Tool requests use only the saved selection and never open a dialog; each goes through
`NativePrivateAuthority.acquire`, one retained
operation per plugin and key placement per task. Settings approves a choice in
`domain.updatePlugin`: the selection must match the current binding, the update applies, and the
new binding is bound only if its endpoint and reference match. Voice keeps its own route policy.

Chat `settings.authorize_plugin` uses `system/product-tools/plugin-key-approval.ts` and the
`credential_select` interaction. Only the host derives the current consumer and declared hosts.
The response pins the selected entry UUID and revision, and must echo the displayed hosts. A
private form save is not approval. An unchanged reference binds without publication; otherwise
`updatePlugin` applies the selected reference before binding the exact resulting source. The
key-wide host additions and slot grant are one guarded `bindAll` commit. A stale approval can
leave a saved reference without a grant. Check local readiness; never retry approval silently.

## Background subscription reads

`core/vault/subscription-read.ts` opens a fresh, passive `apiKey` use for one poll. It captures the
actual loaded source and checks the current binding and every required host. There is no tool task,
interactive lease, service login or unlock renewal. Pass only `getJSON` to the source; keep the
handle in Core, call `assertCurrent()` immediately before accepting events or advancing the cursor,
and `dispose()` in `finally`. Cancellation, source retirement, lock, idle expiry or a named-key
revision invalidates the handle. Requests already dispatched cannot be recalled.

The proxy sends GET only, below the exact HTTPS endpoint treated as a directory, with manifest auth
and no redirects (even to other approved hosts). Use literal, nonempty path segments such as
`users/@me` with an optional query. No leading slash, dot segments or path escapes. Only bounded
JSON comes back (2 MiB decoded, 15 seconds per read), never headers, raw bytes or upstream errors.

A watch is not a key grant. After a restart, unlock Vault. A matching explicit approval can be
used again; if polling reports `approval-required`, review the plugin and destinations and choose
the key again in the private card or Settings. Never rebind by reference or widen host access.

## Persistent approval vs. live authority

- `credentialBinding().consumer` is the encrypted Vault binding identifier. Its versioned slot
  identifies the plugin, installation and field. Only host-bundled plugins use a logical root;
  external installations retain their real path. The consumer pins the verified inventory digest,
  applied settings, field declaration, canonical endpoint, hosts and key placement. Vault checks
  the reference and entry UUID and enforces host coverage on use. Replacing the value removes
  plugin approvals atomically. Old runtime-only approvals require one explicit reselection.
- `approvalContext` also includes the live source revision. Settings echoes it in the wire
  `consumer` field; chat approvals, private handles and passive reads check the live publication.
  Never persist this context as the grant or treat the durable identifier as a live lease.
  Runtime source proofs, task ownership, Vault lock and revision checks still apply.

## Files

- `packages/protocol/src/vault.ts`: host schema, `normalizeVaultKeyHost`, `vaultKeyHostAllowed`, `hosts` on key metadata.
- `packages/protocol/src/credential-config.ts`: `resolveCredentialField` returns the hosts a field needs.
- `packages/core/src/core/vault/store.ts`: `hosts` on entries and on `VaultBoundUse`.
- `packages/core/src/core/vault/plugin-private.ts`: `keyStatus`, `capture` with `proxy`.
- `packages/core/src/core/vault/plugin-proxy-http.ts`: the proxy and echo check.
- `packages/core/src/core/vault/plugin-credential-service.ts`: status service and `createPluginCredentialFetch`.
- `packages/core/src/core/system/plugins/manager/publication.ts`: `host.credentialFetch`.
- `packages/core/src/core/system/plugins/manager/state.ts`: `credentialConsumers` in plugin state for Settings.
- `apps/desktop/src/renderer/components/VaultReferenceInput.tsx` and `VaultMetadataFields.tsx`: the Settings UI.
- Tests: `packages/core/test/native-plugin-credential-service.test.ts`, `packages/protocol/src/vault.test.ts`.
