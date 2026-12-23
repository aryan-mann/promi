# Dependency security review

The source preview uses a frozen lockfile; a passing functional suite and notice gate do not establish that dependencies have no vulnerabilities. Re-run `pnpm audit` when preparing a candidate, and assess actual import paths and deployment boundaries.

## Latest audit at import

The [December 23, 2026 dependency audit](https://github.com/aryan-mann/promi/actions/runs/51440664896) reported **2 critical, 30 high, 12 moderate and 3 low** findings. The audit fails on high or critical findings. These registry reports need review and do not establish which paths are reachable in Promi. The earlier review below covers only part of the current findings.

## Earlier source review

The initial registry audit reported 131 advisories (including one critical and 52 high). Scoped dependency updates reduced that audit to **two reports: one high and one low**. Counts describe registry reports, not independently confirmed vulnerabilities in Promi, and can change as the registry changes.

The subsequent dependency refresh selects stable direct npm releases published no later than **2026-11-02 01:22:37 UTC**, one week before its frozen selection time. It updates sandbox-runtime to 0.0.81, shadcn to 4.23.0, Pi/Chord to 1.4.0, MCP adapter to 7.0.0 and the workspace toolchain. The lockfile's publication dates were checked separately; workspace pnpm settings enforce a strict seven-day minimum age for future resolution, including transitive packages. Existing frozen installs are not proof of release age by themselves. Optional downloaded model/Python environments and separately installed user plugins are outside this npm lockfile assessment.

Changes retain ordinary HTTP proxy behavior and the maintained Pi host/security patches, rebased on 1.4.0. Security fixes cover the HTTP/proxy stack, archive processing, parsers, sandbox TLS helper, renderer serialization, tooling and test runtime. Exact-version workspace overrides constrain transitive fixes; reviewed legal texts accompany the lockfile. KaTeX and minimatch move to the fixed release lines; Electron is updated even though the source-browser preview never launches it. Electron runtime acceptance is not implied by the dependency update.

## Findings tracked in the earlier review

- **Zod 3.25.76 — [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), high.** The advisory describes unbounded validation-issue allocation for oversized collections and gives a Zod 4 fixed version. Promi's Zod 4 instances are updated, but Zod 3 remains under sandbox-runtime 0.0.81. The updated shadcn CLI no longer brings in this Zod 3 path. Replacing all Zod 3 imports with Zod 4 is not a compatible patch. The relevant schema/input paths need a bounded reproduction and a reviewed upstream upgrade or maintained fix. The sandbox imports `zod/v3`. The previous review found its ZodArray implementation byte-identical in Zod 3.25.76 and Zod 4.6.7's v3 compatibility API, so merely changing that dependency version would hide the package warning without changing this code. Local configuration versus remotely supplied payload matters, but no complete non-reachability determination or risk acceptance is claimed here.
- **deepmerge 4.3.1 — [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4), low.** The registry reports no fixed version. It is reached through the shadcn development CLI, not the normal browser/core startup path. Do not feed untrusted generator input to that tool; review an upstream fix/replacement when available. This is documented, not hidden by an audit ignore.

The read-only dependency-audit workflow runs on main, relevant pull requests and weekly. It blocks high/critical findings and registry failures, including failures unrelated to the secret scan. There is no `continue-on-error`, automatic remediation or global advisory exemption. Low/moderate reports remain visible in the audit output and require review too.

Before a public preview, resolve the high and critical findings or obtain an explicit, documented owner decision after the affected-input analysis. Never describe this candidate as security-cleared merely because ordinary tests pass.
