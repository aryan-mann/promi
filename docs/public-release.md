# Source preview: setup and acceptance

## Scope and current status

The public-preview path is a reviewed **source checkout → `pnpm start` → local browser** on macOS or Linux. It does not require an installer, background service, Electron, Apple signing/notarization or a DMG. This page does not assert that a public repository or downloadable release is available.

See the [maintainer checklist](open-source-checklist.md) for CI/publication steps and the [dependency security review](dependency-security.md) for audit results and patch maintenance. The source notice gate passing does not mean the advisory gate passes.

The previous six dependency/notice gaps are addressed in the source inventory. The candidate replaces the blocked Markdown/highlighter dependencies with `react-markdown` 10.1.0, `remark-gfm` 4.0.1, `remark-math` 6.0.0 and `highlight.js` 11.11.1; scopes swipe to 0.0.23 and scroll-bar to 2.3.7 with reviewed source provenance; and uses ordinary `http-proxy-agent` 7.0.2 / `https-proxy-agent` 7.0.6 for Pi AI. Automatic Kerberos/Negotiate is omitted specifically on the AWS Bedrock `NodeHttpHandler` HTTP(S) proxy-agent path. This is not a general removal of Promi authentication; other provider/undici proxy support is unchanged. The strict source notice gate passes with no unresolved entries; this is not a legal sign-off or platform-artifact clearance. Deterministic tests and privacy review must be tied to the exact revision being considered.

**Supported source target is not verified acceptance.** No actual macOS or Linux application launch or binary release is certified for this candidate. Record evidence per OS, architecture, Node version and browser; do not infer it from platform declarations, older tests, fixtures or CI configuration. The [platform reference](platforms.md) describes targets, not this candidate's test results.

## Prerequisites

- macOS or Linux, a current Chromium-based browser, Firefox or Safari, and a writable home directory with space for the checkout, pnpm store and two private build/install slots. Windows is not a preview target.
- Node **>=22.19.0**, including built-in `node:sqlite`. The Node requirement is a floor, not an exact pin. Use a maintained Node release satisfying it and record the exact version used.
- **pnpm 12.17.0**, exactly as pinned in root `package.json`. Install it through a trusted method; do not substitute npm/yarn or assume Corepack is installed. Automatic package-manager switching is disabled in slot installs.
- Network access to acquire locked dependencies. Install scripts permitted by `pnpm-workspace.yaml` run; the workspace can download Electron even for browser-only use. No separate desktop build is necessary.
- For sandboxed Bash on Linux: `bubblewrap` (`bwrap`) and `socat` on PATH, and a kernel/container policy allowing the required unprivileged user namespaces. Distribution security policy (including AppArmor) can prevent namespaces despite installed binaries. Have the host administrator provide a working sandbox configuration; do not globally weaken OS protections. macOS uses its native sandbox facilities.

Git is useful to obtain/update a checkout, but `pnpm start` does not fetch source. Obtain the approved revision through the project's actual access channel and review it before installation. No company VPN, private plugin bundle, Tailscale or employer credential is required.

## Install and start yourself

From that checkout's root, after installing the prerequisites:

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm start
```

Stop on a failed step. A frozen-lockfile error needs a coherent reviewed manifest/lockfile pair, not an unlocked install. Do not install into a checkout while its production supervisor is running; it still uses checkout bootstrap dependencies.

First browser startup asks for a profile-wide password with hidden terminal input (4 characters minimum, 1024 UTF-8 bytes maximum; choose a strong one). An unattended first launch without a saved verifier refuses to start. Only a salted scrypt verifier is saved, privately under the profile. `PROMI_PASSWORD` is an alternative for setup/rotation, but use a private prompt or secret facility rather than a literal shell command.

On first adoption the supervisor captures local source, installs the captured lockfile in a private slot and automatically builds **both core and browser**. This can take time and download packages; it includes isolated core boot checks before activation. It does not build or launch Electron. Open the printed URL yourself, normally **http://127.0.0.1:1337**, and sign in. The loading/recovery page can be available while the first build runs. Keep the terminal alive; Ctrl+C stops the launcher and core.

Normal subsequent `pnpm start` reuses the saved compiled slot without installation. It has **no source watchers**: changing the checkout, pulling updates or merely restarting does not apply application source edits.

- **Reload resources** reloads configuration, credentials and plugins; it does not compile.
- **Restart** runs the current build again.
- **Rebuild** captures local source and locked dependencies into standby, builds and replaces the application after confirmation. It does not fetch Git or upgrade unlocked packages.
- After stopping the old launcher, `pnpm start:fresh` explicitly installs/builds a new slot while keeping profile data. Supervisor/toolchain changes require manual adoption too.

Only two slots are kept. Rollback, when compatible, restores a build, **not data**. See [supervisor lifecycle and recovery](development/supervisor.md).

## Local access and trust

`pnpm start` binds the browser host to `127.0.0.1`, not the LAN. The underlying loopback core also uses a bearer credential. Browser login gates release of that credential and authenticated proxies. Login sessions expire after 24 hours or launcher restart; the password verifier persists. These are single-user protections, not isolation from other processes with the same OS-account authority.

Do not use `PROMI_NO_PASS=1` as a setup fix: it disables the browser gate for that launch, and sandboxed commands can reach loopback. Do not expose the local HTTP server publicly through port forwarding, tunnels or a reverse proxy.

Optional `pnpm start:tailscale` uses Tailnet HTTPS and admits only devices belonging to the server node owner's Tailscale account, **plus** browser password login. It requires Tailscale identity/certificate setup and is not the baseline preview acceptance path. See [AGENTS.md](../AGENTS.md) for its boundaries.

Fresh configuration enables Bash sandbox protection and leaves GitHub credential passing off. Sandbox initialization failures refuse commands rather than retrying unprotected. Filesystem trust and tool approvals are separate controls; sandbox TCP access includes private networks and loopback. Node plugins and local MCP servers run outside the Bash sandbox with host authority: enable only trusted code. See [security](security.md).

## Providers, voice and costs

Choose and enable an available provider/model in model setup using your own authorized account. Provider support does not include free inference or credentials. Prompts, attached content and tool results used in a turn can leave the machine for the selected provider. Check its charges, retention and terms. Once a model is usable, a fresh Main Chat sends one “Hi Promi!” greeting, which can incur inference cost. Optional memory, subagents, automations and a selected security classifier can add calls; a classifier subscription is not required, and unavailable judge checks ask a human instead.

**Voice is optional.** In Settings → Voice, choose a transcription service and its API key for dictation. Recording uploads audio to that service and may cost money. You talk to Promi in voice mode; sending what you say requires its own approval. See the [dictation guide](../packages/core/product-docs/configs/dictation.md).

Spoken replies can use browser/device speech, whose availability and processing depend on the browser/OS. Optional local Kokoro voice requires explicit opt-in, `uv`, Python dependencies and roughly a 120 MB model download; it is not necessary for chat or dictation. Declining the offer downloads nothing. Optional speech dependencies/models have separate [license and environment limits](../THIRD_PARTY_NOTICES/SPEECH.md).

## State and credential privacy

Production uses `~/.promi` for private state, including `agent/auth.json`, session JSONL, `promi.sqlite`, settings and logs. Shared workspace/artifacts live under `~/.agents`; the ordinary chat directory is `~/.agents/workspace`. `state/` inside the profile is deliberately model-visible: never put secrets there. Personalization in `user-info.md` is supplied to chats.

Development launchers default to `~/.promi-dev` and `~/.agents-dev`. An absolute `PROMI_PROFILE_HOME` selects another profile, but it is not an OS-account sandbox: inherited environment credentials and other explicit path overrides still matter. For clean acceptance use a disposable OS account/HOME, not a copy of a maintainer's profile.

Use private credential-entry flows, never chat, source, command literals, screenshots or logs. Changing a parent launch environment requires an explicit stop/relaunch; Reload or supervisor Restart cannot import variables from another terminal. Back up private state before upgrades and do not confuse build rollback with database restoration. Never post full profiles, transcripts, auth callbacks or readiness envelopes in issues. Report vulnerabilities through [SECURITY.md](../SECURITY.md).

## Troubleshooting

| Symptom | Safe next step |
| --- | --- |
| Wrong Node/pnpm or missing SQLite | Check the versions in the same terminal that starts Promi; use the required toolchain. |
| Install/build fails | Read terminal diagnostics; check disk space, registry access and the frozen lockfile. Stop a live launcher before repairing checkout dependencies. Do not skip notice/security checks. |
| Port 1337 occupied | Stop only an instance you own, or launch with `PROMI_PORT=1338 pnpm start` and use its printed URL. |
| No password prompt in automation | Perform first setup interactively or provision the secret privately; do not disable authentication. |
| Source edits do not appear | Confirm Rebuild, or stop and use `pnpm start:fresh`; Reload and Restart do not compile checkout edits. |
| Core/build unavailable | Open `/__supervisor` at the printed origin and inspect terminal output. Do not delete locks or recovery fences to force startup. |
| Linux Bash denied at sandbox setup | Check `bwrap`, `socat` and namespace/container/AppArmor policy with the host administrator. Never fall back to unsandboxed execution. |
| No model/rejected provider request | Check the chosen provider's account, permissions, quotas and model availability privately. No bundled account is implied. |
| Bedrock enterprise proxy requires Negotiate | This candidate omits automatic negotiation on that HTTP(S) proxy-agent path; use an approved compatible proxy arrangement, not disabled TLS validation. |
| Dictation unavailable | Check its separate plugin setup, launch environment, HTTPS destination and microphone permission. Do not paste the key into a bug report. |

## Acceptance gates (not executed evidence)

Freeze the integrated source and lockfile, then record exact commit, tool versions, OS/architecture, browser and check results. Candidate remedies do not replace strict notices, source/privacy review or tests. Follow [verification](development/verification.md); do not infer completed CI or hosted security settings from checked-in files.

With separate permission, repeat on a disposable macOS account and Linux account using only public dependencies and synthetic data:

1. Install the frozen checkout without employer configuration, warmed caches or provider secrets; record downloads and failures.
2. Explicitly start `pnpm start`; verify initial build, local bind, password gating and recovery UI. Record real platform/browser versions.
3. Privately configure one approved non-company provider and authorize costs. Test a greeting, synthetic file read/write within granted roots, denied access outside them and expected approvals. On Linux verify sandboxed Bash actually works.
4. Stop/restart deliberately and check persistence; confirm source edits need Rebuild and do not trigger automatic restart. Test recovery only within authorized scope.
5. Leave dictation/local voice off for baseline acceptance. Test each separately only with permission for recording, uploads, model downloads and charges.
6. Stop the launcher. Keep/remove only disposable test data by explicit choice; never delete real profiles as a troubleshooting shortcut.

Report pass/fail/not-run per target and workflow. **Actual launches remain unverified until this is performed.** Binary archives, installer upgrades/rollback, Electron, DMGs, signing/notarization and publication are separate, unverified work, not preview prerequisites. `pnpm release` publishes and is never a verification command; no publication or visibility-change permission is implied here.
