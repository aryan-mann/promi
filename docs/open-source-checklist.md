# Maintainer checklist: public source preview

Scope: a single-user source checkout on macOS/Linux, started locally with `pnpm start`. Native backend/browser archives are a later distribution path; Docker is optional, and Electron/DMGs/signing are not source-preview prerequisites.

This checklist is not permission to publish, change repository visibility, alter hosted security settings or start an application.

## Candidate checks

- [ ] Freeze a commit including the intended source, docs, lockfile and notices. Exclude unrelated dirty work; record commit/tree and tool/platform versions.
- [ ] Run the frozen install, full typecheck, standard unit/core E2E suite and strict `scripts/third-party-notices.mjs` gate. Inspect actual CI results, not just workflow files.
- [ ] Request **Actions → Verify source → Run workflow** for the release candidate and verify the full matrix, including browser compilation. Perform an explicitly approved isolated application launch on macOS and Linux; verify login, loopback bind, profile persistence and sandboxed tool behavior. Record untested architectures/browser combinations honestly.
- [ ] Review streaming Markdown/highlighting presentation after the parser replacement. Safe-output unit tests do not establish visual acceptance.
- [ ] Review all dependency advisories, including development/install-time dependencies. See the [current assessment](dependency-security.md).
- [ ] Re-run secret scans on final reachable history and source contents. Separately inspect personal/company references, images and any generated payload. A hostname is not automatically a credential; ownership/privacy decisions belong to the owner.
- [ ] Verify contributor/setup/security links and package prerequisites. Never advertise an unavailable installer/release or claim a platform test that did not run.
- [ ] Obtain owner approval for the exact source/history to publish, including historical hostname references. Do not rewrite history or publish private backup refs implicitly.

## Hosted repository settings — confirm manually

These are GitHub settings, not effects of committing this file:

- [ ] Confirm owner/collaborator access, reporting contact and release credentials are appropriate for the public project.
- [ ] Require the chosen CI checks and protect the default branch from unintended force pushes/deletion. Set bypass permissions deliberately.
- [ ] Use read-only workflow defaults; require approval for untrusted fork workflows as appropriate. Never give pull-request code publish credentials or use `pull_request_target` to execute it.
- [ ] Enable available secret scanning/push protection and private vulnerability reporting, or retain the private email in SECURITY.md. Check feature availability and cost before enabling anything paid.
- [ ] Approve the final push and visibility change explicitly. Publish only intended branches/tags, not all local refs or audit backups.
- [ ] After visibility changes, verify an anonymous clone and the documented source setup path from a clean environment.

## CI contract

`.github/workflows/verify.yml` checks notices, installer syntax, public documentation and types on Ubuntu with Node 24 for pull requests and pushes to `main`. Only a manual run adds the [full platform matrix](development/release-verification.md#public-source-ci-and-dependency-review), offline installer regressions, deterministic tests and browser compilation. The separate checksum-pinned Gitleaks job scans reachable history on both paths using exact reviewed fixture fingerprints and emits metadata only. Neither path launches the user-facing app or proves native-archive compatibility.

`.github/workflows/dependency-audit.yml` is a separate, blocking high/critical advisory check and weekly reminder. `.github/dependabot.yml` proposes monthly GitHub Actions updates without automatic merging. Once hosted runs succeed, select their actual check names in branch rules. Local verification is not evidence that GitHub has executed them.
