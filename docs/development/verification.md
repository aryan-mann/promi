# Verifying Promi changes

Follow the repository's current `AGENTS.md`; it is authoritative when requirements change.

## Approval boundaries

For live profiles, do not run `pnpm dev`, `pnpm start`, `pnpm start:fresh`, Electron or another application launcher unless the user explicitly invites that launch for the specific step. Do not restart a live instance to verify a change. Human setup instructions in the README are not agent launch permission. `pnpm start` is not a harmless build check: first adoption installs dependencies, builds core/browser, runs scratch boot checks and starts the application.

Isolated test builds and launches in a temporary home and disposable profile are allowed under AGENTS.md. Stop only the test processes you start. Other desktop builds and live launches require explicit approval. Never use `pnpm release` as a check: it builds and publishes.

## Edit loop versus final gate

Use **one check per iteration**. From the repository root:

```sh
pnpm test packages/runtime/src/models.ts packages/core/test/native-models.test.ts
pnpm test --plan                  # preview all local changes without running
pnpm test                         # staged + unstaged + untracked, relative to HEAD
```

In a shared tree pass the complete paths for **this edit** (not just a test) to avoid picking up other work. For deleted or renamed paths use automatic discovery. The runner (`scripts/test-cycle.mjs`) combines affected behavior groups and directly changed tests. Shared, unrecognized, clean or exported trees fall back to broad development coverage. This is a heuristic, not proof of exhaustive impact: inspect `--plan` and add relevant test files explicitly when a change crosses boundaries. Plain public guide edits only check relative link targets; packaged guides still build. For code it runs workspace typecheck alongside the core build, then selected units alongside relevant scratch-core workflows. No desktop build or live launch. On macOS the runner uses `/private/tmp`.

The three-minute allowance is for an installed checkout. Timeout means **incomplete**, never green: investigate the bottleneck or focus the next check. Do not automatically rerun a 20-minute suite. Stress-tagged tests, the wall-clock scheduled wake and real supervisor rebuild/recovery stay in the full gate. For work on those guarantees, verify the relevant long cases separately in the background before claiming acceptance. `pnpm test:unit` and `pnpm test:e2e:core` still run their complete stages. Standalone `.e2e.mjs` scripts require an explicit Vitest wrapper or separate invocation; not all are part of the gate.

**Before pushing to main or releasing**, run `pnpm typecheck` and `pnpm test:full` on the exact clean candidate. CI runs the same comprehensive gate. Do not substitute an edit check, assume an earlier snapshot covers new edits, or repeat a passing gate for an identical candidate and environment. On macOS use `TMPDIR=/private/tmp` for canonical short paths. Respect narrower task permissions: when checks are prohibited, report them **not run**, never passed.

Use Node >=22.19.0 and the exact root `packageManager` pin (currently pnpm 12.17.0). Record actual versions. Do not repair a live checkout's dependencies without approval. Production supervisors still depend on checkout bootstrap packages; use an approved isolated installation with independent files for verification. Preserve `verifyDepsBeforeRun: false` so running scripts does not silently install into the checkout. An install/peer-layout failure needs dependency repair, not weakened or skipped tests.

The production-supervisor E2E makes real isolated application copies. Use focused tests when they answer the question; run the full lifecycle scenario only with room for multiple private installs. Its teardown closes the scratch supervisors before deleting their files, even if another cleanup step fails. A killed test worker can still leave `promi-supervisor-e2e-*` under the temporary root. Remove only confirmed inactive test directories, never live supervisor slots or profiles, and do not use a broad wildcard cleanup.

## Browser interaction checks

For a specifically authorized check that needs real clicks, uploads, Settings, or reconnect, read the repository skill at `.agents/skills/scratch-browser-testing/SKILL.md`. It drives the built UI in headless Chromium against a disposable profile and scripted provider. It is not permission to launch, download a browser, or use a real account.

## Core workflows and credential isolation

Core E2E tests keep the real service, Pi runtime, resource loader, plugins, tools, persistence and authenticated client in the path. Only the model provider should be replaced for deterministic inference. A captured callback, source assertion or collaborator-shaped mock is not an integration test.

The plain-Node probe opens no window, but starts the real core and can use inherited credentials. Build the core first and use only a scratch profile beneath `/tmp`:

```sh
pnpm --filter @promi/core build
PROMI_PROFILE_HOME="$(mktemp -d /tmp/promi-probe-XXXXXX)" \
  PROMI_MAIN_CHAT_GREETING=0 node apps/desktop/probe-core.mjs
```

Prompt arguments talk to Main Chat; `--chat <prompt>` creates a regular chat; `--reload` exercises reconciliation. Prompting requires an intentionally configured test provider or permission for live inference. Suppressing the greeting avoids that unsolicited first call, but is not complete credential isolation.

Deterministic fixtures must isolate HOME, profile and external plugin discovery and exclude host
provider credentials from the spawned environment. For compiled core workflows, see
`packages/core/test/native-platform-workflows.e2e.mjs` and its shared fixture
`packages/core/test/native-platform-built.fixture.mjs`. A scratch profile alone is neither
environment nor OS-account isolation. Construct temporary fixtures under `node:os.tmpdir()` and
never weaken scratch guards to accommodate incorrect fixture paths.

A plugin workflow should prove absence before reconciliation, discovery after it, actual capability execution, and preserved transcripts when existing runtimes rebind. The bundled default-off dictation workflow must prove fresh Settings discovery and compiled resource availability without manual installation, not merely mock its registration. Synthetic transcription transport does not verify a real service, microphone or recording upload.

### Offline plugin fixtures

`PI_OFFLINE=1` suppresses automatic catalogue/package resolution and updates; it does not prohibit
an explicit package install. The current Web search plugin is bundled and default-off; use its
compiled native distribution (`packages/core/dist/built-in-plugins/pi-web-search/`, built from
`packages/built-in-plugins/pi-web-search/`) in scratch workflows.
Do not install a historical `pi-web-search` package for the bundled-plugin tests. For any external
package a workflow deliberately uses, keep verified bytes and declared peers in its isolated fixture
tree rather than replacing the real loader or marking an absent source ready.

### Native OS fixture cohorts

An outer macOS Seatbelt can prevent a test from applying its real native sandbox or enumerating
fixture processes. Do not mock/disable those checks or count the resulting failures as passes.
Run ordinary fixtures with the chosen process-local network isolation; separately audit the exact
OS-dependent test inputs, scratch roots and closed/local network substitutes before choosing a
compatible native-OS boundary. Record that boundary honestly: an orchestrator outside an outer OS
sandbox is not itself OS network-sandboxed, even when its Bash operations use the actual sandbox.
Verify complete test coverage across both cohorts, unchanged assertions and exact input hashes;
never silently exclude the OS cases from the reported suite. This grants no live application launch,
account access, platform certification or general permission for external network requests.

## Release checks

See [Release verification](release-verification.md) for source candidates, binary artifacts, CI and dependency review.

## Documentation verification

Check relative links in source docs. Every `promi://` link must stay inside its declared read-only documentation root. The core build must copy `docs/development/**` to `product-docs/dev/**` so packaged instances expose the same `promi://dev/**` pages. Documentation-only work without build permission should report these as source checks, not a verified packaged tree.
