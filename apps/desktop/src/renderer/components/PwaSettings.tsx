import { useState, useSyncExternalStore } from "react";

import {
  completionNotificationsEnabled,
  getInstallPrompt,
  isStandalonePwa,
  promptPwaInstall,
  setCompletionNotificationsEnabled,
  subscribeInstallPrompt,
} from "../pwa.js";
import { Button } from "./ui/button.js";
import { Switch } from "./ui/switch.js";
import { MonitorDown } from "lucide-react";
import { SettingsIconButton, SettingsRow } from "./SettingsSection.js";

/** Browser/PWA-only settings; General settings shows them only in the web app environment. */
export function InstallSetting() {
  const installPrompt = useSyncExternalStore(
    subscribeInstallPrompt,
    getInstallPrompt,
    () => undefined,
  );
  const [installed, setInstalled] = useState(isStandalonePwa);

  return (
    <SettingsRow title="Install app"
      description={installed ? "Installed on this device." : "Open Promi in its own app window."}
      info={installPrompt || installed ? "Adds Promi to this device as a standalone app." : "Use your browser’s Add to Home Screen or Install App action."}
      control={installPrompt && !installed
        ? <SettingsIconButton label="Install" icon={MonitorDown} onClick={() => {
          void promptPwaInstall().then((outcome) => { if (outcome === "accepted") setInstalled(true); });
        }} />
        : <span className="settings-device-status">{installed ? "Installed" : "Available"}</span>} />
  );
}

export function NotificationSetting() {
  const supported = "Notification" in window && "serviceWorker" in navigator;
  const [enabled, setEnabled] = useState(
    supported && Notification.permission === "granted" && completionNotificationsEnabled(),
  );
  const [permission, setPermission] = useState<NotificationPermission>(
    supported ? Notification.permission : "denied",
  );

  const update = async (checked: boolean): Promise<void> => {
    if (!checked) {
      setCompletionNotificationsEnabled(false);
      setEnabled(false);
      return;
    }
    const nextPermission = await Notification.requestPermission();
    setPermission(nextPermission);
    const nextEnabled = nextPermission === "granted";
    setCompletionNotificationsEnabled(nextEnabled);
    setEnabled(nextEnabled);
  };

  const blocked = !supported
    ? "Install Promi from a supported browser to receive these."
    : permission === "denied"
      ? "Notifications are blocked in this browser’s settings."
      : undefined;

  return (
    <SettingsRow title="Completion notifications" status={blocked}
      info="Shows a notification when a reply finishes while Promi is in the background. Saved on this device." control={<Switch
        checked={enabled}
        disabled={!supported || permission === "denied"}
        aria-label="Completion notifications"
        onCheckedChange={(checked) => void update(checked)}
      />} />
  );
}
