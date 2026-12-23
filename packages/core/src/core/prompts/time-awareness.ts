import { GenerationTask, hook, type GenerationHooks } from "@promi/runtime/native";

type Messages = Parameters<GenerationHooks["beforeRequest"]>[0]["messages"];

const zoneFormatters = (timeZone: string) => ({
  clock: new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }),
  day: new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }),
});

function elapsed(ms: number) {
  const n = Math.floor(ms / 1000);
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m`;
  if (n < 86400) return `${Math.floor(n / 3600)}h ${Math.floor(n % 3600 / 60)}m`;
  return `${Math.floor(n / 86400)}d ${Math.floor(n % 86400 / 3600)}h`;
}

export const MESSAGE_TIMING_SECTION = "promi.message-timing";
const MAX_ZONE_SCAN_PAGES = 20;
const ZONE_SCAN_PAGE_SIZE = 100;

/**
 * Prepend a deterministic, immutable `<promi-timing>` block to each user message
 * computed strictly from that turn and earlier dialogue timestamps/timezones.
 *
 * Because no `role: "system"` message is emitted (avoiding `collapseSystemMessages`
 * hoisting into the leading system prompt) and earlier user turns never change on
 * subsequent turns or tool rounds, the entire provider prompt-cache prefix stays
 * byte-for-byte identical across turns on every provider.
 */
export function renderTimingContext(
  messages: Messages,
  zones: ReadonlyMap<number, string | null>,
): Messages {
  const formatters = new Map<string, ReturnType<typeof zoneFormatters>>();
  let zone: string | undefined;
  let previous: { timestamp: number; day?: string; zone?: string } | undefined;
  let out: Array<Messages[number]> | undefined;

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message) continue;
    const isAssistantDialogue = message.role === "assistant" &&
      message.content.some(block => block.type === "text" && block.text);
    if (message.role !== "user" && !isAssistantDialogue) continue;

    if (message.role === "user") zone = zones.get(message.timestamp) ?? undefined;
    // Assistant timestamps are request starts. Only a measured response duration can locate completion.
    const duration = message.role === "assistant" ? message.durationMs : 0;
    const timestamp = duration !== undefined && duration >= 0 ? message.timestamp + duration : NaN;
    if (!Number.isFinite(timestamp) || Math.abs(timestamp) > 8.64e15) {
      previous = undefined;
      continue;
    }

    let format = zone ? formatters.get(zone) : undefined;
    if (zone && !format) {
      try { format = zoneFormatters(zone); formatters.set(zone, format); }
      catch { zone = undefined; }
    }
    const day = format?.day.format(timestamp);
    const clock = format?.clock.format(timestamp).replace(/\s/gu, "").toLowerCase();
    const ms = previous ? timestamp - previous.timestamp : -1;
    const gap = ms >= 1_000 ? `${elapsed(ms)} since last message` : undefined;
    const detail = [
      previous?.day && day && previous.day !== day ? `New day: ${day}` : undefined,
      previous?.zone && zone && previous.zone !== zone ? `Time zone changed to ${zone}` : undefined,
      gap,
      clock,
    ].filter(Boolean);
    previous = { timestamp, ...(day ? { day } : {}), ...(zone ? { zone } : {}) };

    if (message.role !== "user" || !detail.length) continue;

    const timingBlock = { type: "text" as const, text: `<promi-timing>${detail.join(", ")}</promi-timing>` };
    const content = typeof message.content === "string"
      ? (message.content.length > 0 ? [timingBlock, { type: "text" as const, text: message.content }] : [timingBlock])
      : [timingBlock, ...message.content];
    out ??= messages.slice();
    out[index] = { ...message, content };
  }

  return out ?? messages;
}

export function timeAwarenessRequestHook(assertCurrent: () => void) {
  return hook(GenerationTask, { async beforeRequest({ messages }, api, context) {
    assertCurrent();
    const zones = new Map<number, string | null>();
    const known = new Set<number>();
    let minTimestamp = Infinity;
    for (const message of messages) {
      if (message.role !== "user") continue;
      known.add(message.timestamp);
      if (message.timestamp < minTimestamp) minTimestamp = message.timestamp;
    }
    if (!known.size) return;

    // Scan back to the earliest user turn currently in context so older turns in
    // the active window keep identical timing prefixes (never shifting cache keys).
    let cursor: Awaited<ReturnType<typeof api.entries>>["next"] | undefined;
    for (let pageIndex = 0; pageIndex < MAX_ZONE_SCAN_PAGES; pageIndex++) {
      const page = await api.entries({ order: "descending" }, ZONE_SCAN_PAGE_SIZE, cursor, context);
      assertCurrent();
      let pageHasRelevantOrNewer = false;
      for (const entry of page.items) {
        for (const message of entry.model ?? []) {
          if (message.timestamp >= minTimestamp) pageHasRelevantOrNewer = true;
          if (message.role !== "user" || !known.has(message.timestamp)) continue;
          const data = entry.data;
          const value = entry.kind === "promi.user-clock" && data && typeof data === "object" && !Array.isArray(data) && typeof data.messageTimezone === "string"
            ? data.messageTimezone
            : null;
          zones.set(message.timestamp, !zones.has(message.timestamp) || zones.get(message.timestamp) === value ? value : null);
        }
      }
      cursor = page.next;
      if (!cursor || !pageHasRelevantOrNewer) break;
    }
    const next = renderTimingContext(messages, zones);
    return next === messages ? undefined : { messages: next };
  } });
}
