# Preview a UI state in a disposable profile

For “show me the busy, empty and failed states”, use the real renderer with synthetic data. No rebuild of the running app is needed. Start with a single named scenario, not a second permanent dev server.

## Keep a live test workspace open on Tailscale

Always use **Tailscale HTTPS** for the live demo, even on the host Mac. `pnpm demo` uses the same owner-only access checks as `pnpm dev:tailscale`. It does not fall back to localhost or change Tailscale Serve routes. The separate automated scratch checks below stay on loopback.

1. Connect the host and your browser device to Tailscale under the same account. The host needs a working Tailscale CLI and HTTPS certificates enabled.
2. From the checkout, run `pnpm demo`. Only this disposable demo uses Tailscale identity instead of a separate password. Any device on the owning account can access it. The default port is `55557`; set `PROMI_TAILSCALE_PORT` before launch if it is occupied.
3. Wait for the launcher to print `https://<machine>.<tailnet>.ts.net:55557/`. Open that HTTPS URL directly. If Tailscale or certificate setup fails, fix it before retrying.

Use **Start here · Demo**, explore **Coast weekend**, or send `table`, `list` or `code` in a chat. Replies are scripted; no model account is needed. This runs real Promi, not a security sandbox. Use synthetic data and don't connect personal accounts.

Leave the terminal running. Vite updates the renderer as you edit it; watched core changes restart the backend and reload the page. Chats and files survive both. Ctrl+C stops the server and removes this temporary profile. Run `pnpm demo` again to start fresh. Avoid a simultaneous dev watcher or build writing the same checkout's core output.

Keep renderer modules out of top-level API paths such as `/app/`. Vite serves source files by path before login; the browser host must protect those API paths even during development.

## Pick the evidence

| Question | Method | What the result means |
| --- | --- | --- |
| How does this look? | Intercept one scratch HTTP response with Playwright; use the actual component and normal layout. | **Simulated state** in a real renderer. Not evidence of account access or backend behavior. |
| Does the control work? | Drive the unmodified scratch UI with a scripted provider and fixture-owned loopback services. Verify a visible outcome after the click and after a refresh where relevant. | **Scratch workflow**. Name any substituted service. |
| Does my bot actually receive mentions? | Separately agree on the real channel, duration, filter and allowed effects. | **Live test**. A watch is never permission to post. |

## Prepare without disturbing the running app

Read the checkout's `.agents/skills/scratch-browser-testing/SKILL.md`. Follow [verification](verification.md) and the repo launch rules. Run isolated checks and retake screenshots as needed without asking. Keep fixtures on loopback with fresh local profiles and synthetic data. This does not include sign-in, real services or changes to a running instance.

Use a trusted installed Playwright module and its matching Chromium executable. Set `PW` and `CHROME` to their absolute paths. Check that Playwright has `BrowserContext.routeWebSocket`. Don't download a browser, weaken its sandbox or reuse a signed-in session. If either path is missing, ask before installing. An already prepared isolated build is fine if the source matches. Otherwise, from the repository root, in one shell:

```sh
set -eu
: "${PW:?absolute Playwright index.mjs}" "${CHROME:?absolute Chromium binary}" "${PROMI_ARTIFACTS_DIR:?task artifacts root}"
test -f "$PW" && test -x "$CHROME" || exit 1
OUT="$PROMI_ARTIFACTS_DIR/promi-visuals"
mkdir -p "$OUT"
WORK=$(mktemp -d /private/tmp/promi-visual.XXXXXXXX)  # macOS; use a short canonical temp root elsewhere
mkdir "$WORK/home" "$WORK/src"
# Review the file list first. Omit private/unrelated untracked files and deleted paths.
git ls-files -co --exclude-standard -z | rsync -a --from0 --files-from=- ./ "$WORK/src/"
cd "$WORK/src"
clean() { env -i HOME="$WORK/home" PATH="$PATH" TMPDIR="$(dirname "$WORK")" CI=1 LANG=en_US.UTF-8 ELECTRON_SKIP_BINARY_DOWNLOAD=1 "$@"; }
clean pnpm install --frozen-lockfile --package-import-method=clone-or-copy
clean pnpm --filter @promi/core build
clean pnpm --filter @promi/desktop build:browser
```

Use the pinned toolchain and trusted executable paths. Prefer a prepared local store for an offline install; a frozen install can still need packages. Follow the background-processes skill for builds. Never install into the running checkout or copy a live profile, credentials, cookies or approval records.

## Capture the Discord watch example

In the prepared copy:

```sh
S="$PWD/.agents/skills/scratch-browser-testing/scripts"
clean node "$S/run.mjs" "$PW" "$CHROME" "$S/discord-watch.mjs" --screenshots "$OUT"
```

The runner opens a temporary home, a scripted core and the built web UI on an ephemeral loopback port. The scenario creates a scratch chat, supplies one fictional `discord.message` watch, clicks **Pause**, checks the refetched state, then checks that expiry removes the chip. It never enables Discord or creates a real subscription. The six synthetic views cover desktop (1280×900) and narrow (390×844) layouts. A narrow viewport is not physical-device verification.

Look in the printed `screens-…` subdirectory. Omit `--screenshots` for assertions only. Inspect each image for clipping, focus, overlays, sensitive content and unwanted persistent UI before sharing. Label the images **simulated** and say what actually ran. No screenshots of credentials, sign-in, private entry, token-bearing URLs or real user data. Don't dump console, network, DOM or storage contents. A failed run can leave partial images; never report them as a pass.

## Exercise a different state

Copy the scenario under the approved task artifact folder, review it, and pass that file's absolute path instead. `createChat()` makes a real scratch chat; `faux` scripts replies; `capture?.("01-name")` saves one synthetic chat viewport. Seed a non-secret fixture in `prepare`, or use a narrowly scoped `page.route` **before navigation**. Match the exact origin, session, path and method. Never forward a mock mutation to the network. Prefer a real interaction for the behavior under review. For a loading state hold a response until the indicator appears, then release it; for an error return the expected failure response and verify recovery. For an empty state prove the UI loaded before asserting absence. Don't force CSS, write grants, bypass consent, or add production test switches.

The runner tears down its browser and temporary profile, not the build copy or PNGs. Confirm it exited, close the terminal you created, and remove only your own disposable build directory. If a run fails, report the last safe step and distinguish build, browser launch, UI and service failures. A mock cannot verify login, supervisor replacement, Electron or external delivery.
