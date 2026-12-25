import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  app, autoUpdater, clipboard, dialog, Menu, nativeImage, shell, systemPreferences, Tray,
  type MenuItemConstructorOptions,
} from "electron";

import { releases, repository } from "../../scripts/mac-update.mjs";
import { macUpdate, portPrompt } from "./mac-release.js";

const execute = promisify(execFile);
const info = (message: string, detail: string) => dialog.showMessageBox({ message, detail, type: "info" });

/** Only a native menu action can authorize a download. No update IPC is exposed to web content. */
export function installMacMenu(icon: string, open: () => void, remote: () => void, restart: () => void) {
  const version = app.getVersion();
  let tray: Tray | undefined;
  let stage: "idle" | "checking" | "downloading" | "ready" = "idle";
  let target = version;
  const inApplications = app.isInApplicationsFolder();
  const autoKey = "PromiCheckForUpdates";
  const trayKey = "PromiShowMenuBar";
  const backgroundKey = "PromiRunInBackground";
  let inBackground = false;
  const preference = (key: string) => systemPreferences.getUserDefault(key, "boolean");

  // A running background core always has a visible way to reopen and quit.
  function enterBackground(): boolean {
    if (!tray || !preference(backgroundKey)) return false;
    inBackground = true;
    app.dock?.hide();
    // Electron ignores repeated hide calls within one second. Recheck only
    // while still in the background so a quick reopen always wins.
    setTimeout(() => {
      if (inBackground && app.dock?.isVisible()) app.dock.hide();
    }, 1_100).unref();
    return true;
  }

  function restoreDock(): void {
    if (!inBackground) return;
    inBackground = false;
    void app.dock?.show();
  }

  function copyPrompt(): void {
    clipboard.writeText(portPrompt(target));
    open();
    void info("Porting prompt copied", "Paste it into a Promi chat. You’ll need your original checkout or a saved patch. No files have been shared or changed.");
  }

  function showError(): void {
    stage = "idle";
    refresh();
    void info("Couldn’t prepare the update", "Try again later or check GitHub Releases. Your installed app and plugins are unchanged.");
  }

  async function offerRestart(): Promise<void> {
    const { response } = await dialog.showMessageBox({
      message: `Promi ${target} is ready`,
      detail: "Save edits and finish any active tasks before restarting. If you wait, the update takes effect the next time you open Promi.",
      buttons: ["Restart and Install", "Later"], defaultId: 1, cancelId: 1,
    });
    if (response === 0) restart();
  }

  autoUpdater.on("error", showError);
  autoUpdater.on("update-not-available", () => {
    stage = "idle";
    refresh();
    void info("No newer build available", `You’re using Promi ${version}.`);
  });
  autoUpdater.on("update-downloaded", () => {
    stage = "ready";
    refresh();
    void offerRestart();
  });

  async function check(automatic = false): Promise<void> {
    if (automatic && inBackground) return;
    if (stage === "ready" && !automatic) return offerRestart();
    if (stage !== "idle") return;
    stage = "checking";
    refresh();
    try {
      const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
        redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { Accept: "application/vnd.github+json", "User-Agent": `Promi/${version}` },
      });
      if (response.status === 404) {
        if (!automatic) await info("No releases yet", `You’re using Promi ${version}. No public release is available on GitHub yet.`);
        return;
      }
      if (!response.ok) throw new Error("GitHub unavailable");
      const update = macUpdate(await response.json(), version, process.arch);
      if (update.kind !== "available") {
        if (!automatic) await (update.kind === "pending"
          ? info("The Mac update isn’t ready yet", `Promi ${update.version} is missing files for this Mac. Check again later.`)
          : info("Promi is up to date", `You’re using Promi ${version}.`));
        return;
      }
      if (automatic && inBackground) return;
      target = update.version;
      // Ad-hoc previews and modified installations must never stage a replacement.
      const signed = inApplications && await execute("/usr/bin/codesign", [
        "--verify", "--deep", "--strict",
        "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
        resolve(process.resourcesPath, "../.."),
      ], { timeout: 60_000 }).then(() => true, () => false);
      if (automatic && inBackground) return;
      const { response: choice } = await dialog.showMessageBox({
        message: `Promi ${target} is available`,
        detail: (signed ? "Download now and install on your next restart." :
          "In-app updates require an unmodified, Developer ID signed copy in Applications. Save any changes before replacing it manually.") +
          "\n\nYour plugins and chats live outside the app. Custom source edits need to be ported separately.",
        buttons: [signed ? "Download Update" : "View Release", "Copy Porting Prompt", "Later"],
        defaultId: 0, cancelId: 2,
      });
      if (choice === 1) return copyPrompt();
      if (choice !== 0) return;
      if (!signed) { await shell.openExternal(update.releaseUrl); return; }
      stage = "downloading";
      refresh();
      autoUpdater.setFeedURL({ url: update.feedUrl, serverType: "json" });
      autoUpdater.checkForUpdates();
    } catch {
      if (!automatic || stage === "downloading") showError();
    } finally {
      if (stage === "checking") { stage = "idle"; refresh(); }
    }
  }

  function refresh(): void {
    const update: MenuItemConstructorOptions = {
      label: { idle: "Check for Updates…", checking: "Checking for Updates…", downloading: "Downloading Update…", ready: "Restart and Install…" }[stage],
      enabled: stage === "idle" || stage === "ready", click: () => void check(),
    };
    const separator = { type: "separator" } as const;
    const item: MenuItemConstructorOptions = { label: "Open Promi", click: open };
    // Use the normal before-quit path so the core and profile lease close too.
    const quit: MenuItemConstructorOptions = {
      label: "Quit Promi Completely", accelerator: "Command+Q", click: () => app.quit(),
    };
    const access = { label: "Sign-in & Remote Access…", click: remote };
    const background = preference(backgroundKey);
    const showTray = background || preference(trayKey);
    const backgroundItem: MenuItemConstructorOptions = {
      label: "Run in Background", type: "checkbox", checked: background,
      click: entry => {
        systemPreferences.setUserDefault(backgroundKey, "boolean", entry.checked);
        if (!entry.checked && inBackground) open();
        refresh();
      },
    };
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "Promi", submenu: [
        { role: "about" }, update,
        { label: "Check Automatically", type: "checkbox", checked: preference(autoKey),
          click: entry => systemPreferences.setUserDefault(autoKey, "boolean", entry.checked) },
        separator,
        access, backgroundItem,
        { label: "Show in Menu Bar", type: "checkbox", enabled: !background, checked: showTray, click: entry => {
          systemPreferences.setUserDefault(trayKey, "boolean", entry.checked);
          refresh();
        } },
        { label: "Open at Login", type: "checkbox", enabled: inApplications,
          checked: app.getLoginItemSettings().openAtLogin,
          click: entry => app.setLoginItemSettings({ openAtLogin: entry.checked }) },
        separator, { role: "services" }, separator, { role: "hide" }, { role: "hideOthers" },
        { role: "unhide" }, separator, quit,
      ] },
      { role: "fileMenu" }, { role: "editMenu" }, { role: "viewMenu" },
      { label: "Window", submenu: [item, { role: "minimize" }, { role: "zoom" }, { role: "front" }] },
      { role: "help", submenu: [
        { label: "GitHub Releases", click: () => void shell.openExternal(releases) },
        { label: "Copy Prompt to Port Custom Changes", click: copyPrompt },
      ] },
    ]));
    if (showTray) {
      tray ??= new Tray(nativeImage.createFromPath(icon).resize({ width: 18, height: 18 }));
      tray.setToolTip("Promi");
      tray.setContextMenu(Menu.buildFromTemplate([
        item, access, separator, backgroundItem, update, separator, quit,
      ]));
    } else {
      tray?.destroy();
      tray = undefined;
    }
  }

  refresh();
  const checkIfEnabled = () => { if (preference(autoKey)) void check(true); };
  setTimeout(checkIfEnabled, 30_000).unref();
  setInterval(checkIfEnabled, 24 * 60 * 60 * 1_000).unref();
  return { enterBackground, restoreDock };
}
