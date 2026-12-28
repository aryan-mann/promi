# Release verification

Follow the [verification rules and approval boundaries](verification.md) first. A passing development cycle is not release evidence.

## Source-preview candidate checks

The preview is source-first macOS/Linux through `pnpm start`; see [setup and human acceptance](../public-release.md). The previous six notice gaps have scoped dependency remedies and verified legal texts; the strict source gate passes. This does not replace exact-candidate tests, privacy review or platform acceptance. Do not retain obsolete six-gap blocker claims or infer an unrestricted release all-clear.

Freeze the integrated manifests, lockfile, patches and source before final checks. Record each command's result, revision and environment; results against a changing tree are provisional. Include focused Markdown/math/GFM/highlighting regressions after dependency replacement, the scoped proxy/dependency changes, lifecycle resources and bundled dictation. Ordinary HTTP(S) proxy agents remain on Pi AI's AWS Bedrock `NodeHttpHandler` path; only automatic Kerberos/Negotiate on that path is omitted. Other provider/undici proxy support and general authentication are unchanged.

The third-party collection's README owns its procedure and provenance limits:

```sh
node scripts/third-party-notices.mjs --integrity-only
node scripts/third-party-notices.mjs
```

The first checks hashes/review freshness without release clearance. The strict command rejects unresolved text, missing/altered assets and stale lockfile/patch review. Run neither as a substitute for legal acceptance of the exact dependency/source/asset inventory. Optional speech/model downloads and unlocked Python transitive dependencies have separate limits in `THIRD_PARTY_NOTICES/SPEECH.md`; do not download models to validate notices.

Required evidence remains distinct:

- Typecheck and focused/full deterministic suites on the frozen candidate.
- Strict notice and source/privacy review on that same candidate.
- Separately authorized real macOS and Linux source launches with synthetic data, actual sandbox prerequisites, browser login and persistence checks.
- Separate optional provider, dictation and local-voice acceptance, with explicit network/cost/download permission.

No actual macOS/Linux app launch or binary release is certified by this documentation work. Source targets and CI configuration are not an accepted platform matrix. Do not claim minimum-Node, Linux, Electron or browser acceptance from a test on another runtime/platform.

## Separate binary-release verification

Binary distribution is not a prerequisite for the source preview. Native builds, installer checks, exact-artifact inspection and launch acceptance remain separate authorization and evidence gates. Apple signing, notarization and DMG work are outside this preview scope.

Root `LICENSE` and `NOTICE` cover original Apache-2.0 code, not all third-party obligations. CLI assembly copies them and the third-party collection. Electron hooks also require its distribution's `LICENSE` and `LICENSES.chromium.html`. CLI/lifecycle/Electron inputs must contain required core resources, including dictation's extension, manifest and README. Fixture checks establish inputs, not an actual archive or app launch.

Focused non-launching package fixture check (macOS temporary-root example):

```sh
TMPDIR=/private/tmp pnpm exec vitest run packages/cli-runtime/test/package-assembly.test.ts
```

For an already authorized, trusted native archive, these inspect extraction, resources and safe launcher/dependency imports without starting the app:

```sh
node scripts/package-cli-assembly.mjs /absolute/path/to/promi-linux-x64.tar.gz
PROMI_PACKAGE_ARCHIVE=/absolute/path/to/promi-linux-x64.tar.gz \
  pnpm exec vitest --run packages/cli-runtime/test/package-assembly.test.ts
```

They execute trusted packaged dependency code, so do not use them to inspect arbitrary untrusted archives. Opt-in archive tests are skipped when `PROMI_PACKAGE_ARCHIVE` is absent; a skipped test is not artifact evidence.

CLI `RELEASE.json` records source commit, dirty state, lockfile hash, version, Pi version, Node requirement and native platform. Publication requires clean pushed source matching upstream main/tag and validates archive identity before upload or remote reuse. Version reuse for a different revision is forbidden. Installer checksums/metadata share the GitHub trust root: they are not independent publisher authentication or reproducible-build evidence. Binary rollback restores binaries, not profile data.

DMGs do not carry that identity file; the publisher refuses to certify/repair existing remote DMGs. Do not bypass the refusal or infer native acceptance from a fresh build. Offline installer/publication fixtures, checked-in CI, and package hooks prove neither publication nor effective GitHub security settings. Final publication requires separate owner approval and exact-byte evidence.

### Mac desktop updates

On a native Apple silicon or Intel Mac, an authorized local `pnpm package:mac` build produces an ad-hoc DMG in `apps/desktop/dist/`. Its ZIP and update feed stay under `dist/preview/`. Do not publish preview files. The app uses Electron’s embedded Node runtime, a self-contained preload and a separate production dependency tree for the core. Inspect both archives for local paths and verify the application signature after extraction.

The packager minifies the shell and skips source maps, type declarations, redundant SDK sources and other platforms’ sandbox binaries in the desktop copy. The regex checker uses its JavaScript worker. Run `node apps/desktop/scripts/verify-mac-update.mjs` after packaging to check the ZIP, regex safety checks and a local plugin across two core launches. The DMG uses ULMO compression before signing. The updater reads the ZIP independently.

For a release, set `CSC_NAME` to the Developer ID Application identity selector and `APPLE_KEYCHAIN_PROFILE` to the name of an existing notarytool profile on the trusted build Mac. Never put credentials in source or logs. After authorization, `pnpm --filter @promi/desktop package:mac --signed` signs and submits artifacts to Apple without publishing to GitHub. Check both the installed app and the ZIP against the same version. The release publisher requests this mode on macOS and includes the DMG, ZIP, checksums and architecture-specific Squirrel feed in GitHub Releases. Do not run it as a test. Use a new stable version for each source commit.

The packaged Mac menu checks public GitHub metadata without credentials. Automatic checks are opt-in. Only an intact Developer ID signed installation in Applications can download in place. The feed URL is pinned to the selected version and architecture. Squirrel validates the replacement signature. Check for a partial release, declined download, restart after download, and independent plugin source, data, preferences and approvals across two signed releases with a disposable account. A local preview cannot establish live update acceptance.

## Public-source CI and dependency review

On pull requests and pushes to `main`, **Verify source** checks the frozen install, notices, installer syntax, public docs and types on Ubuntu 22.04 with Node 24.19.0. It does not run the full suite or compile the browser automatically. This does not change the local [pre-push gate](verification.md).

For a full hosted check, choose **Actions → Verify source → Run workflow** on the intended ref. This repeats the checks on Ubuntu 22.04 and macOS 15 with Node 22.19.0 and 24.19.0, installs Linux sandbox prerequisites where needed, runs `pnpm test:full` and compiles the browser without launching it. Configuration is not evidence of a successful run or native-platform acceptance.

A separate pinned Gitleaks job scans reachable Git history with exact reviewed fixture fingerprints; it emits metadata, not source/secret excerpts. Dependency audit runs separately and blocks high/critical advisories and registry errors. Do not bypass either check to publish. Read [dependency security](../dependency-security.md), [contribution guidance](../../CONTRIBUTING.md) and the [open-source checklist](../open-source-checklist.md) for assessment and publication boundaries. Application dependency updates must include notice/lockfile review; automatic GitHub Actions update proposals do not merge themselves.
