import { appendFileSync, watch } from "node:fs";
import { join, resolve } from "node:path";

import {
  APP_ID,
  APP_NAME,
  createAppPaths,
  ENV_OPERATING_ENVIRONMENT,
} from "@promi/config";
import { CORE_CONNECTION_CHANNEL } from "@promi/protocol";
import { BrowserWindow, app, dialog, ipcMain, shell, systemPreferences } from "electron";

import { CoreSupervisor } from "./core-supervisor.js";
import { ElectronCapabilityServer } from "./electron-capability.js";
import { appMediaDevice, appPageMatcher, coreHasAudioAction } from "./media-permissions.js";
// Plain ESM is also used by the Node browser launcher and packaged CLI.
// Actual shared launcher authentication API has adjacent declarations.
import { PasswordGate, consumePasswordVerifier } from "../../scripts/password-auth.mjs";

let electronSession: string | undefined;

let mainWindow: BrowserWindow | undefined;
let supervisor: CoreSupervisor | undefined;
let electronCapability: ElectronCapabilityServer | undefined;
let quitting = false;
let restartAttempt = 0;
let restartTimer: NodeJS.Timeout | undefined;
let stableCoreTimer: NodeJS.Timeout | undefined;
let startCoreInFlight: Promise<void> | undefined;

const CORE_RESTART_BASE_MS = 500;
const CORE_RESTART_MAX_MS = 30_000;
const CORE_STABLE_AFTER_MS = 30_000;

function log(line: string): void {
  const entry = `${new Date().toISOString()} ${line}\n`;
  try {
    appendFileSync(join(createAppPaths().logsDir, "main.log"), entry);
  } catch {
    // Logging must never prevent the window from starting.
  }
  if (!app.isPackaged) process.stdout.write(entry);
}

function coreEntryPath(): string {
  if (process.env.PROMI_CORE_ENTRY) return resolve(process.env.PROMI_CORE_ENTRY);
  if (app.isPackaged) return join(process.resourcesPath, "core", "dist", "serve.mjs");
  return resolve(__dirname, "../../../..", "packages/core/dist/serve.mjs");
}

function appIconPath(): string {
  if (app.isPackaged) return join(process.resourcesPath, "icon.png");
  return resolve(__dirname, "../../build/icon.png");
}

/** Never give plugin pages, child frames, or subsequent camera requests a saved grant. */
function restrictMediaAccess(window: BrowserWindow, isAppPage: (url: string) => boolean): void {
  const contents = window.webContents;
  let audioActionSeen = false;
  contents.session.setPermissionRequestHandler((requester, permission, callback, details) => {
    const request = {
      permission,
      ...("mediaTypes" in details && details.mediaTypes ? { mediaTypes: details.mediaTypes } : {}),
      isMainFrame: details.isMainFrame,
      requestingUrl: details.requestingUrl,
    };
    const device = requester === contents && appMediaDevice(request, isAppPage);
    if (!device) { callback(false); return; }
    if (device === "camera") {
      const page = contents.getURL();
      const current = () => !contents.isDestroyed() && contents.getURL() === page && isAppPage(page);
      void dialog.showMessageBox(window, {
        type: "question", message: "Allow Promi to use your camera for a photo?",
        detail: "Only the photo you choose to attach will be added to your draft.",
        buttons: ["Cancel", "Allow camera"], defaultId: 0, cancelId: 0,
      }).then(async ({ response }) => {
        if (response !== 1 || !current()) return false;
        return process.platform !== "darwin" || await systemPreferences.askForMediaAccess("camera");
      }).then(allowed => callback(allowed && current()), () => callback(false));
      return;
    }
    void coreHasAudioAction(supervisor?.connection)
      .then(async (available) => {
        audioActionSeen = available;
        if (!available) return false;
        if (process.platform !== "darwin") return true;
        return systemPreferences.askForMediaAccess("microphone");
      })
      .then(callback)
      .catch(() => callback(false));
  });
  contents.session.setPermissionCheckHandler((requester, permission, _origin, details) =>
    requester === contents && audioActionSeen && permission === "media" && details.mediaType === "audio"
      && details.isMainFrame && details.requestingUrl !== undefined && isAppPage(details.requestingUrl));
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1_240,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: APP_NAME,
    icon: appIconPath(),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: "#0e1116",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      plugins: true,
    },
  });

  restrictMediaAccess(window, appPageMatcher({
    ...(process.env.ELECTRON_RENDERER_URL ? { devServerUrl: process.env.ELECTRON_RENDERER_URL } : {}),
    rendererIndexPath: join(__dirname, "../renderer/index.html"),
  }));
  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (devServerUrl) void window.loadURL(devServerUrl);
  else void window.loadFile(join(__dirname, "../renderer/index.html"));
  return window;
}

function coreEnvironment(): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
    [ENV_OPERATING_ENVIRONMENT]: "electron",
  };
}

function startCore(): Promise<void> {
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = undefined;
  }
  if (startCoreInFlight) return startCoreInFlight;
  startCoreInFlight = startCoreOnce().finally(() => {
    startCoreInFlight = undefined;
  });
  return startCoreInFlight;
}

async function startCoreOnce(): Promise<void> {
  supervisor = new CoreSupervisor({
    entry: coreEntryPath(),
    env: coreEnvironment(),
    onLog: log,
    onUnexpectedExit: scheduleCoreRestart,
  });
  await supervisor.start();
  if (stableCoreTimer) clearTimeout(stableCoreTimer);
  stableCoreTimer = setTimeout(() => {
    restartAttempt = 0;
    stableCoreTimer = undefined;
  }, CORE_STABLE_AFTER_MS);
  stableCoreTimer.unref();
}

/** Restart a crashing core with bounded backoff instead of spinning and reloading the window. */
function scheduleCoreRestart(): void {
  if (quitting || restartTimer) return;
  if (stableCoreTimer) {
    clearTimeout(stableCoreTimer);
    stableCoreTimer = undefined;
  }
  const delay = Math.min(CORE_RESTART_BASE_MS * 2 ** restartAttempt, CORE_RESTART_MAX_MS);
  restartAttempt += 1;
  log(`Restarting Promi core in ${delay}ms`);
  restartTimer = setTimeout(() => {
    restartTimer = undefined;
    void startCore()
      .then(() => mainWindow?.reload())
      .catch((error: unknown) => {
        log(`Could not restart Promi core: ${String(error)}`);
        scheduleCoreRestart();
      });
  }, delay);
  restartTimer.unref();
}

function watchCoreSources(): void {
  if (app.isPackaged) return;
  const root = resolve(__dirname, "../../../..");
  let timer: NodeJS.Timeout | undefined;
  let pending: "reload" | "restart" = "reload";

  const schedule = (action: "reload" | "restart"): void => {
    if (action === "restart") pending = "restart";
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const actionToRun = pending;
      pending = "reload";
      if (actionToRun === "restart") {
        void supervisor
          ?.stop()
          .then(startCore)
          .then(() => mainWindow?.reload())
          .catch((error: unknown) => log(`Could not restart rebuilt core: ${String(error)}`));
        return;
      }
      const connection = supervisor?.connection;
      if (!connection) return;
      const url = new URL("/app/reload", connection.httpOrigin);
      url.searchParams.set("token", connection.token);
      void fetch(url, { method: "POST" }).catch((error: unknown) =>
        log(`Could not reload rebuilt extensions: ${String(error)}`),
      );
    }, 1_000);
  };

  try {
    watch(resolve(root, "packages/core/src"), { recursive: true }, () => schedule("restart"));
    watch(resolve(root, "packages/protocol/src"), { recursive: true }, () => schedule("restart"));
  } catch (error) {
    log(`Could not watch core sources: ${String(error)}`);
  }
}

app.setName(APP_NAME);
if (process.platform === "darwin") app.setAboutPanelOptions({ applicationName: APP_NAME });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const passwordGate = new PasswordGate(consumePasswordVerifier());
  app.on("second-instance", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  app.whenReady().then(async () => {
    if (process.platform === "win32") app.setAppUserModelId(APP_ID);
    if (process.platform === "darwin" && app.dock) app.dock.setIcon(appIconPath());
    ipcMain.handle(CORE_CONNECTION_CHANNEL, (event, password: unknown) => {
      if (event.sender !== mainWindow?.webContents) throw new Error("unauthorized_renderer");
      if (password !== undefined && passwordGate.enabled) {
        electronSession = passwordGate.authenticate(password, "electron");
      }
      if (!passwordGate.authorized(electronSession)) throw new Error("password_required");
      const connection = supervisor?.connection;
      if (!connection) throw new Error("Promi core is not connected");
      return connection;
    });

    try {
      electronCapability = new ElectronCapabilityServer(() => mainWindow);
      await electronCapability.start();
      process.env.PROMI_ELECTRON_CALLBACK_URL = electronCapability.url;
      process.env.PROMI_ELECTRON_CALLBACK_TOKEN = electronCapability.bearerToken;
      await startCore();
      watchCoreSources();
      mainWindow = createWindow();
    } catch (error) {
      log(`Promi core failed to start: ${String(error)}`);
      scheduleCoreRestart();
      mainWindow = createWindow();
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    if (restartTimer) clearTimeout(restartTimer);
    if (stableCoreTimer) clearTimeout(stableCoreTimer);
    event.preventDefault();
    void Promise.all([supervisor?.stop(), electronCapability?.close()]).finally(() => app.quit());
  });
}
