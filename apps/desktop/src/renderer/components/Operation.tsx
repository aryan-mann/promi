import type { InterruptibleOperation } from "@promi/protocol";
import { Clock3 } from "lucide-react";
import { useEffect, useState } from "react";

/** Inline status for long-running work that the user can interrupt with a new message. */
export function Operation({ operation }: { operation: InterruptibleOperation }) {
  const [now, setNow] = useState(Date.now);
  const expectedEndAt = operation.expectedEndAt;

  useEffect(() => {
    if (expectedEndAt === undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [expectedEndAt]);

  const remaining = expectedEndAt
    ? Math.max(0, Math.ceil((expectedEndAt - now) / 1_000))
    : undefined;

  return (
    <div className="operation-card" role="status">
      <span className="operation-icon" aria-hidden="true">
        <Clock3 />
      </span>
      <span className="operation-copy">
        <strong>{operation.label}</strong>
        <span>
          {remaining === undefined || expectedEndAt === undefined
            ? "In progress"
            : `${formatDuration(remaining)} remaining · until ${formatTime(expectedEndAt)}`}
        </span>
      </span>
      <span className="operation-hint">Send a message to interrupt</span>
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

function formatTime(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(timestamp);
}
