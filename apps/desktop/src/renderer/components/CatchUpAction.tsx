import { History } from "lucide-react";
import { useEffect, useState } from "react";

import { CATCH_UP_DELAY_MS, shouldOfferCatchUp } from "../quick-message.js";
import { ComposerChip } from "./ComposerChip.js";

export function CatchUpAction({
  active,
  lastMessageAt,
  onCatchUp,
}: {
  active: boolean;
  lastMessageAt?: number;
  onCatchUp(): Promise<void>;
}) {
  const [visibleFor, setVisibleFor] = useState<number>();
  const [pendingFor, setPendingFor] = useState<number>();

  useEffect(() => {
    if (!active || lastMessageAt === undefined) return;
    const remaining = Math.max(0, lastMessageAt + CATCH_UP_DELAY_MS - Date.now());
    if (remaining === 0) {
      setVisibleFor(lastMessageAt);
      return;
    }
    const timer = window.setTimeout(() => setVisibleFor(lastMessageAt), remaining);
    return () => window.clearTimeout(timer);
  }, [active, lastMessageAt]);

  if (!shouldOfferCatchUp(active, lastMessageAt, visibleFor === lastMessageAt ? Date.now() : 0)) {
    return null;
  }

  const pending = pendingFor === lastMessageAt;
  return (
    <ComposerChip
      icon={History}
      tone="accent"
      data-semantic-id="catch-up-action"
      disabled={pending}
      onClick={() => {
        if (lastMessageAt === undefined) return;
        setPendingFor(lastMessageAt);
        void onCatchUp().catch(() => setPendingFor(undefined));
      }}
    >
      {pending ? "Catching up…" : "Catch me up"}
    </ComposerChip>
  );
}
