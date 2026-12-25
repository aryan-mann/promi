import { nativeDistributionAssets } from "../apps/desktop/scripts/native-distribution-assets.mjs";

// Explicit review, not directory discovery. Only helpers in these two groups may
// be imported directly by the probe. Application entries are parsed, never run.
const bundledHelpers = ["remote-passkeys", "development-profile", "pwa-identity-wire", "tailscale-sharing-wire"];
const copiedHelpers = [
  "password-auth", "runtime-manifest", "transcript-debug", "tailscale-owner", "tailscale-whois",
  "start-options", "upgrade", "pwa-identity", "pwa-icons", "pwa-color", "private-credentials-wire", "computer-wire",
  "tailscale-serve", "tailscale-sharing-host", "tailscale-sharing",
];
export const helperNames = Object.freeze([...bundledHelpers, ...copiedHelpers]);
export const bundledNames = Object.freeze([...bundledHelpers, "lifecycle-wire"]);
export const copiedBrowserScripts = Object.freeze([
  ...copiedHelpers.map(name => `${name}.mjs`),
  "dev-browser.mjs", "native-distribution-assets.mjs", "app-routes.mjs",
  "native-profile-launcher.mjs", "native-launcher-session.mjs", "shell-environment.mjs",
  "lifecycle-supervisor.mjs", "lifecycle-process.mjs", "lifecycle-diagnostics.mjs",
  "lifecycle-control.mjs", "lifecycle-browser.mjs", "lifecycle-slots.mjs",
  "supervisor-page.html", "supervisor-page.js",
]);
export const browserScripts = Object.freeze([
  ...copiedBrowserScripts, ...bundledNames.map(name => `${name}.mjs`),
]);
export const supportScripts = Object.freeze([
  "scripts/seal-native-snapshot.mjs", "scripts/native-production-closure.mjs", "scripts/private-application-exports.mjs",
]);

// Include computed-URL workers and native entries even when a static import
// walk from the CLI cannot see them. Keep non-module resources required too.
export const applicationAssets = Object.freeze([
  "packages/cli-runtime/cli.mjs",
  ...supportScripts,
  ...browserScripts.map(name => `apps/desktop/scripts/${name}`),
  ...[
    ...nativeDistributionAssets,
    "serve.mjs", "prepare-native-profile.mjs", "bash-worker.mjs", "database-restore.mjs", "client.mjs",
    "crypto-worker.mjs", "age-operations.mjs",
  ].map(name => `packages/core/dist/${name}`),
]);
