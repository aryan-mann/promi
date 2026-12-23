import { useEffect } from "react";
import { assetUrl } from "../asset-url.js";

import { PROMI_MODES, type PromiMode } from "../promi-modes.js";

const LABELS: Record<PromiMode, string> = {
  idle: "Promi",
  thinking: "Promi is thinking",
  reviewing: "Promi is working",
  waiting: "Promi is waiting for you",
  "looking-around": "Promi",
  facepalm: "Something went wrong",
  jumping: "Promi is done",
  waving: "Promi says hi",
  "moving-left": "Promi",
  "moving-right": "Promi",
};

export function promiImageSource(mode: PromiMode): string {
  return mode === "idle" ? promiStillImageSource(mode) : assetUrl(`promi/promi-${mode}.gif`);
}

export function promiStillImageSource(mode: PromiMode): string {
  return assetUrl(`promi/promi-${mode}.png`);
}

let preloaded = false;

/** Decode every animation once so switching modes never flashes an empty frame. */
function preloadPromiModes(): void {
  if (preloaded) return;
  preloaded = true;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const mode of Object.keys(PROMI_MODES) as PromiMode[]) {
    const image = new Image();
    image.src = reducedMotion ? promiStillImageSource(mode) : promiImageSource(mode);
  }
}

/** Idle is always still; reduced motion uses still poses for every activity. */
export function Promi({
  mode,
  size = 72,
  className,
  announce = false,
}: {
  mode: PromiMode;
  /** Rendered width in CSS pixels; height keeps the artwork's proportions. */
  size?: number;
  className?: string;
  announce?: boolean;
}) {
  useEffect(preloadPromiModes, []);
  return (
    <picture className="promi-picture">
      <source media="(prefers-reduced-motion: reduce)" srcSet={promiStillImageSource(mode)} />
      <img
        className={className ? `promi-mascot ${className}` : "promi-mascot"}
        data-mode={mode}
        src={promiImageSource(mode)}
        width={size}
        height={Math.round(size * 208 / 192)}
        draggable={false}
        {...(announce ? { role: "img", alt: LABELS[mode] } : { alt: "", "aria-hidden": true })}
      />
    </picture>
  );
}
