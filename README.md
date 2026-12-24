<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/promi-hero-dark.svg">
  <img src="docs/images/promi-hero.svg" width="100%" alt="Promi — sample chat about building a reading list in the sidebar.">
</picture>
</p>

A local AI workspace that can build its own extensions. Powered by [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable).

Ask Promi to build a reading list in your sidebar, add a `/standup` command or give a project its own task board. It writes and checks the [plugin](packages/core/product-docs/plugins/start.md), then asks for your approval before turning it on. For deeper changes, Promi can edit its own source and [rebuild itself](packages/core/product-docs/features/maintenance.md) with your go-ahead.

**macOS and Linux** · [Source preview](docs/public-release.md) · [Troubleshooting](docs/public-release.md#troubleshooting) · [Dependency review](docs/dependency-security.md)

## Set up with an agent

Point your coding agent at this repo with one line.

```text
Set up https://github.com/aryan-mann/promi for me using its README.
```

<details>
<summary>Hey agent 👋 Here’s how to set up Promi</summary>

1. Check for macOS or Linux, Git, Node.js **22.19.0 or newer** and **pnpm 12.17.0**. On Linux, check `bwrap`, `socat` and user namespaces. Help the user with missing prerequisites and ask before making system changes.
2. Clone `https://github.com/aryan-mann/promi.git` into a new folder. If a checkout exists, confirm it’s the right one and that Promi is stopped before installing there. Keep local changes intact.
3. Read [AGENTS.md](AGENTS.md) and the [setup guide](docs/public-release.md). Run `pnpm install --frozen-lockfile` in the repo. If it fails, diagnose the error without changing the lockfile or disabling security checks.
4. Hand off the first launch. Give the user a command with the actual checkout path and `pnpm start`. Walk them through the password prompt, printed local URL and model picker below. Keep Promi on localhost. Passwords, sign-in links and API keys stay out of chat.

</details>

## DIY setup

You'll need [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/en/download) **22.19.0 or newer**, [pnpm](https://pnpm.io/installation) **12.17.0** and access to this repo. On Linux, [check the sandbox requirements](docs/public-release.md#prerequisites) too.

<details>
<summary>How do I check my versions?</summary>

Open a terminal and run these commands.

```sh
git --version
node --version
pnpm --version
```

If you have Node and npm but need pnpm, run `npm install --global pnpm@12.17.0`.

</details>

**1. Install and start.** Open a terminal in the folder where you want to keep Promi. The first build can take a few minutes.

```sh
git clone https://github.com/aryan-mann/promi.git &&
cd promi &&
pnpm install --frozen-lockfile &&
pnpm start
```

**2. Sign in.** Set a password when prompted. Leave the terminal open, visit the address it prints (usually **http://127.0.0.1:1337**) and enter the same password.

**3. Connect a provider.** Under **What AI do you use?**, search for your provider or a model. Sign in with your account or choose **Use an API key**. If Promi asks you to set up or unlock the Vault, follow the link and return to select your key.

![Promi’s first-run screen with provider search and six popular providers](docs/images/promi-onboarding.png)

**4. Choose a model.** Select a model and confirm your choice. On the summary screen, you can **Connect another provider** or **Start chatting**. Starting a new Main Chat sends “Hi Promi!” automatically. Your provider may receive prompts, files and tool results and may charge for requests, including that greeting.

> **Try asking** “Build me a reading list in the sidebar. Let me add books from chat and mark them as finished.”

Press **Ctrl+C** in the terminal to stop Promi. Next time, run `pnpm start` from the `promi` folder.

<details>
<summary>Updates, privacy and more</summary>

The installer runs approved dependency scripts and may download Electron. After a source update, use **Settings → App → App & updates → Apply local changes** or stop Promi and run `pnpm start:fresh`. A regular start reuses the saved build.

Promi stores private data in `~/.promi` and shared files in `~/.agents/workspace`. Keep Promi on localhost. Trusted plugins run with your account’s permissions outside the Bash sandbox.

[Voice and costs](docs/public-release.md#providers-voice-and-costs) · [Security guide](docs/security.md) · [Report a vulnerability](SECURITY.md)

</details>

[Contributing](CONTRIBUTING.md) · [Agent instructions](AGENTS.md) · [Verification](docs/development/verification.md) · [Maintainer checklist](docs/open-source-checklist.md)

© 2026 Aryan Mann · [Apache 2.0](LICENSE) · [Notice](NOTICE) · [Third-party licenses](THIRD_PARTY_NOTICES/README.md)
