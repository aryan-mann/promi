import { resetChatDisplayModes } from "@promi/client";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { chatDisplayDefault } from "../chat-display-default.js";
import type { ChatRenderMode } from "../chat-render-mode.js";
import type { Theme } from "../theme.js";
import { SettingsRow, SettingsSection } from "./SettingsSection.js";
import { ThemePicker } from "./ThemePicker.js";
import { TimezoneSettings } from "./TimezoneSettings.js";
import { UserPreferencesSettings } from "./UserPreferencesSettings.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.js";

export function AboutYouSettings() {
  return <SettingsSection title="About you"><UserPreferencesSettings /><TimezoneSettings /></SettingsSection>;
}

/** Theme, chat presentation and plugin styles: everything about how Promi looks, on one page. */
export function AppearanceSettings({ theme, onThemeChange, notifications }: {
  theme: Theme;
  onThemeChange(theme: Theme): void;
  notifications: ReactNode;
}) {
  return <>
    <ThemePicker><ThemeSetting theme={theme} onThemeChange={onThemeChange} /></ThemePicker>
    <SettingsSection title="Chats"><ChatDisplayDefaultSetting /></SettingsSection>
    {notifications ? <SettingsSection title="Notifications">{notifications}</SettingsSection> : null}
  </>;
}

function ThemeSetting({ theme, onThemeChange }: {
  theme: Theme;
  onThemeChange(theme: Theme): void;
}) {
  return (
    <>
      <SettingsRow title="Color mode" description="Follow your system, or choose light or dark."
        info="Saved on this device only. Auto follows your system's light or dark setting." control={
        <Select value={theme} onValueChange={(value) => {
          if (value === "auto" || value === "light" || value === "dark") onThemeChange(value);
        }}>
          <SelectTrigger className="settings-value-select" aria-label="Appearance">
            <SelectValue>{theme === "auto" ? "Auto" : theme === "dark" ? "Dark" : "Light"}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="auto">Auto</SelectItem>
            <SelectItem value="light">Light</SelectItem>
            <SelectItem value="dark">Dark</SelectItem>
          </SelectContent>
        </Select>} />
    </>
  );
}

function ChatDisplayDefaultSetting() {
  const connection = useCoreConnection();
  const mode = chatDisplayDefault.use();
  const reset = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return resetChatDisplayModes(connection);
    },
  });
  const change = (value: ChatRenderMode): void => {
    if (value === mode) return;
    chatDisplayDefault.set(value);
    reset.mutate();
  };

  return (
    <SettingsRow semanticId="chat-display-default-setting" title="Chat display"
      description="Bubbles only, or also reasoning and tools."
      info={<>Simple shows replies as message bubbles; Default also shows reasoning and tool activity. Changing this resets every chat&rsquo;s own <code>/display</code> choice, on all devices.</>}
      status={reset.error ? (
        <p role="alert" className="settings-result error">
          Saved for this device, but existing chats could not be reset: {reset.error.message}
        </p>
      ) : reset.isSuccess ? (
        <p className="settings-result">
          {reset.data === 0
            ? "All chats now use this display."
            : `All chats now use this display; cleared ${reset.data} chat-specific ${reset.data === 1 ? "choice" : "choices"}.`}
        </p>
      ) : null}
      control={<Select value={mode} onValueChange={(value) => {
          if (value === "default" || value === "simple") change(value);
        }}>
          <SelectTrigger className="settings-value-select" aria-label="Chat display" disabled={reset.isPending}>
            <SelectValue>{mode === "simple" ? "Simple" : "Default"}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="default">Default</SelectItem>
            <SelectItem value="simple">Simple</SelectItem>
          </SelectContent>
        </Select>} />
  );
}
