import { runPluginLifecycle, updatePlugin } from "@promi/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Paintbrush } from "lucide-react";
import { useState, type ReactNode } from "react";
import { coreStateKey, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { localPluginsOptions } from "../local-plugins.js";
import { usePluginStylesOff } from "../plugin-styles.js";
import { pluginThemeId, resolveScene, scenes, workspaceTheme } from "../workspace-theme.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.js";
import { SettingsSection } from "./SettingsSection.js";
import { ThemeBackdrop } from "./ThemeBackdrop.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";

interface PluginTheme {
  id: string;
  name: string;
  enabled: boolean;
  pending?: boolean;
  unavailable?: string;
}

export function ThemePicker({ children }: { children: ReactNode }) {
  const selection = workspaceTheme.use();
  const connection = useCoreConnection();
  const client = useQueryClient();
  const off = usePluginStylesOff();
  const settings = useQuery({ ...settingsStateOptions(connection), select: state => state.state.plugins });
  const local = useQuery(localPluginsOptions(connection));
  const plugins: PluginTheme[] = [];
  for (const plugin of settings.data ?? []) {
    if (!plugin.restyles) continue;
    const blocked = !plugin.enabled && (!plugin.canDisable || plugin.status === "unavailable" || plugin.status === "installing");
    plugins.push({ id: plugin.id, name: plugin.name, enabled: plugin.enabled,
      ...(blocked ? { unavailable: plugin.message ?? "Theme unavailable" } : {}) });
  }
  for (const copy of local.data ?? []) {
    if (!copy.current && copy.pending?.stylesheet && !settings.data?.some(plugin => plugin.id === copy.plugin)) {
      plugins.push({ id: copy.plugin, name: copy.plugin, enabled: false, pending: true,
        ...(copy.applyPending ? { unavailable: copy.applyPending } : {}) });
    }
  }

  // Stylesheets can accompany tools and other capabilities. Only activate on explicit approval.
  const [confirm, setConfirm] = useState<PluginTheme>();
  const activate = useMutation({
    mutationFn: async (theme: PluginTheme) => {
      if (!connection) throw new Error("Promi is not connected");
      if (theme.pending) {
        await runPluginLifecycle(connection, { action: "activate", plugin: theme.id });
      } else {
        await updatePlugin(connection, theme.id, { preference: "enabled" });
      }
      await client.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
    },
    onSuccess: (_, theme) => workspaceTheme.set(pluginThemeId(theme.id)),
  });
  const selected = !off && plugins.some(theme => theme.enabled && pluginThemeId(theme.id) === selection)
    ? selection : resolveScene(selection).id;

  return <SettingsSection title="Theme" info={<>
    <p>Choose a theme for this device. A custom sign-in image takes priority.</p>
    <p>Art Institute of Chicago · Claude Monet and Katsushika Hokusai.</p>
    <p>National Gallery of Art, Washington · Paul Cézanne, <em>House of Père Lacroix</em>, 1873.</p>
    <p>Unsplash · Ray Zhuang and Rasmus Gundorff Sæderup.</p>
  </>}>
    <RadioGroup aria-label="Workspace theme" className="theme-picker" value={selected}
      disabled={activate.isPending}
      onValueChange={id => {
        if (typeof id !== "string") return;
        activate.reset();
        const plugin = plugins.find(theme => pluginThemeId(theme.id) === id);
        if (plugin && !plugin.enabled) setConfirm(plugin);
        else workspaceTheme.set(id);
      }}>
      {scenes.map(scene => <label className="theme-option" key={scene.id}>
        <ThemeBackdrop scene={scene} surface="sample" />
        <span className="theme-caption"><RadioGroupItem value={scene.id} />{scene.name}</span>
      </label>)}
      {plugins.map(theme => <label className="theme-option" key={pluginThemeId(theme.id)} title={theme.unavailable ?? theme.name}>
        <div className="theme-backdrop theme-plugin" aria-hidden="true"><Paintbrush /></div>
        <span className="theme-caption"><RadioGroupItem disabled={off || !!theme.unavailable} value={pluginThemeId(theme.id)} />
          <span>{theme.name}{!theme.enabled && <small>{theme.pending ? "Install and use" : "Enable and use"}</small>}</span>
        </span>
      </label>)}
    </RadioGroup>
    {off && plugins.length > 0 && <p role="status">Plugin styles are off. Turn them on in Device &amp; recovery to use plugin themes.</p>}
    {activate.isPending && <p role="status">Applying {activate.variables.name}…</p>}
    {activate.error && <p role="alert">{activate.error.message}</p>}
    {local.error && <p role="alert">Couldn’t load local themes. {local.error.message}</p>}
    <Dialog open={!!confirm} onOpenChange={open => { if (!open) setConfirm(undefined); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Enable {confirm?.name}?</DialogTitle>
          <DialogDescription>
            This enables the whole plugin for this Promi profile, including any tools it provides.
            Only this device will use its theme. Switching themes leaves the plugin enabled.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirm(undefined)}>Cancel</Button>
          <Button onClick={() => { if (confirm) activate.mutate(confirm); setConfirm(undefined); }}>Enable and use</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {children}
  </SettingsSection>;
}
