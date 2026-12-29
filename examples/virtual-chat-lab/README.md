# Virtual chats · terminal design lab

**A link is its own chat, never a mode of an existing one.** The terminal owns its screen, scrollback, keyboard protocol and process. Promi owns the sidebar entry, title, pin, archive and navigation. Archiving removes the link from view and detaches the viewer, not the program. The chat ID is opaque: never open a terminal by trusting a pane address from the URL.

## Private real trial (`profile/`)

For a human trial, use only `profile/start.mjs` in a separately staged approved host. It starts `openNativeApplication` with native providers, a clean profile, and no inference override. The other two paths below are **scripted demos**, never an end-to-end trial. Do not describe login or a running CLI as proof of model inference.

In the test profile connect a provider through Settings → Models and enable Terminal Link under Plugins (Reload if prompted). Separately, run the staged `codex-login` from the owner's own Mac Terminal, not a captured terminal. Only a successful private CLI login check can launch the isolated read-only Codex pane. The `terminal_panes` tool resolves live pane identity and requires interactive confirmation to link. First opening binds one signed-in browser session; archive to revoke, then ask to link again to change browsers. No terminal output or keystrokes go to Promi. Network expiry is not provider logout. Verify with a new user-chosen prompt in each surface and a real approval, not a phrase match.

## Scripted interaction (local fixtures only)

1. In an ordinary chat ask “Link the Codex pane” or “Link Echo”. The reply identifies the new chat. Asking again reopens the same entry or restores it after archive. No separate picker. The requesting chat stays ordinary.
2. Open the entry in Chats. Type directly at the program’s prompt. It owns editing, draft state and Return. No Promi composer, send button, command dispatch, transcript import or input replay. On phones, tap the terminal to focus; the navigation button stays in the header.
3. Rename, pin, or archive from the header. Closing the viewer does not kill the program. On exit keep the final paint while open and disable input. A missing provider must not silently start a replacement program.

## What the lab exercises

`stage.mjs` adds routing and sidebar entries only to a disposable snapshot of dc7b8b8. In the full renderer, `scenario.mjs` submits a real chat message to a scripted provider that links one fixture pane. The private catalog refreshes while the chat list is open; production would use normal app invalidations. The scenario exercises typing into Codex and Echo, chat management, reload, phone reflow, archive, restore by asking, disabled input after exit and return to a normal chat. These are browser fixtures, not production endpoints.

`preview/` is separately built for safe trials without exposing the scratch core. It reuses Promi’s workspace, navigation island, theme, message bubbles and composer controls, with an in-memory scripted Main Chat and inline open action. It does not serve real Promi chats, tools, accounts or sign-in. The linking script recognizes a few phrases; it is not a model or an authorization mechanism.

Both use the same `ui/linked.tsx` provider table and xterm `ui/terminal.tsx`. `host.mjs` checks identity in a separate hc instance. `attach.py` connects a PTY to `hc attach` for live VT bytes, direct keystrokes and resize. The disposable Codex CLI has a fresh home, read-only sandbox and scripted loopback replies (`fixture.mjs`). Only restricted plain text, backspace and Return reach this pane. The second program just echoes input until `finish`. No private pane or real inference account participates.

## Production direction (not implemented)

- Model sidebar entries as a discriminated union of ordinary sessions and links. Give links normal management actions including project membership and search, but **no Pi session, model selection, scheduler, agent tools or transcript by default**. Resolve a link before requesting trajectory or attachment. Use revisioned metadata and the existing state invalidation path, not a separate chat list.
- Promi owns the link ID, provider identity, opaque reference, title and organization. The provider owns target discovery, view binding, capability negotiation, status and optional composer submission. A remote conversation could offer text input without knowing anything about terminal keys. Do not let a plugin inject arbitrary components into the host.
- Use an authenticated, revocable viewer grant bound to the exact provider source, device, terminal identity and connection. Default to viewing; require separate explicit interactive permission. Never inherit write access from chat or project membership, including tailnet connections. Identity includes the hc instance and process incarnation; refuse stale links rather than reusing an address. Separate terminal data and control frames, bound outstanding bytes, and serialize interactive ownership/resize across viewers. Never send terminal output, raw keys or drafts to assistant context, logs or a recording by default.
- Prefer the native framed `terminal.attach` stream for a shipped provider. The lab PTY adapter, browser interception, private test store and fixed startup delay are **not** a deployable transport. A production provider needs authoritative readiness, detachment on grant revocation, explicit failure versus uncertain delivery, and cold reopen tests across host restarts.

## Reproduce on macOS

Use the [scratch browser workflow](../../docs/development/visual-testing.md), pinned Node/pnpm, trusted installed Python 3, hc 0.1.23, Codex 0.180.0, an existing `@xterm/xterm` 6.0.0 directory (`XTERM`), Playwright and its matching Chromium (`PW` and `CHROME`). No sign-in. From the repository root, with an existing `OUT` directory for synthetic-only screenshots:

```sh
set -eu
D=$(mktemp -d /private/tmp/vchat.XXXXXX)
mkdir "$D/src" "$D/home"
git archive dc7b8b8 | tar -xf - -C "$D/src"
clean() { env -i HOME="$D/home" PATH="$PATH" TMPDIR=/private/tmp CI=1 LANG=en_US.UTF-8 ELECTRON_SKIP_BINARY_DOWNLOAD=1 "$@"; }
STORE=$(pnpm store path | sed -E 's|/v[0-9]+$||')
(cd "$D/src" && clean pnpm install --frozen-lockfile --prefer-offline --store-dir="$STORE" --package-import-method=clone-or-copy --config.enable-global-virtual-store=false --config.node-linker=isolated && clean pnpm --filter @promi/core build)
node examples/virtual-chat-lab/stage.mjs "$D/src" "$XTERM"
cd "$D/src"
clean pnpm --filter @promi/desktop build:browser
clean pnpm --filter @promi/desktop typecheck
clean node .agents/skills/scratch-browser-testing/scripts/run.mjs "$PW" "$CHROME" "$PWD/examples/virtual-chat-lab/scenario.mjs" --screenshots "$OUT"
```

The runner removes the disposable profile. Confirm the private test core, panes and viewers closed, then remove only the scratch build directory created above. Never point this scenario at a production host or replace the isolated session with the default hc server.
