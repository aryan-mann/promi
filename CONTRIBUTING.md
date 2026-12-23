# Contributing to Promi

Promi is an early, single-user, local-first project. Start with the [source setup guide](docs/public-release.md) and [repository instructions](AGENTS.md). Discuss substantial features before implementing them; prefer small, independently reviewable changes. No response-time or long-term compatibility guarantee is implied.

## Development

Use the Node requirement and exact pnpm version in `package.json`, then `pnpm install --frozen-lockfile`. Do not repair dependencies in a checkout whose production supervisor is running. Use another checkout instead.

Humans may run `pnpm dev` for watched browser development; it uses a separate development profile. AI assistants must follow the explicit launch/build permission rules in AGENTS.md. Never test against someone's real profile or copy provider credentials into fixtures.

During development run `pnpm test` for local changes, or `pnpm test <paths>` for one edit. This includes typechecking for code but is not the full gate.

Before submitting:

```sh
pnpm typecheck
pnpm test:full
node scripts/third-party-notices.mjs
sh -n scripts/install.sh
node --test scripts/check-public-docs.test.mjs
node scripts/check-public-docs.mjs
```

On macOS, use `TMPDIR=/private/tmp pnpm test:full` for canonical, short temporary paths. Use the normal temporary directory on Linux. Read [verification](docs/development/verification.md) for scratch-core tests, optional checks and evidence limits. Include focused regressions for behavior changes. Explain anything not tested; do not disable failing checks to merge.

## Dependencies, notices and patches

Commit manifests and the frozen lockfile together. Review the exact changed package/version graph, supported Node versions, install scripts and security advisories. Preserve the exact Pi pins and maintained patches unless the corresponding integration has been reviewed.

Follow [third-party notice maintenance](THIRD_PARTY_NOTICES/README.md): retain upstream legal text unchanged, record its applicable version/provenance, and update the reviewed lockfile/patch hashes only after reviewing that delta. The strict notice gate must pass. Do not generate guessed attribution or copy another project's license.

Run `pnpm audit` for all severities and `pnpm audit --audit-level=high` for the blocking CI policy. An advisory is not proof of reachable exploitation; it still needs a documented fix or contextual assessment. Do not use audit-fix/blanket overrides or suppress advisories merely to get green. The current remaining assessment is in [dependency security](docs/dependency-security.md).

GitHub Actions dependencies are checksum-pinned and proposed for monthly Dependabot review. Application dependency updates are manual because their lockfile and notice review must travel together. Do not automatically merge either kind.

## Secrets and privacy

Never submit credentials, auth callbacks, profile databases, session transcripts, private screenshots or unredacted logs. Use clearly synthetic test data. Report suspected vulnerabilities through [SECURITY.md](SECURITY.md), not public issues.

CI runs Gitleaks 8.30.1 against reachable history, with default rules and no inline allow comments. `.gitleaksignore` contains exact historical commit/path/rule/line fingerprints from a contextual review of synthetic fixtures, UI identifiers and a vocabulary file checksum. It is not a whole-file exemption. Review any new finding before adding a fingerprint; real credentials must be revoked, not allowlisted. Rewriting or rebasing commits can require re-review of changed fingerprints.

Local equivalent, after installing the reviewed scanner:

```sh
gitleaks git . --config .github/gitleaks.toml --gitleaks-ignore-path .gitleaksignore --ignore-gitleaks-allow --redact=100 --log-opts='HEAD --full-history --diff-merges=first-parent --no-ext-diff --no-textconv'
```

This diff-history check is regression protection, not the entire pre-publication audit. Review the final source snapshot, historical blobs, generated payloads and personal/company references separately. See [maintainer checklist](docs/open-source-checklist.md).

## Reports and changes

For bugs, provide the source commit, OS/architecture, Node/pnpm versions, installation path and a minimal synthetic reproduction. Share only narrowly redacted diagnostics. Explain expected versus actual behavior and whether the issue reproduces on a clean profile.

For a change, explain scope, verification, user-visible compatibility changes, privacy/security implications and documentation updates. Keep unrelated formatting or feature work out. Contributions to first-party code are under the repository's Apache-2.0 license; third-party code keeps its original notices. Do not contribute code you lack permission to share.
