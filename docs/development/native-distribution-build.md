# Native distribution build boundary

Native declarations point to an entry inside the plugin root. See `packages/core/native-distribution-build.ts` for the reviewed core-owned inputs (Voice, Connections) and generic discovery of `packages/built-in-plugins`, and `apps/desktop/scripts/native-distribution-assets.mjs` for the shared required-file contract. Read the selected distribution's manifest and README for behavior.

Each native entry is compiled independently, with dynamic imports inlined where statically resolvable. Its implementation and generated maps/assets stay under its own consent-digested plugin root. Only Node builtins and `@promi/runtime` SDK exports remain external; the latter must share the host's command/brand WeakMaps.

The native distribution compiler audits module IDs and emitted external imports. Coding Agent and legacy core orchestration cannot enter a native entry graph. The existing core graph guard independently checks bootstrap/serve reachability, with a separate stricter profile-preparation graph. Core-only bootstrap sharing remains legitimate; plugins cannot import those unhashed shared core chunks.

One-shot builds clean dist; watch builds overwrite in place without deleting native roots. Watch inputs include actual source dependencies and resources. Nothing in build discovery reads or changes a profile, enables a plugin, grants code consent, starts an account operation or accepts a host-ingress release gate. Runtime discovery still requires explicit Reload; build watching is not plugin auto-activation.

Parent verification requires typecheck and focused emitted-graph/required-file tests, then authorized builds and the real native workflows. Packaging assertions are not feature-acceptance evidence. Do not launch the app or operate a real profile to check asset existence.
