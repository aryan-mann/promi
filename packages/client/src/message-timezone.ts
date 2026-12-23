/** Per-message device timezone. Node clients and calls without timezone metadata still work. */
export function browserMessageTimezone(): { timezone?: string } {
  if (!("window" in globalThis)) return {};
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return timezone ? { timezone } : {};
  } catch {
    return {};
  }
}
