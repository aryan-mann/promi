# Third-party notices

Promi's Apache-2.0 license does not replace third-party terms. `manifest.json` identifies
components, exact versions, source evidence and unchanged legal texts under `texts/`.
Text filenames are SHA-256 content addresses; identical texts are shared, not rewritten.
The collection is deliberately conservative, **not an exact release SBOM or legal sign-off**.
It covers the reviewed production-name inventory (including multiple installed versions),
selected bundled React/Tailwind dependencies, copied UI source, and the optional Python
speech entry point. It does not certify every native library or future platform artifact.

The collection also conservatively retains exact installed desktop build/dev tooling and
type-declaration notices. Inclusion of Tailwind/Vite plugins, electron-builder,
electron-vite, shadcn CLI and @types packages does not assert that they are deployed
runtime dependencies. Installed-root coverage is broader than an artifact runtime graph;
copied registry source, generated helpers and actual packaged payloads remain separate
review inputs.

## Meta Harness

The runtime bundles the tool-intent extension and label reader from the local
`@side-labs/meta-harness` 0.0.2 archive built from [Side Labs f600021](https://github.com/aryan-mann/side-labs/commit/f60002107dc3b843056b3c25954361b3545af7f9).
Its Pi and Chord peers resolve to the runtime's existing 1.5.2 cohort. The manifest
records the archive digest and the upstream README's [License section](texts/d2a278dad7e8c9899a7cc911d04eb56b02d8fb4cd1fb9e14470c6c31980ebd87.txt).
Side Labs reserves all rights. This local integration does not establish third-party
redistribution rights. Review permission before distributing Promi with this component.

## Provider artwork

The renderer bundles local SVGs from Lobe Icons 1.107.0 and Simple Icons 16.41.0.
[Artwork sources and license texts](../apps/desktop/src/renderer/public/assets/providers/LICENSE.txt)
ship with these assets. Provider names and marks belong to their respective owners.

## Source-preview dependency review

The six previously unresolved entries were removed from the candidate graph through scoped,
reviewed replacements—not by waiving the strict gate or guessing attribution:

| Previous component | Reviewed replacement and evidence |
| --- | --- |
| `@sugar-high/react`, `sugar-high` 2.4.0 | `highlight.js` 11.11.1, with its packaged BSD-3-Clause license. |
| `@tanstack/markdown` 0.0.13 | `react-markdown` 10.1.0, `remark-gfm` 4.0.1 and `remark-math` 6.0.0; exact transitive additions are recorded in the manifest with their legal texts. The math plugin's repository license is pinned to npm gitHead `d5d0660b150810a535bbb07eac6cc96a4510aa24`, whose `packages/remark-math/package.json` identifies 6.0.0. |
| `proxy-agent-negotiate` 1.1.0 | Scoped Pi AI overrides to `http-proxy-agent` 7.0.2 and `https-proxy-agent` 7.0.6 remove this optional helper and retain packaged MIT notices. Ordinary forward/CONNECT proxying remains; automatic Kerberos/Negotiate authentication on Pi's Bedrock agent path is intentionally not supported in this preview. |
| `react-easy-swipe` 0.0.21 | Scoped carousel override to 0.0.23, whose exact npm archive includes its full MIT LICENSE. |
| `react-remove-scroll-bar` 2.3.8 | Scoped override to 2.3.7. npm gitHead `29e9fcd1eecf7d3b77a767941c4a57fe461fc1e4` has identical source and package metadata to licensed commit `8ca9ba5ea52de03308fe8ced94f7b159a44d28ff`: the only changed path is the added LICENSE. Both identify 2.3.7. The 2.3.7 and 2.3.8 archives' runtime/type files are byte-identical; only package version and the compatible `react-style-singleton` dependency range differ. This is a verified source association, not a license copied from arbitrary current HEAD. |

Do not fill in guessed copyright holders or use a similarly named package's license. Missing
gitHead alone is not a licensing defect. The three AWS gaps were resolved at release tag
v3.1127.0 / commit
`8893344796b14a92844d9a08973bcdc2da89a3eb`, with exact versions checked in
`packages-internal/*/package.json`. The seven Pi/Chord packages were resolved through npm
provenance at `71023aec1546d6d677a65669c5665c0927ce0dd0`, with matching package versions.
Public npm provenance payloads provide version/source association evidence here; their signatures
were not independently validated, so this is not a supply-chain attestation verification claim.
`data-uri-to-buffer` 4.0.1 carries its complete MIT text in the pinned README's License section.
pkgr and standardwebhooks notices retain the npm gitHead associations previously reviewed.

## Native Durable 1.5.0 migration review

The native production Core deployment adds exact 1.5.0 entries for Chord, Pi AI,
Codemode, Durable, Schema and Telemetry, while retaining notices for independently
shipped older versions. Public npm provenance payloads for all six releases have
subjects matching their exact registry SHA512 and associate them with
`earendil-works/pi` tag `v1.5.0`, commit
`f9a26365568127461c47a07a37dcb42c140a3ac5`. Each package's name, version and MIT
metadata were checked at that fixed commit, whose original root LICENSE is retained
unchanged. The provenance signatures were **not independently verified**; this is
source/version association evidence, not an attestation-verification claim.
Pi Schema also retains its packaged `LICENSES/typebox-LICENSE` attribution.

`@silvia-odwyer/photon` 0.3.3 retains its exact packaged Apache-2.0 LICENSE.md,
including Silvia O'Dwyer's attribution and original line endings. This does not
independently enumerate its Rust/WASM transitive components. Actual native/platform
payload review is still required. No license label alone supplies that clearance.

The current manifest records the Pi Durable 1.5.2 cohort and MCP App bridge dependencies.
The Pi license references the pinned v1.5.2 source and per-package version evidence.
The MCP App bridge and its dependencies use legal text from the frozen install.
The installed MCP adapter uses the published 7.0.0 package with a [host OAuth storage patch](../patches/pi-mcp-adapter@7.0.0.patch). Its MIT notice is unchanged.

## Offline world map

Made with [Natural Earth](https://www.naturalearthdata.com/). The packaged README for
`world-atlas` 2.0.2 identifies `countries-110m.json` as TopoJSON derived from Natural
Earth 4.1.0 Admin 0 country boundaries at 1:110 million scale. Natural Earth makes
its [map data public domain](https://www.naturalearthdata.com/about/terms-of-use/).
The offline file has SHA-256 `2516c915867c7baf18ddec727aec46c315541a07cfb3d79a6559b05d5e94eee8`.
The [notice index](INDEX.md) retains Michael Bostock’s ISC license for `world-atlas`
and the full `d3-geo` license, including the GeographicLib notice.

## Copied UI source

The source-owned primitives under `apps/desktop/src/renderer/components/ui/` include adapted
shadcn/ui registry components. The MIT text from **shadcn-ui/ui**, not merely the installed
`@shadcn/react` package, is included. The repository's original import is Promi commit
`63cb57d` (Build the Promi desktop AI workspace); it did not record a registry revision.

The chat wrappers Message, Bubble, MessageScroller and Marker were compared directly with
`shadcn-ui/ui` revision `42f3bb63b46a69e52a24bd005cdc9ec15ba7a7b9`, under
`apps/v4/registry/bases/base/ui/{message,bubble,message-scroller,marker}.tsx`.
Their structure, exported components and implementations correspond, with product adaptations
including imports, styling and scroll details. This is a pinned comparison reference, **not a
fabricated original import revision**. Preserve this attribution for adapted copies. Exact
historical registry revision remains unrecorded; recover original import records if stronger
historical provenance is required. New registry imports should record URL, revision and local
adaptations here. The similarly named npm package alone does not establish copied-file rights.

Lucide's complete installed ISC/MIT attribution is retained. PDF.js's Apache text and nested
CMap, ICC, OpenJPEG/QCMS and Foxit/Liberation font notices are retained separately, even if a
particular build does not use all those assets. Retain required source headers through bundling.
KaTeX's installed license is included; inspect actual generated font/assets before release.

## December 2026 dependency refresh

The manifest retains earlier versions and adds the updated packages from the frozen
macOS arm64 install. Rolldown's native binding uses the license at its v1.5.1 tag.
The main package also supplies a third-party license file. The [dependency review](../docs/dependency-security.md)
explains the sandbox-runtime and node-gyp patches. Verify other native platforms separately.

## Patches and native binaries

`manifest.json` records versions and SHA-256 values of maintained patches under `patches/`
(Pi, Chord, Glide, OpenAI, Anthropic and TypeBox). These are Promi modifications;
original upstream notices remain applicable. The patch files are the source change record.
Re-review altered patch coverage, new copied code and any upstream NOTICE on updates.

npm metadata is not a native dependency inventory. For each frozen platform artifact, review
canvas/Skia, QuickJS/WASI, sandbox/native helpers and any
other linked or downloaded binaries, including licenses/notices and source-offer obligations.
An MIT label on an npm wrapper does not settle its linked subcomponents. The CLI uses the
user's Node installation; it does not bundle Node in the current packaging definition.

Electron builds separately retain the actual Electron distribution's `LICENSE` and
`LICENSES.chromium.html` under `third-party-electron/` in application resources. The npm
Electron installer shim's MIT text is not a substitute for Chromium, Node, V8, FFmpeg and
other subcomponent notices. Verify the built application's resources and any platform-specific
extra libraries; no DMG or archive was built as part of this source review.

## Optional local speech

See [SPEECH.md](SPEECH.md) for the exact model/voice download evidence and Python-runtime
limitations. The downloaded model and Python environment are **not bundled by these package
definitions**. Spoken replies remain enabled as designed; this notice work changes no runtime
behavior. Do not infer that runtime downloads are rights-free, or bundle them later without a
separate artifact-specific review.

## Updating and verifying

1. Reconcile a frozen install/lockfile and the intended platform payload. An installed-package
   inventory is only a starting point: include renderer-bundled dev dependencies, copied sources,
   fonts, wasm, native subcomponents and downloads. Do not use an unrelated live node_modules
   tree as frozen-install evidence; another installed version does not prove coverage.
2. For each new/changed version, copy upstream legal bytes unchanged into
   `texts/<sha256>.txt`; record the package-relative path or commit-pinned URL, version evidence
   and hash in `manifest.json`. Do not copy machine-local absolute paths or private audit state.
   Review LICENSE, NOTICE, COPYING, embedded README licenses and nested native/asset licenses.
   Remove an `unresolved` marker only after evidence supports it; retain all required notices.
3. Update the lockfile and patch hashes only after reviewing the corresponding dependency/source
   changes. Do not regenerate from every installed package and label that an exact release graph.
4. Run `node scripts/third-party-notices.mjs --integrity-only` to check the collection without
   claiming release readiness. Run `node scripts/third-party-notices.mjs` for the strict source
   gate: the current source inventory has no unresolved entries. CLI assembly and Electron hooks
   still use the strict gate; there is no packaging bypass flag. Passing it does not certify
   platform artifacts or authorize publication.
5. CLI validation also checks deployed npm package identities (including pnpm-store transitive
   packages) against exact manifest versions; Electron checks its deployed core dependencies.
   This does not enumerate code in renderer bundles, app.asar or native binaries.
   Before publication, compare every frozen CLI/DMG payload and bundle input graph against this
   collection, preserve native notices, check generated assets/fonts and record the reviewed
   platform/version/hash. Hash verification proves integrity, not rights or graph completeness.

This is a bounded engineering review, not legal advice, security certification or permission to
publish. Source changes and fixture tests are not evidence of a built or activated release.
