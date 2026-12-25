import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import { assetUrl } from "../asset-url.js";
import { loginAppearanceOptions } from "../pwa-identity.js";
import { isWebAppEnvironment } from "../pwa.js";
import { resolveScene, workspaceTheme, type Scene } from "../workspace-theme.js";

/** Subscribe above the login gate so sign-in and the workspace use the same palette. */
export function WorkspacePalette() {
  const scene = resolveScene(workspaceTheme.use());
  useLayoutEffect(() => {
    document.documentElement.dataset.scene = scene.id;
  }, [scene]);
  return null;
}

export function ThemeBackdrop({ scene, surface }: { scene: Scene; surface: "workspace" | "login" | "sample" }) {
  return <div aria-hidden="true" className="theme-backdrop" data-scene={scene.id} data-backdrop={surface}>
    {scene.image ? <img alt="" draggable={false} src={assetUrl(scene.image)} /> : null}
  </div>;
}

export function WorkspaceBackground() {
  return <ThemeBackdrop scene={resolveScene(workspaceTheme.use())} surface="workspace" />;
}

export function LoginBackground() {
  const scene = resolveScene(workspaceTheme.use());
  const { data } = useQuery({ ...loginAppearanceOptions(), enabled: isWebAppEnvironment() });
  const [failed, setFailed] = useState<string>();
  const url = data?.loginBackgroundUrl;
  if (!url || failed === url) return <ThemeBackdrop scene={scene} surface="login" />;
  return <img className="password-gate-background" src={url} alt="" referrerPolicy="no-referrer"
    decoding="async" onError={() => setFailed(url)} />;
}
