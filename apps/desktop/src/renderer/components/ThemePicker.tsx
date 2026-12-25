import { Eye } from "lucide-react";
import { useState, type ReactNode } from "react";
import { resolveScene, scenes, workspaceTheme } from "../workspace-theme.js";
import { SettingsIconButton, SettingsSection } from "./SettingsSection.js";
import { LoginBackground, ThemeBackdrop } from "./ThemeBackdrop.js";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";

export function ThemePicker({ children }: { children: ReactNode }) {
  const selected = workspaceTheme.use();
  const [preview, setPreview] = useState(false);

  return <SettingsSection title="Theme" info={<>
    <p>Choose a workspace and sign-in background for this device. A custom login image takes priority.</p>
    <p>Art Institute of Chicago · Claude Monet, <em>Water Lilies</em> and Katsushika Hokusai, <em>The Great Wave</em>.</p>
  </>} action={<SettingsIconButton icon={Eye} label="Preview sign-in background" onClick={() => setPreview(true)} />}>
    <RadioGroup aria-label="Workspace theme" className="theme-picker" value={selected.id}
      onValueChange={id => { if (typeof id === "string") workspaceTheme.set(resolveScene(id)); }}>
      {scenes.map(scene => <label className="theme-option" key={scene.id}>
        <ThemeBackdrop scene={scene} surface="sample" />
        <span className="theme-caption"><RadioGroupItem value={scene.id} />{scene.name}</span>
      </label>)}
    </RadioGroup>
    {children}
    <Dialog open={preview} onOpenChange={setPreview}>
      <DialogContent className="theme-preview overflow-hidden p-0 sm:max-w-3xl">
        <DialogTitle className="sr-only">Sign-in background preview</DialogTitle>
        <LoginBackground />
        <div className="password-gate-card" aria-hidden="true">Promi</div>
      </DialogContent>
    </Dialog>
  </SettingsSection>;
}
