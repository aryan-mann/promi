import { CHAT_SNOOZE_INDEFINITE, type ChatMetadata } from "@promi/protocol";

const MINUTE_MS = 60 * 1_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** Floor the largest display unit; refresh just after its next countdown boundary. */
export function snoozeRemainingTime(snoozedTill: number, now = Date.now()): {
  label: string;
  refreshInMs: number | undefined;
} {
  if (isIndefiniteSnooze(snoozedTill)) return { label: "no end time", refreshInMs: undefined };
  const remaining = snoozedTill - now;
  if (remaining <= 0) return { label: "now", refreshInMs: undefined };
  const [unitMs, unit] = remaining < HOUR_MS ? [MINUTE_MS, "minute"] as const
    : remaining < DAY_MS ? [HOUR_MS, "hour"] as const
    : remaining < WEEK_MS ? [DAY_MS, "day"] as const
    : [WEEK_MS, "week"] as const;
  const value = Math.floor(remaining / unitMs);
  return {
    label: `in ${value} ${unit}${value === 1 ? "" : "s"}`,
    refreshInMs: remaining - value * unitMs + 1,
  };
}

/** A snooze that lasts until someone unsnoozes the chat. */
export function isIndefiniteSnooze(snoozedTill: number): boolean {
  return snoozedTill >= CHAT_SNOOZE_INDEFINITE;
}

export const CHAT_SNOOZE_PRESETS = [
  { label: "1 hour", durationMs: HOUR_MS },
  { label: "6 hours", durationMs: 6 * HOUR_MS },
  { label: "1 day", durationMs: 24 * HOUR_MS },
  { label: "6 days", durationMs: 6 * 24 * HOUR_MS },
  { label: "1 week", durationMs: 7 * 24 * HOUR_MS },
] as const;

export function snoozedTillFromNow(durationMs: number, now = Date.now()): number {
  return now + durationMs;
}

/** Next strictly future weekday, at 9 AM in the browser's local timezone. */
export function nextWeekdaySnooze(weekday: 1 | 5, now = Date.now()): number {
  const date = new Date(now);
  const days = (weekday - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return date.getTime();
}

export const WEEKDAY_SNOOZE_PRESETS = [
  { label: "Next Monday", weekday: 1 },
  { label: "Next Friday", weekday: 5 },
] as const;

export function localSnoozeFields(timestamp: number): { date: string; time: string } {
  const local = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    date: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
    time: `${pad(local.getHours())}:${pad(local.getMinutes())}`,
  };
}

/** Reject invalid calendar input and DST gaps rather than silently normalizing them. */
export function customSnoozedTill(date: string, time: string, now = Date.now()): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error("Choose a valid date and time.");
  }
  const value = new Date(`${date}T${time}:00`).getTime();
  if (!Number.isFinite(value)) throw new Error("Choose a valid date and time.");
  const fields = localSnoozeFields(value);
  if (fields.date !== date || fields.time !== time) {
    throw new Error("This local date or time does not exist. Choose another time.");
  }
  if (value <= now) throw new Error("Choose a time in the future.");
  return value;
}

export function isChatSnoozed(
  chat: Pick<ChatMetadata, "snoozedTill">,
  now = Date.now(),
): boolean {
  return chat.snoozedTill !== undefined && chat.snoozedTill > now;
}

export function nextSnoozeExpiry(
  chats: readonly Pick<ChatMetadata, "snoozedTill">[],
  now = Date.now(),
): number | undefined {
  let next: number | undefined;
  for (const chat of chats) {
    if (chat.snoozedTill === undefined || chat.snoozedTill <= now) continue;
    if (next === undefined || chat.snoozedTill < next) next = chat.snoozedTill;
  }
  return next;
}

/** Wake for the earliest project or chat expiry; long delays are re-evaluated by the caller. */
export function scheduleSnoozeExpiry(
  items: readonly Pick<ChatMetadata, "snoozedTill">[],
  onExpiry: () => void,
  now = Date.now(),
): (() => void) | undefined {
  const expiry = nextSnoozeExpiry(items, now);
  if (expiry === undefined) return undefined;
  const timer = setTimeout(onExpiry, Math.min(expiry - now + 1, 2_147_483_647));
  return () => clearTimeout(timer);
}
