# Promi

A local AI workspace for conversations, files, projects, and connected tools, powered by [Pi](https://github.com/badlogic/pi-mono).

## Source preview: macOS and Linux

The preview entry point is a **source checkout running in your local browser**, not a binary installer or Electron download. macOS and Linux are source targets; actual launches on both platforms and binary releases remain unverified for this candidate. See [setup and acceptance status](docs/public-release.md).

Prerequisites: Node **22.19.0 or newer**, **pnpm 12.17.0** (the exact `packageManager` pin), a current browser, and network access for dependencies. Node has a minimum version, not an exact pin. Linux Bash sandboxing also needs working user namespaces, `bubblewrap` (`bwrap`) and `socat`; see the setup guide. Use a reviewed checkout and install the toolchain through trusted sources before continuing.

The upstream is `https://github.com/aryan-mann/promi`. Once it is public (or your account has access), clone it with `git clone https://github.com/aryan-mann/promi.git` and `cd promi`. Repository visibility and hosted CI results must be checked separately; this guide does not publish it.

Run these yourself when ready, from the repository root:

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm start
```

Installation runs the repository's allowed dependency build scripts and can download Electron even though this browser path does not launch it. First start prompts privately for a browser password, installs locked dependencies into a private application slot, and builds the core and browser automatically. Open the printed address (normally **http://127.0.0.1:1337**); no browser opens automatically. Keep the terminal running; Ctrl+C stops Promi.

Later `pnpm start` runs the saved build: **editing or updating the checkout does not automatically rebuild or restart it**. Use confirmed **Rebuild** in Settings for application changes, or stop the launcher and use `pnpm start:fresh`. Supervisor/toolchain changes need manual adoption. See [supervisor lifecycle](docs/development/supervisor.md).

Choose a provider/model in model setup. No company account, VPN, Tailscale, plugin bundle or dictation service is required. Model requests can send chat/file content to the selected provider and incur charges, including the initial “Hi Promi!” greeting once a model is usable. Dictation is bundled but off by default; it needs explicit endpoint/model configuration and a dedicated credential. Browser speech and optional downloaded local speech have different privacy and setup requirements. Read [optional features and privacy](docs/public-release.md#providers-voice-and-costs) before enabling them.

The local listener is loopback-only, but still requires a password. Do not publish it through a tunnel or reverse proxy. Promi runs with your OS account's authority; its Bash sandbox does not isolate trusted Node plugins. Production state lives in `~/.promi`, with shared files in `~/.agents/workspace`. Never share profiles, credentials or full transcripts in bug reports. See [security](SECURITY.md).

## Contributors

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before working here. Agents must not launch, restart or run a desktop build without the required explicit approval; the human setup commands above are not that approval. [Verification](docs/development/verification.md) distinguishes non-launch checks, scratch-core tests and human acceptance.

`pnpm dev` is watched browser development (and opens a tab); it defaults to `~/.promi-dev` and `~/.agents-dev`, unlike production `pnpm start`. Tailscale and Electron launchers exist but are not prerequisites or the baseline preview path.

## Preview readiness

Source preparation is not publication clearance. The [maintainer checklist](docs/open-source-checklist.md) tracks platform launch checks, CI, privacy decisions and publication approval. The [dependency security review](docs/dependency-security.md) records the remaining Zod 3 high-severity advisory; it is not suppressed in CI. Do not treat this preview as security-certified.

## License

Copyright 2026 Aryan Mann. Promi's original code and documentation are licensed under [Apache License 2.0](LICENSE); see [NOTICE](NOTICE). Third-party code, dependencies, assets and models retain their own licenses and notices. See the [reviewed third-party inventory](THIRD_PARTY_NOTICES/README.md). Passing the strict source notice gate is not platform-artifact or publication clearance.
