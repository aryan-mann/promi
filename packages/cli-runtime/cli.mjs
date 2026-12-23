import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  hasPasswordVerifier,
  replacePasswordVerifier,
  requirePasswordVerifier,
} from "../../apps/desktop/scripts/password-auth.mjs";
import {
  runtimeInstanceId,
  runtimeRegistryDirectory,
} from "../../apps/desktop/scripts/runtime-manifest.mjs";
import {
  mergeServiceEnvironment,
  readLoginShellEnvironment,
} from "../../apps/desktop/scripts/shell-environment.mjs";
import {
  applyStartOptions,
  parseStartOptions,
  resolveStartOptions,
  startCommandLabel,
} from "../../apps/desktop/scripts/start-options.mjs";
import {
  compareVersions,
  fetchInstaller,
  latestReleaseTag,
  readInstallIdentity,
  versionLine,
} from "../../apps/desktop/scripts/upgrade.mjs";

import { prepareNativeBrowserProfile, releaseNativeBrowserProfile } from "../../apps/desktop/scripts/native-profile-launcher.mjs";

const bundleRoot = realpathSync(resolve(import.meta.dirname, "../.."));
const cliPath = realpathSync(import.meta.filename);
const serviceName = "promi";
const launchdLabel = "com.promi.web";
// The background service's label before it moved to com.promi. start:bg, stop and upgrade move a
// service still installed under it to the current label, so one Mac never runs both.
const legacyLaunchdLabel = "com.arimanns.promi.web";
const serviceEnvironmentNames = [
  "PATH",
  "PROMI_NO_PASS",
  "PROMI_PORT",
  "PROMI_PROFILE_DIRNAME",
  "PROMI_PROFILE_HOME",
  "PROMI_SHELL_ENV_TIMEOUT",
  "PROMI_TAILSCALE_PORT",
  "TAILSCALE_BIN",
];

const [command = "help", ...arguments_] = process.argv.slice(2);

try {
  if (command === "start") await startForeground(await chooseStartOptions(command, arguments_));
  else if (command === "start:bg") await startBackground(await chooseStartOptions(command, arguments_));
  else if (command === "stop") stopBackground(expectNoArguments(arguments_));
  else if (command === "logs") showLogs(expectNoArguments(arguments_));
  else if (command === "status") showStatus(expectNoArguments(arguments_));
  else if (command === "backups") {
    expectNoArguments(arguments_);
    runDatabaseRestore(["list"]);
  }
  else if (command === "restore-backup") runDatabaseRestore(["restore", ...arguments_]);
  else if (command === "prune-backups") runDatabaseRestore(["prune", ...parseKeepFlag(arguments_)]);
  else if (command === "_serve") await startForeground({ tailscale: parseTailscaleFlag(arguments_) }, true);
  else if (command === "help" || command === "--help" || command === "-h") printHelp();
  else if (command === "version" || command === "--version" || command === "-v") printVersion(expectNoArguments(arguments_));
  else if (command === "upgrade") upgrade(expectNoArguments(arguments_));
  else if (command === "rollback") rollback(expectNoArguments(arguments_));
  else throw new Error(`Unknown command: ${command}`);
} catch (error) {
  try { releaseNativeBrowserProfile(); } catch { /* Never unlink a foreign/replaced claim. */ }
  process.stderr.write(`promi: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

/**
 * Flags decide what they name; a terminal launch asks about the rest (Tailscale defaults to on when
 * it is running, port to 1337, and whether to replace an existing password).
 */
async function chooseStartOptions(command, values) {
  const passwordOff = process.env.PROMI_NO_PASS === "1";
  const parsed = parseStartOptions(values);
  if (parsed.newPassword && passwordOff) throw new Error("--new-password cannot be used with PROMI_NO_PASS=1");
  // Retain the genuine parent writer lease across prompts, password rotation and
  // browser import. The browser's repeated hook must reuse it, not self-deadlock.
  await prepareNativeBrowserProfile(bundleRoot);
  const options = await resolveStartOptions(parsed, { hasPassword: !passwordOff && hasPasswordVerifier() });
  applyStartOptions(options);
  process.env.PROMI_LAUNCH_COMMAND ||= startCommandLabel(command, options);
  if (options.newPassword) await replacePasswordVerifier();
  return options;
}

async function startForeground({ tailscale }, managed = false) {
  if (managed) {
    process.env.PROMI_LAUNCH_COMMAND ||= `promi start:bg ${tailscale ? "--tailscale" : "--local"}`;
    await adoptLoginShellEnvironment();
  }
  process.argv.push("--production");
  if (tailscale) process.argv.push("--tailscale");
  await import("../../apps/desktop/scripts/dev-browser.mjs");
}

async function startBackground({ tailscale, port }) {
  // Store only the slow verifier. Never persist the plaintext in launchd/systemd configuration.
  await requirePasswordVerifier();
  // Background activation is NOT certified by the foreground lease. Do not carry
  // this parent's claim into service activation: _serve must claim independently.
  releaseNativeBrowserProfile();
  if (process.platform === "darwin") {
    startLaunchdService(tailscale);
  } else if (process.platform === "linux") {
    startSystemdService(tailscale);
  } else {
    throw new Error("Background mode currently supports macOS and Linux");
  }
  process.stdout.write(tailscale
    ? `Promi background service started with Tailscale on port ${String(port)}. Run promi status for its address.\n`
    : `Promi background service started at http://127.0.0.1:${String(port)}.\n`);
}

/**
 * A service manager starts Promi with an almost empty environment, so commands in chats would miss
 * the PATH, toolchains and credentials the user sees in a terminal. Falling back keeps Promi
 * starting when an rc file hangs or fails.
 */
async function adoptLoginShellEnvironment() {
  const result = await readLoginShellEnvironment();
  if (result.state === "loaded") {
    Object.assign(process.env, mergeServiceEnvironment(result.environment, process.env));
    process.stderr.write(`Loaded the login shell environment from ${result.shell}.\n`);
  } else {
    process.stderr.write(`Using a minimal environment: ${result.reason}.\n`);
  }
  const status = result.state === "loaded"
    ? { state: "loaded", shell: result.shell }
    : { state: result.state, reason: result.reason };
  // Resolve environment FIRST, then retain the real writer lease before status.
  // Browser import reuses this scope; a changed profile never renews authority.
  await prepareNativeBrowserProfile(bundleRoot);
  writeAtomic(shellEnvironmentStatusPath(), `${JSON.stringify({ ...status, checkedAt: new Date().toISOString() })}\n`, 0o600);
}

function stopBackground() {
  if (process.platform === "darwin") {
    stopLaunchdService();
  } else if (process.platform === "linux") {
    stopSystemdService();
  } else {
    throw new Error("Background mode currently supports macOS and Linux");
  }
  process.stdout.write("Promi background service stopped.\n");
}

/**
 * Install the newest release over this one with the same installer a fresh install uses. Plugins
 * are left as they are.
 */
function upgrade() {
  const identity = installedRelease();
  const latest = latestReleaseTag();
  if (compareVersions(identity.version, latest) >= 0) {
    process.stdout.write(`Promi ${identity.version} is the latest release.\n`);
    return;
  }
  process.stdout.write(`Upgrading Promi ${identity.version} to ${latest.slice(1)}.\n`);
  runInstaller(identity, [], { PROMI_VERSION: latest });
  process.stdout.write("If something is wrong, promi rollback switches back.\n");
}

/** Switch back to the release that the last upgrade replaced (and forward again on a second run). */
function rollback() {
  runInstaller(installedRelease(), ["--rollback"], {});
}

function installedRelease() {
  const identity = readInstallIdentity(bundleRoot);
  if (identity.kind !== "release" || !identity.installRoot) {
    throw new Error("This Promi runs from a source checkout. Update it with git pull, then Rebuild in Settings.");
  }
  return identity;
}

/**
 * A running background service is stopped first and started again afterwards: on the new release
 * when the installer worked, on the unchanged one when it did not.
 */
function runInstaller(identity, args, environment) {
  // Only a service defined for this copy of Promi is ours to pause; another install keeps running.
  const service = backgroundManagerState() === "loaded" && serviceRunsThisBundle();
  const manifest = readRuntimeManifest();
  const running = manifest && (manifest.state === "starting" || manifest.state === "running") && processAlive(manifest.process?.pid);
  if (running && !service) throw new Error("Promi is running in a terminal. Stop it with Ctrl+C, then try again.");

  const directory = mkdtempSync(join(tmpdir(), "promi-upgrade-"));
  const installer = join(directory, "install.sh");
  let status = 1;
  try {
    writeFileSync(installer, fetchInstaller(), { mode: 0o600 });
    if (service) pauseBackgroundService();
    const result = spawnSync("sh", [installer, ...args], {
      stdio: "inherit",
      env: { ...process.env, ...environment, PROMI_INSTALL_DIR: identity.installRoot, PROMI_UPGRADE_PID: String(process.pid) },
    });
    status = result.status ?? 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
    if (service) resumeBackgroundService();
  }
  if (status !== 0) throw new Error(`Nothing was changed; Promi ${identity.version} is still installed.`);
  process.stdout.write(service ? "Restarted the background service.\n" : "Start it with promi start:bg (or promi start).\n");
}

function serviceRunsThisBundle() {
  const paths = process.platform === "darwin" ? [launchdPlistPath(), launchdPlistPath(legacyLaunchdLabel)] : [systemdUnitPath()];
  return paths.some((path) => existsSync(path) && readFileSync(path, "utf8").includes(cliPath));
}

/** Stop the service but keep its launchd/systemd definition, so resuming keeps its options. */
function pauseBackgroundService() {
  if (process.platform === "darwin") {
    bootoutLaunchdService();
    moveLegacyLaunchdService();
  } else execFileSync("systemctl", ["--user", "stop", `${serviceName}.service`], { stdio: "inherit" });
  process.stdout.write("Stopped the background service.\n");
}

function resumeBackgroundService() {
  if (process.platform === "darwin") execFileSync("launchctl", ["bootstrap", launchdDomain(), launchdPlistPath()], { stdio: "inherit" });
  else execFileSync("systemctl", ["--user", "start", `${serviceName}.service`], { stdio: "inherit" });
}

function showLogs() {
  if (process.platform === "darwin") {
    const path = serviceLogPath();
    if (!existsSync(path)) throw new Error(`No background-service log exists yet: ${path}`);
    execFileSync("tail", ["-n", "100", "-f", path], { stdio: "inherit" });
    return;
  }
  if (process.platform === "linux") {
    execFileSync("journalctl", ["--user", "-u", `${serviceName}.service`, "-n", "100", "-f"], {
      stdio: "inherit",
    });
    return;
  }
  throw new Error("Background logs currently support macOS and Linux");
}

/** `[--keep N]` for prune-backups; the core entry checks the number itself. */
function parseKeepFlag(arguments_) {
  if (arguments_.length === 0) return [];
  if (arguments_.length === 2 && arguments_[0] === "--keep" && /^\d+$/.test(arguments_[1])) return [arguments_[1]];
  throw new Error("Usage: promi prune-backups [--keep <number of newest copies to keep>]");
}

/** List, restore or prune profile database backups; the core entry refuses while Promi is running. */
function runDatabaseRestore(arguments_) {
  if (arguments_[0] === "restore" && arguments_.length !== 2) {
    throw new Error("Usage: promi restore-backup <backup name from promi backups>");
  }
  const result = spawnSync(
    process.execPath,
    // Node 22 announces node:sqlite as experimental on every run; that is noise for this command.
    ["--disable-warning=ExperimentalWarning", join(bundleRoot, "packages/core/dist/database-restore.mjs"), ...arguments_],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

function showStatus() {
  const manifest = readRuntimeManifest();
  if (
    manifest &&
    (manifest.state === "starting" || manifest.state === "running") &&
    processAlive(manifest.process?.pid)
  ) {
    const location = typeof manifest.origin === "string" ? ` at ${manifest.origin}` : "";
    process.stdout.write(
      `Promi is ${manifest.state}${location} (PID ${String(manifest.process.pid)}).\n`,
    );
    if (backgroundManagerState() === "loaded") reportShellEnvironment();
    return;
  }

  const managerState = backgroundManagerState();
  if (managerState === "loaded") {
    process.stdout.write("Promi's background service is loaded but not running. It may still be starting; promi logs shows why.\n");
    process.exitCode = 1;
    return;
  }
  process.stdout.write("Promi is stopped.\n");
}

function reportShellEnvironment() {
  let status;
  try {
    status = JSON.parse(readFileSync(shellEnvironmentStatusPath(), "utf8"));
  } catch {
    return;
  }
  if (status?.state === "loaded") {
    process.stdout.write(`Commands see your login shell environment (${String(status.shell)}).\n`);
  } else if (status?.state === "skipped") {
    process.stdout.write("Commands use a minimal environment (PROMI_SHELL_ENV_TIMEOUT is 0).\n");
  } else if (typeof status?.reason === "string") {
    process.stdout.write(
      `Commands use a minimal environment because ${status.reason}. ` +
      "Fix your shell startup files or raise PROMI_SHELL_ENV_TIMEOUT (seconds), then run promi start:bg again.\n",
    );
  }
}

function startLaunchdService(tailscale) {
  const path = launchdPlistPath();
  const logPath = serviceLogPath();
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  bootoutLaunchdService();
  rmSync(launchdPlistPath(legacyLaunchdLabel), { force: true });
  writeAtomic(path, launchdPlist(tailscale, logPath), 0o600);
  execFileSync("launchctl", ["bootstrap", launchdDomain(), path], { stdio: "inherit" });
}

function stopLaunchdService() {
  bootoutLaunchdService();
  rmSync(launchdPlistPath(), { force: true });
  rmSync(launchdPlistPath(legacyLaunchdLabel), { force: true });
}

/** Unload the service under its current and its legacy label. */
function bootoutLaunchdService() {
  for (const label of [launchdLabel, legacyLaunchdLabel]) {
    spawnSync("launchctl", ["bootout", `${launchdDomain()}/${label}`], { stdio: "ignore" });
  }
}

/** Rewrite an unloaded service definition under the legacy label to the current label, keeping its options. */
function moveLegacyLaunchdService() {
  const legacy = launchdPlistPath(legacyLaunchdLabel);
  if (!existsSync(legacy)) return;
  if (!existsSync(launchdPlistPath())) {
    const plist = readFileSync(legacy, "utf8").replace(`<string>${legacyLaunchdLabel}</string>`, `<string>${launchdLabel}</string>`);
    writeAtomic(launchdPlistPath(), plist, 0o600);
  }
  rmSync(legacy, { force: true });
}

function launchdPlist(tailscale, logPath) {
  const argumentsXml = [process.execPath, cliPath, "_serve", ...(tailscale ? ["--tailscale"] : [])]
    .map((value) => `      <string>${xmlEscape(value)}</string>`)
    .join("\n");
  const environmentXml = serviceEnvironment()
    .map(([name, value]) => `      <key>${xmlEscape(name)}</key>\n      <string>${xmlEscape(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${launchdLabel}</string>
    <key>ProgramArguments</key>
    <array>
${argumentsXml}
    </array>
    <key>WorkingDirectory</key>
    <string>${xmlEscape(bundleRoot)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${environmentXml}
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
      <key>SuccessfulExit</key>
      <false/>
    </dict>
    <key>StandardOutPath</key>
    <string>${xmlEscape(logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(logPath)}</string>
  </dict>
</plist>
`;
}

function startSystemdService(tailscale) {
  const path = systemdUnitPath();
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, systemdUnit(tailscale), 0o600);
  execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
  execFileSync("systemctl", ["--user", "enable", `${serviceName}.service`], { stdio: "inherit" });
  // Restart rather than start, so a new port, mode or password applies to a running service.
  execFileSync("systemctl", ["--user", "restart", `${serviceName}.service`], { stdio: "inherit" });
  keepRunningAfterLogout();
}

/** Without lingering, systemd stops every user service when the user's last session ends. */
function keepRunningAfterLogout() {
  const user = userInfo().username;
  const current = spawnSync("loginctl", ["show-user", user, "--property=Linger", "--value"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (current.status === 0 && current.stdout.trim() === "yes") return;
  const enabled = spawnSync("loginctl", ["enable-linger", user], { stdio: "ignore" });
  process.stdout.write(enabled.status === 0
    ? "Promi will keep running after you log out (turned on systemd lingering; undo with loginctl disable-linger).\n"
    : `Promi will stop when you log out. To keep it running, run: sudo loginctl enable-linger ${user}\n`);
}

function stopSystemdService() {
  spawnSync("systemctl", ["--user", "disable", "--now", `${serviceName}.service`], {
    stdio: "ignore",
  });
  rmSync(systemdUnitPath(), { force: true });
  spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
}

function systemdUnit(tailscale) {
  const command = [process.execPath, cliPath, "_serve", ...(tailscale ? ["--tailscale"] : [])]
    .map(systemdQuote)
    .join(" ");
  const environment = serviceEnvironment()
    .map(([name, value]) => `Environment=${systemdQuote(`${name}=${value}`)}`)
    .join("\n");
  return `[Unit]
Description=Promi web service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdQuote(bundleRoot)}
ExecStart=${command}
Restart=on-failure
RestartSec=2
${environment}

[Install]
WantedBy=default.target
`;
}

function backgroundManagerState() {
  if (process.platform === "darwin") {
    const loaded = [launchdLabel, legacyLaunchdLabel].some((label) =>
      spawnSync("launchctl", ["print", `${launchdDomain()}/${label}`], { stdio: "ignore" }).status === 0);
    return loaded ? "loaded" : "unloaded";
  }
  if (process.platform === "linux") {
    const result = spawnSync("systemctl", ["--user", "is-active", "--quiet", `${serviceName}.service`], {
      stdio: "ignore",
    });
    return result.status === 0 ? "loaded" : "unloaded";
  }
  return "unloaded";
}

function readRuntimeManifest() {
  const id = runtimeInstanceId({ repositoryRoot: bundleRoot, mode: "production", surface: "web" });
  const path = join(runtimeRegistryDirectory(), `${id}.json`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw new Error(`Could not read runtime status from ${path}`, { cause: error });
  }
}

function parseTailscaleFlag(values) {
  if (values.length === 0) return false;
  if (values.length === 1 && values[0] === "--tailscale") return true;
  throw new Error(`Expected only --tailscale, got: ${values.join(" ")}`);
}

function expectNoArguments(values) {
  if (values.length > 0) throw new Error(`Unexpected arguments: ${values.join(" ")}`);
}

function serviceEnvironment() {
  return serviceEnvironmentNames.flatMap((name) => {
    const value = process.env[name];
    return typeof value === "string" && value.length > 0 ? [[name, value]] : [];
  });
}

function serviceLogPath() {
  return join(profileRoot(), "logs", "service.log");
}

function shellEnvironmentStatusPath() {
  return join(profileRoot(), "logs", "service-environment.json");
}

function profileRoot() {
  const override = process.env.PROMI_PROFILE_HOME?.trim();
  return override
    ? resolve(override)
    : join(homedir(), process.env.PROMI_PROFILE_DIRNAME?.trim() || ".promi");
}

function launchdDomain() {
  if (typeof process.getuid !== "function") throw new Error("Could not determine the user id");
  return `gui/${String(process.getuid())}`;
}

function launchdPlistPath(label = launchdLabel) {
  return join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
}

function systemdUnitPath() {
  return join(homedir(), ".config", "systemd", "user", `${serviceName}.service`);
}

function writeAtomic(path, contents, mode) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, contents, { encoding: "utf8", mode });
  renameSync(temporary, path);
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error instanceof Error && "code" in error && error.code === "EPERM");
  }
}

function xmlEscape(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function systemdQuote(value) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$")}"`;
}

function printVersion() {
  process.stdout.write(`${versionLine(readInstallIdentity(bundleRoot))}\n`);
}

function printHelp() {
  process.stdout.write(`Usage: promi <command> [options]

Commands:
  start [options]         Run Promi in the foreground
  start:bg [options]      Run Promi as a per-user background service (starts again after reboots)
  stop                    Stop and remove the background service
  logs                    Follow background-service logs
  status                  Show whether this Promi bundle is running
  version                 Show which Promi version this is
  upgrade                 Install the newest release (restarts the background service if it runs)
  rollback                Switch back to the release the last upgrade replaced
  backups                 List copies of the profile database made before upgrades
  restore-backup <name>   Put one of those copies back (stop Promi first)
  prune-backups [--keep N]  Delete all but the newest N copies (default 3; stop Promi first)

Start options (in a terminal, Promi asks about anything you leave out):
  --tailscale             Open Promi from your own Tailscale devices over HTTPS (default when Tailscale is running)
  --local                 Open Promi only on this computer, at http://127.0.0.1
  --port <number>         Port to use (default 1337)
  --new-password          Choose a new password before starting
  --yes, -y               Do not ask; use the options given and the defaults
`);
}
