# Dependency security review

On December 23, 2026, both `pnpm audit` and `pnpm audit --prod` reported **zero findings** for the updated lockfile. The [original audit](https://github.com/aryan-mann/promi/actions/runs/51440664896) reported 47 findings across 13 packages, including two critical and 30 high. The production subset had 21 findings. No advisory was ignored.

Run both commands again when preparing a release. Registry results change over time and do not cover separately installed plugins, downloaded models or Python environments.

## What changed

- Vite 8.4.4, Papa Parse 5.7.2, minimatch 11.0.13 and postcss-selector-parser 7.2.1 update the development server and parsers.
- The network stack now uses ws 8.23.3, engine.io 6.6.13, node-forge 1.4.5, hono 4.13.27 and @hono/node-server 2.1.13.
- The lockfile resolves cross-spawn 7.1.2 and semver 5.7.3, 6.3.2 and 7.8.6. The semver updates preserve each consumer's major version.
- The two changes below cover Zod and tar. The workspace still enforces a seven-day minimum release age and retains the Pi host patches.

## Patches to revisit on upgrades

**Sandbox validation.** To address [the Zod collection validation advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), both configuration and decider parsing in sandbox-runtime 0.0.83 use `zod/v4` from Zod 4.6.7. A version override alone would still load the v3 compatibility code. The patch uses upstream v3 declarations only for type information. Before dropping it, verify both runtime imports and run the Bash sandbox configuration and credential TLS tests.

**Archive handling.** Only app-builder-lib 26.18.1 and node-gyp 12.4.0 override tar to 8.1.9. A small node-gyp patch passes the download stream to the new extraction API after the checksum transform. When changing these pins, test a real header download and archive creation and extraction. Remove each override once its consumer supports a fixed version directly.

The earlier [deepmerge advisory](https://github.com/advisories/GHSA-gcqx-w48m-w2h4) was withdrawn. The shadcn tooling still depends on deepmerge.

## CI

The read-only dependency audit runs on main, relevant pull requests and weekly. It blocks high and critical findings and registry failures. Review low and moderate reports as well. The [notice check](../THIRD_PARTY_NOTICES/README.md) verifies a separate set of license texts and patch hashes.
