---
name: scratch-browser-testing
description: Run a local Promi browser smoke test in headless Chromium with a fresh, disposable profile. Use for real clicks, uploads, Settings, connection flows, reload, and reconnect behavior that core E2E alone cannot verify.
---

# Scratch browser testing

Use the built Promi UI with a fresh core and headless Chromium. Click what a person would click and assert what they would see. This complements, not replaces, core E2E.

## Before starting

- Read the repo's [launch rules](../../../AGENTS.md) and [verification guide](../../../docs/development/verification.md). Run and repeat isolated local scenarios, including screenshots of synthetic states, **without asking first**. This does not cover installations, sign-in, external services or live instances.
- Choose the exact interaction and expected outcome. Use synthetic data and the scripted provider. Don't copy chats, queues, settings, grants, plugins, credentials, browser storage, or any production state into the fixture. For MCP/OAuth use a local synthetic service; a separate real-account test needs separate permission and a human-owned sign-in flow.
- Use an already available, trusted Playwright module (with `BrowserContext.routeWebSocket`) and a compatible Chromium executable. If either is missing, stop and ask before installing or downloading it. Don't add ad hoc dependencies to the shared checkout or launch with Chromium's sandbox disabled.

## Run

From the authorized checkout, build the core and browser assets with the pinned Node and pnpm. These commands are builds, not launches. Coordinate first if other work is using these output folders; use a permitted frozen verification checkout when necessary. Run on macOS with a short canonical temporary root if the default is too long (see the verification guide).

```sh
pnpm --filter @promi/core build
pnpm --filter @promi/desktop build:browser
node .agents/skills/scratch-browser-testing/scripts/run.mjs \
  /absolute/path/to/playwright/index.mjs /absolute/path/to/chromium \
  "$PWD/.agents/skills/scratch-browser-testing/scripts/inline-image.mjs"
```

The [runner](scripts/run.mjs) uses a clean child environment, temporary HOME/profile/workspace/registry, the real core and browser proxy, an ephemeral loopback port, and a new Chromium context. It removes the disposable profile at exit. The fixture bypasses browser-password login only for its ephemeral listener; it does not prove production login, supervisor lifecycle, Electron, or Tailscale. In Playwright mode, browser HTTP and WebSocket routing blocks destinations outside fixture origins; the optional [agent-browser mode](../agent-browser/SKILL.md) uses that tool's loopback hostname allowlist. In either mode, core `fetch` is restricted to numeric IPv4 loopback. These are process-local controls, **not** an OS network sandbox. Do not run untrusted scenarios or dependencies. Do not substitute `pnpm start`, `pnpm dev`, an existing browser session, or a live connection.

## Capture UI states

See [Visual testing](../../../docs/development/visual-testing.md) for an isolated build and the [Discord watch example](scripts/discord-watch.mjs). For Playwright only, append `--screenshots /absolute/existing/task/artifact/directory` to the run command. A fresh `screens-…` folder receives only explicit `await capture?.("01-chip")` calls, never an automatic dump. Use synthetic chat views only. `await createChat()` returns a new scratch chat ID. Use exact loopback route fixtures for visual states, not production flags or real grants. Label simulated results; do not claim integration coverage for intercepted calls.

## Write a scenario

Export `default { run, prepare? }` in a trusted `.mjs` file. See the [image example](scripts/inline-image.mjs), which uses the real picker and checks the thumbnail, viewer, retained draft and removal.

- `prepare({ paths, signal })` can write synthetic fixture data only under the scratch paths and return an async cleanup callback for anything it starts. It runs after the profile is opened, before the browser navigates. A fixture for testing Reload can write to `paths.workspaceDir/.mcp.json` here or during the scenario; don't enable it by writing approval files.
- `run({ page, origin, allowFixtureOrigin, faux, signal })` drives the browser. `allowFixtureOrigin` is only for an exact numeric-loopback test service this scenario owns. Use the built UI with role/name selectors and stable test IDs. Prefer waiting for visible outcomes over sleeps. Configure `faux` before sending anything that needs a model. Use browser interactions, not private API calls, for the behavior you're claiming to verify.
- For an MCP smoke test: start with empty Connections, stage a loopback `.mcp.json` entry, run `/reload`, observe the Off row, click its switch, and exercise the sign-in card with synthetic OAuth if applicable. For the slow-service case, hold one approved service's handshake and prove the composer clears and the new Off row appears **before** releasing it. An end-to-end workflow must check the resulting Connected row, not just that a dialog opened.
- Log only the step and safe outcome. Do not print network dumps, request or response headers, console transcripts, OAuth URLs/callbacks, tokens, or private profile data. Save a screenshot only if useful and safe (no sign-in screens), outside the disposable root under the approved task artifacts location. Close any fixture processes using the background-processes skill when relevant; never stop another owner's process.

Report which browser interactions actually passed, which didn't, and which weren't exercised. Building assets, checking the script, and testing the core are not browser evidence.
