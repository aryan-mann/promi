import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CHAT_SNOOZE_PRESETS,
  customSnoozedTill,
  localSnoozeFields,
  nextWeekdaySnooze,
  scheduleSnoozeExpiry,
  isChatSnoozed,
  nextSnoozeExpiry,
  snoozedTillFromNow,
  snoozeRemainingTime,
  isIndefiniteSnooze,
} from "./chat-snooze.js";
import { CHAT_SNOOZE_INDEFINITE } from "@promi/protocol";
import { snoozedUntilLabel } from "./components/SnoozeTime.js";

describe("snooze remaining time", () => {
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;

  it.each([
    [1, "in 0 minutes"], [minute, "in 1 minute"], [5 * minute + 59_999, "in 5 minutes"],
    [hour - 1, "in 59 minutes"], [hour, "in 1 hour"], [5.9 * hour, "in 5 hours"],
    [day - 1, "in 23 hours"], [day, "in 1 day"], [29 * hour, "in 1 day"],
    [week - 1, "in 6 days"], [week, "in 1 week"], [13 * day, "in 1 week"],
    [15 * day, "in 2 weeks"],
  ])("floors %s ms to %s", (remaining, label) => {
    expect(snoozeRemainingTime(1_000 + remaining, 1_000).label).toBe(label);
  });

  it.each([minute, hour, day, week])("refreshes just after the next %s ms unit boundary", (unit) => {
    const until = 1_000 + unit + 2_500;
    const initial = snoozeRemainingTime(until, 1_000);
    expect(initial.refreshInMs).toBe(2_501);
    expect(snoozeRemainingTime(until, 3_500).label).toBe(initial.label);
    expect(snoozeRemainingTime(until, 3_501).label).not.toBe(initial.label);
  });

  it("shows a snooze with no end time without counting down", () => {
    expect(snoozeRemainingTime(CHAT_SNOOZE_INDEFINITE, 1_000)).toEqual({ label: "no end time", refreshInMs: undefined });
    expect(isIndefiniteSnooze(CHAT_SNOOZE_INDEFINITE)).toBe(true);
    expect(isIndefiniteSnooze(Date.parse("2030-01-01T00:00:00Z"))).toBe(false);
    expect(snoozedUntilLabel(CHAT_SNOOZE_INDEFINITE)).toBe("Snoozed with no end time");
  });

  it("refreshes a sub-minute label at expiry and stops when expired", () => {
    expect(snoozeRemainingTime(1_010, 1_000)).toEqual({ label: "in 0 minutes", refreshInMs: 11 });
    expect(snoozeRemainingTime(1_000, 1_000)).toEqual({ label: "now", refreshInMs: undefined });
    expect(snoozeRemainingTime(999, 1_000)).toEqual({ label: "now", refreshInMs: undefined });
  });
});

describe("chat snooze presets", () => {
  it.each([
    ["1 hour", 60 * 60 * 1_000],
    ["6 hours", 6 * 60 * 60 * 1_000],
    ["1 day", 24 * 60 * 60 * 1_000],
    ["6 days", 6 * 24 * 60 * 60 * 1_000],
    ["1 week", 7 * 24 * 60 * 60 * 1_000],
  ])("maps %s to the expected duration", (label, durationMs) => {
    expect(CHAT_SNOOZE_PRESETS).toContainEqual({ label, durationMs });
    expect(snoozedTillFromNow(durationMs, 1_000)).toBe(1_000 + durationMs);
  });
});

describe("local snooze times", () => {
  it.each([1, 5] as const)("skips the current weekday %s even before 9 AM", (weekday) => {
    // March 2 and 6, 2026 are Monday and Friday.
    const now = new Date(2026, 2, weekday === 1 ? 2 : 6, 8, 30);
    const expected = new Date(now);
    expected.setDate(expected.getDate() + 7);
    expected.setHours(9, 0, 0, 0);
    expect(nextWeekdaySnooze(weekday, now.getTime())).toBe(expected.getTime());
  });

  it("uses local calendar days across weekends, DST, and a year boundary", () => {
    expect(nextWeekdaySnooze(1, new Date(2026, 2, 6, 17).getTime()))
      .toBe(new Date(2026, 2, 9, 9).getTime());
    expect(nextWeekdaySnooze(5, new Date(2026, 11, 31, 17).getTime()))
      .toBe(new Date(2027, 0, 1, 9).getTime());
    expect(nextWeekdaySnooze(1, new Date(2026, 9, 30, 17).getTime()))
      .toBe(new Date(2026, 10, 2, 9).getTime());
  });

  it("round-trips custom inputs in local time rather than treating them as UTC", () => {
    const timestamp = new Date(2026, 11, 31, 23, 45).getTime();
    expect(localSnoozeFields(timestamp)).toEqual({ date: "2026-12-31", time: "23:45" });
    expect(customSnoozedTill("2026-12-31", "23:45", timestamp - 1)).toBe(timestamp);
  });

  it.each([
    ["", "09:00"], ["2026-02-30", "09:00"], ["2026-13-01", "09:00"],
    ["2026-12-31", "24:00"], ["2026-12-31", "09:60"], ["2026-12-31", "noon"],
  ])("rejects invalid calendar input %s %s", (date, time) => {
    expect(() => customSnoozedTill(date, time, 0)).toThrow();
  });

  it("rejects past and exact-now custom values", () => {
    const now = new Date(2026, 2, 2, 9).getTime();
    expect(() => customSnoozedTill("2026-03-02", "09:00", now)).toThrow(/future/);
    expect(() => customSnoozedTill("2026-03-02", "08:59", now)).toThrow(/future/);
  });

  it.skipIf(new Date(2026, 2, 8, 2, 30).getHours() === 2)("rejects a nonexistent DST spring-forward time", () => {
    expect(() => customSnoozedTill("2026-03-08", "02:30", 0)).toThrow(/does not exist/);
  });
});

describe("snooze expiry timer", () => {
  afterEach(() => vi.useRealTimers());

  it("wakes at the earliest project/chat expiry, and cancels stale timers", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const callback = vi.fn();
    const cleanup = scheduleSnoozeExpiry([{ snoozedTill: 1_010 }, { snoozedTill: 1_005 }], callback);
    vi.advanceTimersByTime(5);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledOnce();
    cleanup?.();
    callback.mockClear();
    const cancel = scheduleSnoozeExpiry([{ snoozedTill: 1_010 }], callback);
    cancel?.();
    vi.advanceTimersByTime(10);
    expect(callback).not.toHaveBeenCalled();
    expect(scheduleSnoozeExpiry([{ snoozedTill: 1_000 }], callback)).toBeUndefined();
  });

  it("caps long delays and allows rearming instead of overflowing", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const callback = vi.fn();
    const items = [{ snoozedTill: 2_147_483_647 + 10 }] as const;
    scheduleSnoozeExpiry(items, callback);
    vi.advanceTimersByTime(2_147_483_647);
    expect(callback).toHaveBeenCalledOnce();
    expect(isChatSnoozed(items[0])).toBe(true);
    scheduleSnoozeExpiry(items, callback);
    vi.advanceTimersByTime(11);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(isChatSnoozed(items[0])).toBe(false);
  });
});

describe("chat snooze expiration", () => {
  it("treats future timestamps as active and the exact boundary as expired", () => {
    expect(isChatSnoozed({ snoozedTill: 1_001 }, 1_000)).toBe(true);
    expect(isChatSnoozed({ snoozedTill: 1_000 }, 1_000)).toBe(false);
    expect(isChatSnoozed({}, 1_000)).toBe(false);
  });

  it("finds the nearest future expiry without retaining expired values", () => {
    expect(nextSnoozeExpiry([
      { snoozedTill: 900 },
      {},
      { snoozedTill: 1_300 },
      { snoozedTill: 1_100 },
    ], 1_000)).toBe(1_100);
    expect(nextSnoozeExpiry([{ snoozedTill: 1_000 }], 1_000)).toBeUndefined();
  });
});
