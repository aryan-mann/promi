import { useState } from "react";
import { assetUrl } from "../asset-url.js";
import { providerLogo } from "../provider-logos.js";
import type { ModelProviderState } from "@promi/protocol";

export function WelcomeStars() {
  return (
    <svg width="55" height="54" viewBox="0 0 55 54" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="#ef8843" d="M16 11h4v10h4v4h8v4h-8v4h-4v10h-4V33h-4v-4H4v-4h8v-4h4z" />
      <path fill="#ffbb65" d="M39 0h3v6h6v3h-6v6h-3V9h-6V6h6zM39 38h3v5h5v3h-5v5h-3v-5h-5v-3h5z" />
    </svg>
  );
}

export function ProviderMark({ provider }: { provider: Pick<ModelProviderState, "id" | "name"> }) {
  const logo = providerLogo(provider);
  const [failed, setFailed] = useState<string>();
  if (logo && logo !== failed) {
    return (
      <span className="mark" data-provider-logo={logo} aria-hidden="true">
        <img alt="" draggable={false} src={assetUrl(`providers/${logo}.svg`)} onError={() => setFailed(logo)} />
      </span>
    );
  }

  const name = provider.name.trim() || provider.id;
  const hue = Array.from(name).reduce((value, ch) => (value * 3 + ch.charCodeAt(0)) % 360, 12);
  const initials = name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  return (
    <span className="mark" aria-hidden="true"
      style={{ background: `hsl(${hue} 62% 94%)`, color: `hsl(${hue} 46% 33%)` }}>
      {initials}
    </span>
  );
}
