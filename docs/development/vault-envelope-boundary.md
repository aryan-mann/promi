# Shared Vault envelope / native preparation

SOURCE/TEST UNDER VERIFICATION. Host-ingress flag remains unchanged. The build-time purity audit is refactored with an explicit source allowlist; no release acceptance is implied.

`packages/core/src/core/vault/envelope.ts` owns the complete public v1 ciphertext-envelope contract. It imports
only the existing pure `packages/core/src/core/vault/errors.ts`. It is application-maintained parsing code, not
a schema facade, SDK shim or a second native-ID classifier. It does not interpret or
authenticate ciphertext. The old Zod envelope schema is removed from production store
source, not left in parallel.

Consumers:

- `CredentialVault.initialize`, `refresh` and archived-source sealing use the shared text
  parser. `commit` and new archived-output sealing use its full value parser. Payload,
  key-capsule and user-input Zod schemas stay in the secret-taking store.
- Native admission imports the pure text parser directly. The primary v2 marker, exact
  vaultId equality, private-file/path checks and conversion/offline fences are unchanged.
- The store's existing `parseVaultEnvelope` export re-exports that same function; existing
  native recovery and test consumers therefore use the maintained implementation without
  changing `packages/core/src/core/models/storage.ts` or overlapping selected-data/prefs work.

The value parser accepts the same full field set, preserves strings/IDs/counters without
normalization and returns a fresh typed object. String bounds match the installed Zod 4.6.7 Unicode code-point contract, including lone surrogates. The first proposal's UTF-16 assumption failed the independent oracle and was corrected; the oracle remains unchanged.
UUID acceptance deliberately matches Zod 4.6.7's actual regex, including nil/max and its
end-anchor behavior, not the narrower canonical native-marker regex. Integer limits remain
0 through MAX_SAFE_INTEGER-1. Optional explicit undefined and strict enumerable-field
behavior are retained. Text parsing retains JSON.parse behavior and original
UNSUPPORTED_VERSION-before-schema-error precedence. Errors remain sanitized VaultErrors.
The publication caller selects only the existing error mapping: commit LIMIT_EXCEEDED;
archived-output schema failure IO (previously a ZodError sanitized by run); disk CORRUPT.
No caller can select a weaker validation contract.

## Preparation graph

The genuine preparation closure now reaches native-admission -> envelope -> errors, not
store -> protocol/Zod/codec/worker. An extracted build-time graph audit replaces the old
inline traversal; the same mandatory-entry guard invokes it. Exact repository-relative
source identities are allowlisted in `packages/core/native-preparation-graph.ts`. The
preparation entry and profile lock live in `packages/core/src/core/lifecycle/`, profile
paths in `packages/core/src/core/prompts/profile.ts`, and admission in
`packages/core/src/core/chats/admission.ts`.
No basename/glob exemptions or arbitrary other workspace-source escape remain. All
node_modules IDs still reject, including lookalikes. Static and literal dynamic emitted
imports/shared chunks are traversed. Externals narrow to node:fs/path/url/os and the
unchanged @promi/runtime/profile-lock leaf; arbitrary node: spellings, crypto, worker,
process-spawn, models, protocol and unexpected packages reject. This does not route any
new helper through the pre-existing profile-lock exception or claim to audit its internals.
Unresolvable/computed dynamic imports are not a supported preparation extension mechanism.

## Independent review and release

`packages/core/test/fixtures/original-vault-envelope.ts` freezes the original actual Zod schema and text
wrapper from the v54 candidate (same schema as v53). Keep it test-only and independent.
Equivalence tests compare success/output/error codes, every field's wrong types/missing
values, strict extras, version precedence, UUID version/variant/case/nil/max, safe-number
edges, all capsule limits, Unicode and generated pairwise mutations. Extend this corpus
with each newly discovered boundary; do not update the oracle to fit the parser. A Zod
upgrade that changes the oracle requires review rather than silently changing disk format.

Consumer tests exercise real default-owner status and real v2 admission with synthetic
opaque DATA; they do not decrypt or start the lazy worker. Graph tests compile genuine
preparation and inject retained static/dynamic contaminants, including real store/codec,
Zod, runtime-model externals, lookalike source IDs and shared-chunk composition. These are
build-boundary tests, not application or encryption acceptance evidence.

Parent review must first apply the minimal edits and new files, typecheck, run the new
focused suites plus the existing Vault/store/conversion/profile/graph suites, then run an
independently authorized core build and inspect its actual emitted preparation closure.
Existing parent-reported v54 passes are baseline evidence only: this proposal has not
been executed and does not inherit those results. A build success would close this
preparation dependency defect only, not certify hardware, power-loss safety, application
runtime build/workflows or cutover. Mandatory v2 same-contract admission, source gate,
coordinator and other release gates remain unchanged. No app/profile/account/network,
installation, crypto or process operation was performed to author this proposal.
