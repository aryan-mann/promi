# Supported platforms and runtimes

These are source/runtime targets and packaging capabilities, not a claim that each platform has a published or verified release. The immediate preview is a source checkout running `pnpm start` in a local browser; see [setup and acceptance](public-release.md). Native prebuilt backend + browser is the later mainstream target; Docker is optional and no Electron/DMG is required.

When an archive is released, it must be built from the reviewed source revision and lockfile and record them in `RELEASE.json` (see [app-contract.md](app-contract.md)).

## Platforms

| Platform | Archive (`promi start`, `start:bg`) | Background service | Desktop app |
| --- | --- | --- | --- |
| Linux x64 | `promi-linux-x64.tar.gz` | systemd user unit | Not packaged |
| Linux arm64 | `promi-linux-arm64.tar.gz` | systemd user unit | Not packaged |
| macOS arm64 (Apple silicon) | `promi-darwin-arm64.tar.gz` | launchd agent | DMG |
| macOS x64 (Intel) | `promi-darwin-x64.tar.gz` | launchd agent | DMG |

Windows is not supported: the installer, the release script and background mode refuse it. Each
archive is built on its own platform (`scripts/release.mjs` refuses cross-builds), and
`scripts/install.sh` refuses an archive whose `RELEASE.json` names another platform or architecture.

### Checking a Mac update

For an authorized preview, build on the target Mac with `pnpm package:mac`. See [release verification](development/release-verification.md#mac-desktop-updates) for the signing and publication steps. From the repository root, `node apps/desktop/scripts/verify-mac-update.mjs` checks the local preview ZIP against its feed, verifies the extracted app and tests a local plugin across two plain Node cores in a disposable profile. It opens no desktop window.

Pass a trusted update ZIP as the first argument and a trusted previous version’s extracted `Promi.app/Contents/Resources/core/dist` directory as the second to test a version change. The default uses the current checkout build as the starting point. This check executes code from both inputs. Only use artifacts you trust.

## Runtimes

| Component | Version | Notes |
| --- | --- | --- |
| Node.js | `>=22.19.0` (`engines.node`) | CI declares 22.19.0 and 24.19.0 jobs; inspect completed runs for evidence, not this table. Packaged startup needs no TypeScript loader. The profile database uses Node's built-in `node:sqlite`. |
| pnpm (development) | `packageManager` in `package.json` | Only for source checkouts. |
| Pi Durable / Chord | 1.5.2, exact, in `@promi/runtime` | The native core uses this cohort. Other packages still pin Chord, Pi AI and Pi TUI 1.4.0. |
| pi-mcp-adapter | 7.0.0, exact | Unmodified upstream package. Adapter configuration uses `mcp-adapter.json`. |
| Electron (desktop app) | `45.2.1` in `apps/desktop/package.json` | The lockfile fixes the exact version. |
| Browser (web UI) | Current versions of Chromium-based browsers, Firefox and Safari | No older browsers are supported. Plugin pages and HTML previews need sandboxed iframes and Content Security Policy support. |

## Data versions

| Data | Current | Oldest Promi can upgrade | Newer than current |
| --- | --- | --- | --- |
| Profile database `promi.sqlite` | 28 | Every earlier version (0–27), after a private copy | Refused at startup |
| Profile `config.json` | 4 | Every earlier format | Refused at startup, file unchanged |
| Trusted directories file | 2 | Every earlier format | Refused when read, file unchanged |
| App contract (renderer ↔ core) | 3 | Not applicable | The renderer is told to refresh (`409 refresh_required`) |
| Plugin host API | 1, 2, 3 | Not applicable | A plugin needing a newer API is refused before it loads |

See [app-contract.md](app-contract.md) for upgrade, backup and restore rules and
[Plugin data](../packages/core/product-docs/plugins/building.md#plugin-data) for plugin data versions.
