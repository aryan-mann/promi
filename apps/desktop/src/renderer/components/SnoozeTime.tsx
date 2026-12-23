import { useEffect, useState } from "react";
import { isIndefiniteSnooze, snoozeRemainingTime } from "../chat-snooze.js";

export function snoozedUntilLabel(snoozedTill: number): string {
  if (isIndefiniteSnooze(snoozedTill)) return "Snoozed with no end time";
  return `Snoozed until ${new Date(snoozedTill).toLocaleString(undefined, {
    weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  })}`;
}

/** Keep countdown ticks in the row; placement still wakes at the exact expiry in ChatList. */
export function SnoozeTime({ snoozedTill }: { snoozedTill: number }) {
  const [now, setNow] = useState(() => Date.now());
  const { label, refreshInMs } = snoozeRemainingTime(snoozedTill, Math.max(now, Date.now()));
  useEffect(() => {
    if (refreshInMs === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), refreshInMs);
    return () => clearTimeout(timer);
  }, [snoozedTill, now, refreshInMs]);
  return <span className="chat-meta" title={snoozedUntilLabel(snoozedTill)}>{label}</span>;
}
