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
`proxyOnlyPolicy` refuses pinned JSON requests for these plugins. Requests use only the saved
selection and never open a dialog; each goes through `NativePrivateAuthority.acquire`, one retained
operation per plugin and key placement per task. Settings approves a choice in
`domain.updatePlugin`: the selection must match the current binding, the update applies, and the
new binding is bound only if its endpoint and reference match. Voice keeps its own route policy.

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
