import { FastForward } from "lucide-react";
import { useEffect, useState } from "react";

import { shouldOfferWrapUp, WRAP_UP_DELAY_MS } from "../quick-message.js";
import { ComposerChip } from "./ComposerChip.js";

export function WrapUpAction({
  active,
  startedAt,
  onWrapUp,
}: {
  active: boolean;
  startedAt?: number;
  onWrapUp(): Promise<void>;
}) {
  const [visibleFor, setVisibleFor] = useState<number>();
  const [pendingFor, setPendingFor] = useState<number>();

  useEffect(() => {
    if (!active || startedAt === undefined) return;
    const remaining = Math.max(0, startedAt + WRAP_UP_DELAY_MS - Date.now());
    if (remaining === 0) {
      setVisibleFor(startedAt);
      return;
    }
    const timer = window.setTimeout(() => setVisibleFor(startedAt), remaining);
    return () => window.clearTimeout(timer);
  }, [active, startedAt]);

  if (!shouldOfferWrapUp(active, startedAt, visibleFor === startedAt ? Date.now() : 0)) {
    return null;
  }

  const pending = pendingFor === startedAt;
  return (
    <ComposerChip
      icon={FastForward}
      tone="accent"
      disabled={pending}
      onClick={() => {
        if (startedAt === undefined) return;
        setPendingFor(startedAt);
        void onWrapUp().catch(() => setPendingFor(undefined));
      }}
    >
      {pending ? "Wrapping up…" : "Wrap up"}
    </ComposerChip>
  );
}
