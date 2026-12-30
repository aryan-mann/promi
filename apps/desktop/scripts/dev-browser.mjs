import { isAppPagePath } from "./app-routes.mjs";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  watch,
} from "node:fs";
import { createServer as createNetServer, isIP } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createLifecycleSupervisor } from "./lifecycle-supervisor.mjs";
import { createCoreReadinessReader } from "./lifecycle-process.mjs";
import { PasskeyLogin, withPasskeys } from "./remote-passkeys.mjs";
import { setSessionCookie } from "./password-auth.mjs";
import { createProductionBrowser, lifecycleRequest } from "./lifecycle-browser.mjs";
import { createPwaIdentity } from "./pwa-identity.mjs";
import { createBrowserSharing } from "./tailscale-sharing-host.mjs";
import { createSharingRequest } from "./tailscale-sharing.mjs";
import { guardPrivateCredentials } from "./private-credentials-wire.mjs";
import { guardComputerRequests } from "./computer-wire.mjs";

import { configureDevelopmentProfile } from "./development-profile.mjs";
import { prepareNativeBrowserProfile, releaseNativeBrowserProfile, browserOwnsNativeLauncherSignals } from "./native-profile-launcher.mjs";
import { createTranscriptDebugMiddleware } from "./transcript-debug.mjs";
import { registerRuntimeInstance } from "./runtime-manifest.mjs";
import { PasswordGate, requirePasswordVerifier, createBrowserPasswordMiddleware, sessionCookie, passwordProfileRoot } from "./password-auth.mjs";
import { isOwnedTailscalePeer, localTailscaleOwnerId } from "./tailscale-owner.mjs";
import { createTailscaleWhoisCache, runTailscaleCommand as runTailscaleBinary } from "./tailscale-whois.mjs";

const desktopDir = resolve(import.meta.dirname, "..");
const workspaceRoot = resolve(desktopDir, "../..");
const demo = process.argv.slice(2).includes("--demo");
const tailscaleMode = demo || process.argv.slice(2).includes("--tailscale");
if (demo) {
  if (process.argv.length !== 3) throw new Error("Demo runs only in Tailscale development mode. Use pnpm demo.");
  const { checkDemoHome } = await import("../../../packages/core/test/demo-home.mjs");
  checkDemoHome();
  process.stdout.write("Promi demo · Tailscale owner only, no separate password · scripted replies, live edits, temporary data. Ctrl+C stops and deletes this profile.\n");
}
const coreEntry = resolve(workspaceRoot, demo ? "packages/core/test/demo-profile.mjs" : "packages/core/dist/serve.mjs");
const rendererRoot = resolve(desktopDir, "src/renderer");
const rendererOutput = resolve(desktopDir, "out/renderer");
const promiWordmark = `:::::::::  :::::::::   ::::::::  ::::    ::::  :::::::::::
:+:    :+: :+:    :+: :+:    :+: +:+:+: :+:+:+     :+:
+:+    +:+ +:+    +:+ +:+    +:+ +:+ +:+:+ +:+     +:+
+#++:++#+  +#++:++#:  +#+    +:+ +#+  +:+  +#+     +#+
+#+        +#+    +#+ +#+    +#+ +#+       +#+     +#+
#+#        #+#    #+# #+#    #+# #+#       #+#     #+#
###        ###    ###  ########  ###       ### ###########`;
const colorOutput = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code, text) => colorOutput ? `\x1b[${code}m${text}\x1b[0m` : text;

/** The startup banner: wordmark, then each labelled address. */
function readyBanner(heading, addresses) {
  const width = Math.max(...addresses.map(([label]) => label.length)) + 1;
  const lines = addresses.map(([label, url]) => `  ${paint("2", `${label}:`.padEnd(width + 1))}${paint("1;36", url)}`);
  return `\n${paint("35", promiWordmark)}\n\n${heading}\n${lines.join("\n")}\n\n${paint("2", "Press Ctrl+C to stop.")}\n`;
}
const productionMode = process.argv.slice(2).includes("--production");
const rebuildOnStart = process.argv.slice(2).includes("--rebuild");
const managedProduction = productionMode && !existsSync(resolve(workspaceRoot, "RELEASE.json")) && existsSync(resolve(workspaceRoot, "pnpm-workspace.yaml"));
if (rebuildOnStart && !managedProduction) {
  process.stderr.write("Fresh rebuild requires a production web launcher from the source checkout.\n");
  process.exit(1);
}
if (!productionMode) configureDevelopmentProfile();
let passwordGate;
try {
  // Genuine strict format admission AND the parent-owned launcher writer lease
  // precede every password/runtime/lifecycle/PWA write, through final stopped metadata.
  await prepareNativeBrowserProfile(workspaceRoot);
  // Keep the opt-out scoped to this disposable browser gate, never to its core or other launches.
  const gateEnv = demo && tailscaleMode ? { PROMI_NO_PASS: "1" } : process.env;
  passwordGate = new PasswordGate(await requirePasswordVerifier(gateEnv));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
const openBrowser = process.argv.slice(2).includes("--open") && !tailscaleMode;
const transcriptDebugEnabled = !tailscaleMode &&
  (!productionMode || process.env.PROMI_TRANSCRIPT_DEBUG === "1");
const logPrefix = productionMode
  ? tailscaleMode
    ? "tailscale"
    : "browser"
  : tailscaleMode
    ? "tailscale-dev"
    : "browser-dev";
const tailscaleHttpsPort = tailscaleListenPort();
const macTailscaleBinary = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const tailscaleBinary =
  process.env.TAILSCALE_BIN?.trim() ||
  (process.platform === "darwin" && existsSync(macTailscaleBinary)
    ? macTailscaleBinary
    : "tailscale");
// Tailnet access is always limited to the account that owns this server node.
// A launcher environment variable cannot widen this boundary.

let connection;
let core;
let tailscaleAddress;
let tailscaleHostname;
let tailscaleOwnerId;
let tailscaleTls;
let vite;
let viteHost = "127.0.0.1";
let vitePort = browserListenPort();
let shuttingDown = false;
let restartTimer;
let pendingAction = "reload";
const intentionalExits = new WeakSet();
const fileWatchers = [];
const readTailscaleWhois = createTailscaleWhoisCache({ lookup: loadTailscaleWhois });
const authorizedTailscaleAddresses = new Set();
let buildWatcher;
let runtimeRegistration;
let lifecycleSupervisor;
let sharingController;
// Launcher-owned path mirrors AppPaths.pwaIdentityDir; never store host settings in a build slot.
const pwaIdentity = createPwaIdentity({
  directory: join(passwordProfileRoot(), "pwa-identities"),
  origin: browserPublicOrigin,
  rendererOutput: () => lifecycleSupervisor?.active()?.rendererOutput ??
    (productionMode ? rendererOutput : join(rendererRoot, "public")),
  authorized: authorizedPasswordRequest,
  generation: () => lifecycleSupervisor?.active()?.id,
  defaultName: productionMode ? "Promi" : "Promi (Dev)",
});
if (tailscaleMode) {
  try {
    const identity = await readTailscaleIdentity();
    tailscaleHostname = identity.hostname;
    tailscaleAddress = identity.address;
    tailscaleOwnerId = identity.ownerId;
    viteHost = tailscaleAddress;
    vitePort = tailscaleHttpsPort;
    tailscaleTls = await readTailscaleCertificate(tailscaleHostname);
  } catch (error) {
    process.stderr.write(
      `[${logPrefix}] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

try {
  // Profile-wide atomic ownership must precede the registry's diagnostic check/write.
  if (managedProduction) {
    lifecycleSupervisor = await createLifecycleSupervisor({
      root: resolve(passwordProfileRoot(), "lifecycle"),
      profileRoot: passwordProfileRoot(),
      repositoryRoot: workspaceRoot,
      onState(state) {
        runtimeRegistration?.markApplication({
          supervisorPid: state.supervisorPid,
          applicationPid: state.applicationPid,
          generation: state.generation,
          phase: state.job?.phase ?? "idle",
        });
        if (["stopping", "starting", "publishing"].includes(state.job?.phase)) vite?.closeConnections?.();
      },
    });
  }
  runtimeRegistration = registerRuntimeInstance({
    repositoryRoot: workspaceRoot,
    mode: productionMode ? "production" : "development",
    surface: "web",
    exposure: tailscaleMode ? "tailscale" : "local",
    launchCommand: demo ? "pnpm demo" : productionMode
      ? process.env.PROMI_LAUNCH_COMMAND?.trim() ||
        (tailscaleMode
          ? rebuildOnStart ? "pnpm start:tailscale:fresh" : "pnpm start:tailscale"
          : rebuildOnStart ? "pnpm start:fresh" : "pnpm start")
      : tailscaleMode
        ? "pnpm dev:tailscale"
        : "pnpm dev",
  });
} catch (error) {
  process.stderr.write(
    `[${logPrefix}] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  await lifecycleSupervisor?.close();
  process.exit(1);
}

// Own signals before Vite registers its process-exiting preview/dev callbacks.
// Shutdown closes our actual Vite instance synchronously before its first await,
// retiring that instance's callback before Vite's shared signal dispatcher runs.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => void shutdown(0));
}
browserOwnsNativeLauncherSignals();

try {
  if (!managedProduction) {
    if (!productionMode) await startCoreBuildWatcher();
    const portReservation = await reserveFrontendPort();
    try {
      await startCore();
    } finally {
      await closeServer(portReservation);
    }
  }
} catch (error) {
  process.stderr.write(
    `[${logPrefix}] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  await shutdown(1);
}

try {
  vite = managedProduction ? await startProductionBrowser() : productionMode ? await startVitePreview() : await startVite();
  runtimeRegistration.markRunning({
    origin: tailscaleMode ? tailscalePublicOrigin() : `http://${viteHost}:${String(vitePort)}`,
    port: vitePort,
  });
} catch (error) {
  process.stderr.write(
    `[${logPrefix}] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  await shutdown(1);
}

async function startVite() {
  if (!connection) throw new Error("Cannot start browser development without a core connection");
  const { createServer: createViteServer } = await import("vite");
  const [{ default: react }, { default: tailwindcss }] = await Promise.all([
    import("@vitejs/plugin-react"),
    import("@tailwindcss/vite"),
  ]);
  const server = await createViteServer({
    configFile: false,
    root: resolve(desktopDir, "src/renderer"),
    plugins: [
      react(),
      tailwindcss(),
      browserCspPlugin(),
      ...(tailscaleMode ? [tailscaleIdentityPlugin()] : []),
      passwordGatePlugin(),
      connectionPlugin(),
      pwaIdentityPlugin(),
    ],
    resolve: {
      alias: {
        "@": resolve(desktopDir, "src/renderer"),
      },
    },
    clearScreen: false,
    server: {
      host: viteHost,
      port: vitePort,
      strictPort: true,
      open: openBrowser,
      ...(demo ? { cors: false } : {}),
      ...(tailscaleMode
        ? {
            allowedHosts: [tailscaleHostname],
            https: tailscaleTls,
            proxy: {
              "^/app/socket\\.io(?:/|\\?|$)": coreProxy({ ws: true }),
              "^/app(?:/|\\?|$)": coreProxy(),
              "^/health(?:/|\\?|$)": coreProxy(),
              "^/pi(?:/|\\?|$)": coreProxy({ ws: true }),
              "^/callback(?:\\?|$)": {
                target: "http://127.0.0.1:19876",
                changeOrigin: true,
              },
            },
          }
        : { proxy: { "^/app/design-assets/": coreProxy() } }),
    },
  });
  if (demo) guardDemoUpgrades(server.httpServer);
  await server.listen();
  server.printUrls();
  if (tailscaleMode) {
    process.stdout.write(
      `[${logPrefix}] https://${tailscaleHostname}:${String(tailscaleHttpsPort)}/\n`,
    );
  }
  return server;
}

// Compiled distributions retain their existing Vite preview path. They have no
// local checkout to rebuild and report unsupported lifecycle through connectionPlugin.
async function startVitePreview() {
  if (!connection) throw new Error("Cannot start the browser server without a core connection");
  const { preview: createVitePreview } = await import("vite");
  const server = await createVitePreview({
    configFile: false,
    root: desktopDir,
    plugins: [
      ...(tailscaleMode ? [tailscaleIdentityPlugin()] : []),
      passwordGatePlugin(),
      connectionPlugin(),
      pwaIdentityPlugin(),
    ],
    build: { outDir: rendererOutput },
    preview: {
      host: viteHost, port: vitePort, strictPort: true,
      ...(tailscaleMode ? { allowedHosts: [tailscaleHostname], https: tailscaleTls } : {}),
      proxy: {
        "^/app/socket\\.io(?:/|\\?|$)": coreProxy({ ws: true }),
        "^/app(?:/|\\?|$)": coreProxy(),
        "^/health(?:/|\\?|$)": coreProxy(),
        "^/pi(?:/|\\?|$)": coreProxy({ ws: true }),
        "^/callback(?:\\?|$)": { target: "http://127.0.0.1:19876", changeOrigin: true },
      },
    },
  });
  process.stdout.write(readyBanner("Ready at:", [[tailscaleMode ? "Tailscale" : "Local", `${browserPublicOrigin()}/`]]));
  return server;
}

async function startProductionBrowser() {
  let sharingReason = "Remote access settings require the local production browser launcher. Keep this server local with pnpm start, then enable Tailscale Serve in Settings.";
  if (managedProduction && !tailscaleMode && passwordGate.enabled) {
    try {
      sharingController = await createBrowserSharing({
        profileRoot: passwordProfileRoot(), binary: tailscaleBinary,
        supervisor: lifecycleSupervisor, rendererOutput, passwordGate,
      });
    } catch {
      // Bad optional sharing state must not prevent local recovery or start another core.
      sharingReason = "Remote access settings could not be loaded. Inspect the private sharing configuration while keeping local access available.";
    }
  } else if (!passwordGate.enabled) {
    sharingReason = "Remote access requires Promi password login. A password-free launcher cannot enable sharing.";
  }
  const server = createProductionBrowser({
    supervisor: lifecycleSupervisor,
    getConnection: () => connection,
    rendererOutput,
    pwaIdentity,
    hostRequest: createSharingRequest({
      controller: sharingController, origin: browserPublicOrigin,
      authorized: (request) => passwordGate.enabled && authorizedPasswordRequest(request),
      generation: () => lifecycleSupervisor?.active()?.id,
      reason: sharingReason,
    }),
    origin: browserPublicOrigin,
    tls: tailscaleTls,
    authorize: tailscaleMode ? authorizeTailscaleRequest : async () => true,
    passwordAuthorized: authorizedPasswordRequest,
    guardWebSocket: (request, socket, disconnect) => passwordGate.protectSocket(
      sessionCookie(request, tailscaleMode, browserPublicOrigin()), socket, disconnect,
    ),
    passwordMiddleware: withPasskeys(
      createBrowserPasswordMiddleware(passwordGate, { secure: tailscaleMode, origin: browserPublicOrigin }),
      tailscaleMode && passwordGate.enabled ? new PasskeyLogin(passwordProfileRoot(), passwordGate) : undefined,
      browserPublicOrigin, setSessionCookie),
    debugMiddleware: createTranscriptDebugMiddleware({
      enabled: transcriptDebugEnabled,
      getConnection: () => lifecycleSupervisor ? lifecycleSupervisor.connection() : connection,
      getOrigin: browserPublicOrigin,
    }),
    unsupportedReason: "Packaged applications do not contain local build sources. Restart from your terminal or process manager.",
  });
  await server.listen({ host: viteHost, port: vitePort });
  process.stdout.write(readyBanner("Ready at:", [
    [tailscaleMode ? "Tailscale" : "Local", `${browserPublicOrigin()}/`],
    ["Recovery", `${browserPublicOrigin()}/__supervisor`],
  ]));
  return server;
}

/**
 * Keep the browser port out of the ephemeral pool while the core selects its
 * loopback port. The development port is inside macOS' ephemeral range, so without this
 * reservation the core can occasionally claim it before Vite starts.
 */
function reserveFrontendPort() {
  return new Promise((resolveReservation, reject) => {
    const server = createNetServer();
    const sockets = new Set();
    const handleError = (error) => reject(error);
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.destroy();
    });
    server.once("error", handleError);
    server.listen({ host: viteHost, port: vitePort, exclusive: true }, () => {
      server.off("error", handleError);
      resolveReservation({ server, sockets });
    });
  });
}

function closeServer({ server, sockets }) {
  for (const socket of sockets) socket.destroy();
  return new Promise((resolveClose, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolveClose();
    });
  });
}

function coreProxy(options = {}) {
  if (!connection) throw new Error("Cannot proxy without a core connection");
  const proxyOptions = {
    target: connection.httpOrigin,
    changeOrigin: true,
    // The authenticated proxy is the core's loopback client; do not forward the remote page origin.
    headers: {
      Origin: connection.httpOrigin,
    },
    ...options,
  };
  if (options.ws && (tailscaleMode || passwordGate.enabled)) {
    proxyOptions.configure = (proxy) => {
      proxy.on("proxyReqWs", (proxyRequest, request, socket) => {
        if ((!tailscaleMode || authorizedTailscaleWebSocketRequest(request)) && authorizedPasswordRequest(request)) {
          proxyRequest.once("upgrade", (_response, remote) => passwordGate.protectSocket(
            sessionCookie(request, tailscaleMode, browserPublicOrigin()), socket,
            () => { remote.destroy(); socket.destroy(); proxyRequest.destroy(); },
          ));
          return;
        }
        proxyRequest.destroy();
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
      });
    };
  }
  return proxyOptions;
}

async function readTailscaleIdentity() {
  // Only this device: on a large tailnet the full status is megabytes. Older clients without
  // --peers fall back to the full status.
  let result = await runTailscaleCommand(["status", "--json", "--peers=false"]);
  if (result.exitCode !== 0) result = await runTailscaleCommand(["status", "--json"]);
  if (result.exitCode !== 0) {
    throw new Error(
      `Could not read Tailscale status: ${result.stderr.trim() || `exit ${String(result.exitCode)}`}`,
    );
  }
  let status;
  try {
    status = JSON.parse(result.stdout);
  } catch {
    throw new Error("Tailscale status did not return valid JSON");
  }
  const hostname =
    typeof status?.Self?.DNSName === "string"
      ? status.Self.DNSName.toLocaleLowerCase().replace(/\.$/, "")
      : "";
  if (!isTailscaleHostname(hostname)) {
    throw new Error("Tailscale status did not include a valid .ts.net DNS name");
  }
  const addresses = Array.isArray(status?.Self?.TailscaleIPs)
    ? status.Self.TailscaleIPs
    : [];
  const address = addresses.find(
    (value) => typeof value === "string" && isIP(value) === 4 && isTailscaleAddress(value),
  );
  if (!address) {
    throw new Error("Tailscale status did not include a valid Tailnet IPv4 address");
  }
  const ownerId = localTailscaleOwnerId(status);
  if (ownerId === undefined) {
    throw new Error("Tailscale status did not identify this machine's owning user; refusing Tailnet access");
  }
  return { hostname, address, ownerId };
}

async function readTailscaleCertificate(hostname) {
  const directory = mkdtempSync(
    join(tmpdir(), "promi-tailscale-certificate-"),
  );
  const certificateFile = join(directory, "certificate.pem");
  const privateKeyFile = join(directory, "private-key.pem");
  try {
    const result = await runTailscaleCommand([
      "cert",
      `--cert-file=${certificateFile}`,
      `--key-file=${privateKeyFile}`,
      hostname,
    ], { timeoutMs: 120_000 });
    if (result.exitCode !== 0) {
      throw new Error(
        `Could not obtain a Tailscale certificate: ${result.stderr.trim() || `exit ${String(result.exitCode)}`}`,
      );
    }
    return {
      cert: readFileSync(certificateFile),
      key: readFileSync(privateKeyFile),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function tailscaleListenPort() {
  const raw = process.env.PROMI_TAILSCALE_PORT?.trim();
  if (!raw) return productionMode ? 1_337 : 56_667;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      `PROMI_TAILSCALE_PORT must be an integer between 1 and 65535, got ${raw}`,
    );
  }
  return port;
}

function browserListenPort() {
  if (tailscaleMode) return tailscaleHttpsPort;
  const raw = process.env.PROMI_PORT?.trim();
  if (!raw) return productionMode ? 1_337 : 55_556;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PROMI_PORT must be an integer between 1 and 65535, got ${raw}`);
  }
  return port;
}

function isTailscaleHostname(value) {
  if (value.length === 0 || value.length > 253 || !value.endsWith(".ts.net")) {
    return false;
  }
  return value
    .split(".")
    .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function runTailscaleCommand(args, options = {}) {
  return runTailscaleBinary(tailscaleBinary, args, { ...options, cwd: workspaceRoot, env: process.env });
}

function authorizedPasswordRequest(request) {
  return passwordGate.authorized(sessionCookie(request, tailscaleMode, browserPublicOrigin()));
}

function passwordGatePlugin() {
  const configure = (server) => {
    server.middlewares.use(createBrowserPasswordMiddleware(passwordGate, {
      secure: tailscaleMode,
      origin: browserPublicOrigin,
    }));
  };
  return { name: "promi-password-gate", configureServer: configure, configurePreviewServer: configure };
}

function tailscaleIdentityPlugin() {
  const configure = (server) => {
    server.middlewares.use((request, response, next) => {
      void authorizeTailscaleRequest(request)
        .then((authorized) => {
          if (authorized) {
            next();
            return;
          }
          response.writeHead(401, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          });
          response.end(JSON.stringify({ error: "tailscale_identity_required" }));
        })
        .catch((error) => {
          process.stderr.write(
            `[${logPrefix}] identity lookup failed: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          response.writeHead(503, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          });
          response.end(JSON.stringify({ error: "tailscale_identity_unavailable" }));
        });
    });
  };
  return {
    name: "promi-tailscale-identity",
    configureServer: configure,
    configurePreviewServer: configure,
  };
}

// Vite's hot reload and proxy upgrades skip HTTP middleware. Gate both before
// listening, including fresh owner lookup after the normal whois TTL expires.
function guardDemoUpgrades(server) {
  const handlers = server.listeners("upgrade");
  if (!handlers.length) throw new Error("Missing demo WebSocket handlers");
  for (const handler of handlers) server.off("upgrade", handler);
  server.on("upgrade", (request, socket, head) => {
    socket.once("error", () => socket.destroy());
    void authorizeTailscaleRequest(request).then((authorized) => {
      if (!authorized || socket.destroyed) return socket.destroy();
      for (const handler of handlers) handler.call(server, request, socket, head);
    }).catch(() => socket.destroy());
  });
}

async function authorizeTailscaleRequest(request) {
  if (demo) {
    const { host, origin } = new URL(tailscalePublicOrigin());
    const headers = request.headers;
    if ((headers.host ?? headers[":authority"]) !== host ||
        (headers[":authority"] !== undefined && headers[":authority"] !== host) ||
        (headers.origin !== undefined && headers.origin !== origin)) return false;
  }
  const address = tailscaleRemoteAddress(request);
  if (!address) return false;
  const identity = await readTailscaleWhois(address);
  if (!identity) return false;
  const authorized = isOwnedTailscalePeer(tailscaleOwnerId, identity);
  if (authorized) authorizedTailscaleAddresses.add(address);
  else authorizedTailscaleAddresses.delete(address);
  return Boolean(authorized);
}

function authorizedTailscaleWebSocketRequest(request) {
  const address = tailscaleRemoteAddress(request);
  return Boolean(address && authorizedTailscaleAddresses.has(address));
}

function tailscaleRemoteAddress(request) {
  const raw = request.socket.remoteAddress;
  if (!raw) return undefined;
  const address = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  return isTailscaleAddress(address) ? address : undefined;
}

function isTailscaleAddress(address) {
  if (isIP(address) === 4) {
    const [first, second] = address.split(".").map(Number);
    return first === 100 && second >= 64 && second <= 127;
  }
  return (
    isIP(address) === 6 &&
    address.toLocaleLowerCase().startsWith("fd7a:115c:a1e0:")
  );
}

async function loadTailscaleWhois(address) {
  const result = await runTailscaleCommand(["whois", "--json", address]);
  if (result.exitCode !== 0) return undefined;
  let identity;
  try {
    identity = JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
  if (!identity?.Node || typeof identity.Node.Name !== "string") {
    return undefined;
  }
  return identity;
}

if (!productionMode) watchSources();

// Bind the stable host first: startup/build failure remains inspectable at the same endpoint.
if (lifecycleSupervisor) void lifecycleSupervisor.initialize({ rebuild: rebuildOnStart });

/**
 * Serve the current per-launch connection from Vite itself.
 *
 * The value stays dynamic so a restarted core can choose a new port and token
 * without restarting Vite; a full browser reload fetches the replacement.
 */
function connectionPlugin() {
  const configure = (server) => {
    server.middlewares.use((request, response, next) => {
      if (!guardPrivateCredentials(request, response, browserPublicOrigin()) && !guardComputerRequests(request, response, browserPublicOrigin())) next();
    });
    server.middlewares.use((request, response, next) => {
      void lifecycleRequest(request, response, {
        origin: browserPublicOrigin,
        authorized: authorizedPasswordRequest,
        reason: productionMode
          ? "Compiled distributions do not support in-app application maintenance. Use your existing launcher."
          : "Development uses watchers and HMR. App maintenance is supported only in repository production browser launches.",
      }).then((handled) => { if (!handled) next(); }).catch(next);
    });
    server.middlewares.use(createTranscriptDebugMiddleware({
      enabled: transcriptDebugEnabled,
      getConnection: () => connection,
      getOrigin: browserPublicOrigin,
    }));
    server.middlewares.use((request, response, next) => {
      if (request.method !== "GET" || request.url?.split("?")[0] !== "/__promi/connection") {
        next();
        return;
      }
      if (!connection) {
        response.writeHead(503, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "core_unavailable" }));
        return;
      }
      let exposedConnection = connection;
      if (productionMode || tailscaleMode) {
        const origin = browserPublicOrigin();
        exposedConnection = {
          httpOrigin: origin,
          webSocketUrl: `${origin.replace(/^http:/, "ws:").replace(/^https:/, "wss:")}/pi`,
          token: connection.token,
          serverId: connection.serverId,
        };
      }
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(exposedConnection));
    });
  };
  return {
    name: "promi-core-connection",
    configureServer: configure,
    configurePreviewServer: configure,
  };
}

function tailscalePublicOrigin() {
  if (!tailscaleHostname) throw new Error("invalid_tailscale_host");
  return `https://${tailscaleHostname}:${String(tailscaleHttpsPort)}`;
}

function browserPublicOrigin() {
  return tailscaleMode
    ? tailscalePublicOrigin()
    : `http://${viteHost}:${String(vitePort)}`;
}

/** Apply host-owned identity in development and the compiled browser preview. */
function pwaIdentityPlugin() {
  const configure = (server, preview) => {
    server.middlewares.use((request, response, next) => {
      void (async () => {
        if (await pwaIdentity.request(request, response)) return;
        // Vite preview does not run transformIndexHtml. Customize only known SPA pages,
        // after the normal Tailnet/password/debug middleware, never missing assets or APIs.
        const path = request.url?.split("?")[0];
        const page = path === "/index.html" || (path !== undefined && isAppPagePath(path));
        if (preview && page && ["GET", "HEAD"].includes(request.method)) {
          const html = await pwaIdentity.page(readFileSync(join(rendererOutput, "index.html"), "utf8"));
          response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          response.end(request.method === "HEAD" ? undefined : html);
          return;
        }
        next();
      })().catch(next);
    });
  };
  return {
    name: "promi-pwa-identity",
    transformIndexHtml: { order: "post", handler: (html) => pwaIdentity.page(html) },
    configureServer: (server) => configure(server, false),
    configurePreviewServer: (server) => configure(server, true),
  };
}

/** Vite's development refresh hook needs inline scripts; this host has no preload bridge. */
function browserCspPlugin() {
  const connect = tailscaleMode
    ? `connect-src 'self' https://${tailscaleHostname}:* wss://${tailscaleHostname}:* http://127.0.0.1:* ws://127.0.0.1:*`
    : `connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*`;
  const policy = `default-src 'none'; script-src 'self' 'unsafe-inline'; worker-src 'self'; manifest-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; frame-src 'self' http://127.0.0.1:*; object-src blob:; ${connect}`;
  return {
    name: "promi-browser-csp",
    transformIndexHtml(html) {
      return html.replace(
        /content="default-src 'none';[^"]+"/,
        `content="${policy}"`,
      );
    },
  };
}

/**
 * Start the long-lived core watcher and wait for its initial bundle before the
 * core imports `dist/`. Vite's watch mode builds immediately, so a separate
 * one-shot build would only compile the same sources twice.
 */
function startCoreBuildWatcher() {
  return new Promise((resolveInitialBuild, reject) => {
    const child = spawn(
      "pnpm",
      ["--filter", "@promi/core", "exec", "vite", "build", "--watch"],
      { cwd: workspaceRoot, stdio: ["ignore", "pipe", "pipe"] },
    );
    buildWatcher = child;

    let initialBuildFinished = false;
    let output = "";
    const timeout = setTimeout(() => {
      reject(new Error("initial core build did not finish within 60 seconds"));
      child.kill("SIGTERM");
    }, 60_000);

    const observe = (chunk, destination) => {
      destination.write(chunk);
      if (initialBuildFinished) return;
      output = `${output}${chunk.toString()}`.slice(-16_384);
      const plainOutput = output.replace(/\u001b\[[0-9;]*m/g, "");
      if (/\bbuilt in \d+(?:\.\d+)?(?:ms|s)\b/i.test(plainOutput)) {
        initialBuildFinished = true;
        clearTimeout(timeout);
        resolveInitialBuild();
      } else if (/error during build|build failed/i.test(plainOutput)) {
        clearTimeout(timeout);
        reject(new Error("initial core build failed"));
        child.kill("SIGTERM");
      }
    };

    child.stdout.on("data", (chunk) => observe(chunk, process.stdout));
    child.stderr.on("data", (chunk) => observe(chunk, process.stderr));
    child.once("error", (error) => {
      clearTimeout(timeout);
      if (!initialBuildFinished) reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      if (!initialBuildFinished) {
        reject(new Error(`core build watcher exited before its first build (${String(code)})`));
      } else if (!shuttingDown) {
        void shutdown(code ?? 1);
      }
    });
  });
}

/**
 * Plugin packages are cloned and installed with git and npm on first start. Drop their funding,
 * update and detached-HEAD notices from the launcher output; the user's own settings win.
 */
function quietPackageInstalls(env) {
  const quiet = { ...env };
  quiet.npm_config_fund ??= "false";
  quiet.npm_config_update_notifier ??= "false";
  if (quiet.GIT_CONFIG_COUNT === undefined) {
    Object.assign(quiet, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "advice.detachedHead", GIT_CONFIG_VALUE_0: "false" });
  }
  return quiet;
}

function startCore() {
  return new Promise((resolveReady, reject) => {
    const child = spawn(process.execPath, [coreEntry], {
      cwd: workspaceRoot,
      env: {
        ...quietPackageInstalls(process.env),
        PROMI_OPERATING_ENVIRONMENT: "web",
        PROMI_TRANSCRIPT_DEBUG: transcriptDebugEnabled ? "1" : "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    core = child;
    const readReady = createCoreReadinessReader();
    let ready = false;
    const timeout = setTimeout(() => {
      failReadiness(new Error("Promi core did not become ready within 30 seconds"));
    }, 30_000);

    function stopReading() {
      child.stdout.off("data", onData);
      clearTimeout(timeout);
    }
    function failReadiness(error) {
      stopReading();
      reject(error);
      child.kill("SIGTERM");
    }
    function onData(chunk) {
      let next;
      try { next = readReady(chunk); }
      catch (error) { failReadiness(error); return; }
      if (!next) return;
      stopReading();
      ready = true;
      connection = next;
      resolveReady();
    }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", onData);
    child.stderr.pipe(process.stderr);
    child.once("error", (error) => {
      stopReading();
      if (!ready) reject(error);
    });
    child.once("exit", (code, signal) => {
      stopReading();
      if (core === child) core = undefined;
      connection = undefined;
      if (!ready) {
        reject(new Error(`Promi core exited before readiness (${String(code)}, ${String(signal)}). A concurrent format probe may briefly own core.lock; no startup was queued. Retry after the launches stop.`));
      } else if (!shuttingDown && !intentionalExits.has(child)) {
        if (productionMode) {
          process.stderr.write(`[${logPrefix}] core exited; stopping\n`);
          void shutdown(code ?? 1);
        } else {
          process.stderr.write("[browser-dev] core exited; restarting\n");
          schedule("restart");
        }
      }
    });
  });
}

function stopCore() {
  const child = core;
  if (!child) return Promise.resolve();
  intentionalExits.add(child);
  return new Promise((resolveStopped) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolveStopped();
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolveStopped();
    });
    child.kill("SIGTERM");
  });
}

function watchSources() {
  fileWatchers.push(
    watch(resolve(workspaceRoot, "packages/core/src"), { recursive: true }, () => schedule("restart")),
  );
  fileWatchers.push(
    watch(resolve(workspaceRoot, "packages/protocol/src"), { recursive: true }, () =>
      schedule("restart"),
    ),
  );
}

function schedule(action) {
  if (action === "restart") pendingAction = "restart";
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    void applyPendingAction().catch((error) => {
      process.stderr.write(`[browser-dev] ${error instanceof Error ? error.message : String(error)}\n`);
    });
  }, 1_000);
}

async function applyPendingAction() {
  const action = pendingAction;
  pendingAction = "reload";
  if (action === "restart") {
    if (tailscaleMode && vite) {
      await vite.close();
      vite = undefined;
    }
    await stopCore();
    await startCore();
    if (tailscaleMode) vite = await startVite();
    else vite?.ws.send({ type: "full-reload" });
    return;
  }

  if (!connection) return;
  const url = new URL("/app/reload", connection.httpOrigin);
  url.searchParams.set("token", connection.token);
  const response = await fetch(url, { method: "POST" });
  if (!response.ok) process.stderr.write(`[browser-dev] extension reload failed (${response.status})\n`);
}

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (restartTimer) clearTimeout(restartTimer);
  for (const watcher of fileWatchers) watcher.close();
  if (buildWatcher) {
    intentionalExits.add(buildWatcher);
    buildWatcher.kill("SIGTERM");
  }
  // Public close() retires Vite's global SIGTERM callback synchronously. Do this
  // BEFORE yielding: otherwise Vite exits the process while core is still closing.
  const frontendClosed = vite?.close();
  // Keep the writer lease even when a shutdown step fails, and still stop the child.
  for (const close of [() => sharingController?.close(), () => lifecycleSupervisor?.close()]) {
    try { await close(); } catch { code = 1; }
  }
  const stopped = await Promise.allSettled([stopCore(), frontendClosed]);
  if (stopped.some(result => result.status === "rejected")) code = 1;
  try {
    runtimeRegistration?.markStopped({ exitCode: code });
  } catch (error) {
    process.stderr.write(
      `[${logPrefix}] could not update runtime manifest: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
  releaseNativeBrowserProfile(); // AFTER all metadata and child shutdown; exit hook is fallback.
  process.exit(code);
}
