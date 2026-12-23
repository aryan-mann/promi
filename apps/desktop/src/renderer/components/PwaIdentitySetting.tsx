import { pwaIdentitySchema, type PwaIdentity, type PwaIdentityState } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { hueShiftPixels } from "../../../scripts/pwa-color.mjs";
import { assetUrl } from "../asset-url.js";
import { applyPwaIdentity, pwaIdentityOptions, savePwaIdentity, uploadPwaLoginImage } from "../pwa-identity.js";
import { Button } from "./ui/button.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { Input } from "./ui/input.js";
import { Switch } from "./ui/switch.js";
import "./pwa-identity-setting.css";
import { Link2, RotateCcw, Upload, X } from "lucide-react";
import { SettingsIconButton, SettingsRow } from "./SettingsSection.js";

export function PwaIdentitySetting() {
  const query = useQuery(pwaIdentityOptions());
  if (query.error && !query.data) {
    return <SettingsRow title="App identity" status={<span role="alert">Couldn't load these settings.</span>}
      info={`Details: ${query.error.message}`} control={<SettingsIconButton label="Try again" icon={RotateCcw} onClick={() => void query.refetch()} />} />;
  }
  if (!query.data) return <SettingsRow title="App identity" status={<span role="status">Loading…</span>} />;
  return <>{query.error ? <p role="alert">{query.error.message}</p> : null}<IdentityEditor saved={query.data} /></>;
}

function currentAccent(fallback: string): string {
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  if (/^#[0-9a-f]{6}$/i.test(accent)) return accent;
  if (!CSS.supports("color", accent)) return fallback;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return fallback;
  context.fillStyle = accent;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  if (red === undefined || green === undefined || blue === undefined || alpha !== 255) return fallback;
  return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function IdentityEditor({ saved }: { saved: PwaIdentityState }) {
  const queryClient = useQueryClient();
  const [initialAccent] = useState(() => currentAccent(saved.identity.accentColor));
  const [draft, setDraft] = useState<{ identity: PwaIdentity; expectedRevision: string }>();
  const [reloading, setReloading] = useState(false);
  useSettingsDraft(draft !== undefined && JSON.stringify(draft.identity) !== JSON.stringify(saved.identity));
  const identity = draft?.identity ?? (saved.configured
    ? saved.identity
    : { ...saved.identity, accentColor: initialAccent });
  const validation = pwaIdentitySchema.safeParse(identity);
  const onSaved = (next: PwaIdentityState) => {
    queryClient.setQueryData(pwaIdentityOptions().queryKey, next);
    applyPwaIdentity(next);
    setDraft(undefined);
  };
  const save = useMutation({ mutationFn: savePwaIdentity, onSuccess: onSaved });
  const imageInput = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => uploadPwaLoginImage(file, saved.revision),
    retry: false,
    onSuccess: onSaved,
  });
  // Changes save on their own a moment after you stop editing; the Settings bar shows progress.
  useEffect(() => {
    if (draft === undefined || !validation.success || save.isPending || save.isError) return;
    const timer = setTimeout(() => save.mutate({ identity: validation.data, expectedRevision: draft.expectedRevision }), 700);
    return () => clearTimeout(timer);
  }, [draft, validation.success, validation.data, save]);
  const change = (patch: Partial<PwaIdentity>): void => {
    save.reset();
    setDraft({ identity: { ...identity, ...patch }, expectedRevision: draft?.expectedRevision ?? saved.revision });
  };
  const reload = async (): Promise<void> => {
    setReloading(true);
    try {
      await queryClient.fetchQuery(pwaIdentityOptions());
      setDraft(undefined);
      save.reset();
    } finally { setReloading(false); }
  };

  return (
    <form className="pwa-identity-setting" data-semantic-id="pwa-identity-setting" onSubmit={(event) => {
      event.preventDefault();
      if (!reloading && !save.isPending && !upload.isPending && validation.success) save.mutate({ identity: validation.data, expectedRevision: draft?.expectedRevision ?? saved.revision });
    }}>
      <fieldset disabled={save.isPending || upload.isPending || reloading} className="contents">
        <SettingsRow title="App name" htmlFor="pwa-app-name" description="Shown when Promi is installed."
          info="Name, icon and login background belong to this Promi address and are shared across devices. Other addresses keep their own."
          control={<Input id="pwa-app-name" className="settings-field-input" value={identity.name} maxLength={64} required onChange={(event) => change({ name: event.target.value })} />} />
        <SettingsRow title="Icon color" htmlFor="pwa-accent-color" description="Click the icon to change it." status={identity.iconColor ?? identity.accentColor}
          info="Tints the Promi icon for this address. It doesn't change Promi's theme. Browsers decide when installed icons update; some need reinstalling."
          control={<>
            {identity.iconColor !== null ? <SettingsIconButton label={`Use ${identity.accentColor} instead`} icon={Link2} onClick={() => change({ iconColor: null })} /> : null}
            <label className="pwa-icon-picker" title="Change icon color">
              <IconPreview color={identity.iconColor ?? identity.accentColor} />
              <input id="pwa-accent-color" type="color" aria-label="Icon color"
                value={identity.iconColor ?? identity.accentColor}
                onChange={(event) => change(identity.iconColor === null ? { accentColor: event.target.value } : { iconColor: event.target.value })} />
              <span className="pwa-icon-picker-swatch" style={{ background: identity.iconColor ?? identity.accentColor }} aria-hidden="true" />
            </label>
          </>} />
        <SettingsRow title="Login background" htmlFor="pwa-login-background"
          info="Upload a PNG, JPEG or WebP up to 5 MiB, or use an HTTP or HTTPS image URL. Anyone who can reach this address can see the image before signing in."
          status={upload.error ? <p role="alert" className="settings-result error">{upload.error.message}</p> : !validation.success ? <p role="alert" className="settings-result error">{validation.error.issues.some((issue) => issue.path[0] === "loginBackgroundUrl") ? "Use a valid HTTP or HTTPS image URL without a username or password." : "Use a non-empty app name of up to 64 characters."}</p>
            : identity.loginBackgroundUrl?.startsWith("/") ? "Uploaded image." : identity.loginBackgroundUrl ? "Linked image." : "Default background."}
          control={<>
            <Input id="pwa-login-background" className="settings-field-input" type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={2048}
              placeholder="https://…/background.webp" value={identity.loginBackgroundUrl?.startsWith("/") ? "" : identity.loginBackgroundUrl ?? ""}
              onChange={(event) => change({ loginBackgroundUrl: event.target.value || null })} />
            <input ref={imageInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file && draft === undefined && !save.isPending && !upload.isPending) upload.mutate(file);
            }} />
            <SettingsIconButton label={upload.isPending ? "Uploading…" : "Upload image"} icon={Upload}
              disabled={draft !== undefined || upload.isPending} onClick={() => imageInput.current?.click()} />
            {identity.loginBackgroundUrl !== null ? <SettingsIconButton label="Use default background" icon={X} onClick={() => change({ loginBackgroundUrl: null })} /> : null}
          </>} />
        {save.error ? <SettingsRow title="Couldn't save" status={save.error.message}
          control={<SettingsIconButton label={reloading ? "Reloading…" : "Reload saved settings"} icon={RotateCcw} onClick={() => void reload().catch(() => { /* Query displays the request error. */ })} />} /> : null}
      </fieldset>
    </form>
  );
}

function IconPreview({ color }: { color: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      const context = canvasRef.current?.getContext("2d", { willReadFrequently: true });
      if (!context) { setError(true); return; }
      try {
        context.clearRect(0, 0, 512, 512);
        context.drawImage(image, 0, 0, 512, 512);
        const pixels = context.getImageData(0, 0, 512, 512);
        pixels.data.set(hueShiftPixels(pixels.data, color));
        context.putImageData(pixels, 0, 0);
        setError(false);
      } catch { setError(true); }
    };
    image.onerror = () => { if (!cancelled) setError(true); };
    image.src = assetUrl("pwa-512.png");
    return () => { cancelled = true; };
  }, [color]);
  return <div className="pwa-icon-preview"><canvas ref={canvasRef} width={512} height={512} role="img" aria-label="Preview of the chosen Promi icon color" />{error ? <p role="alert">Icon preview could not load.</p> : null}</div>;
}
