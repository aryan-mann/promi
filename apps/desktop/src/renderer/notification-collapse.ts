const NOTIFICATION_DISCLOSURE_STORAGE_KEY = "promi-notification-disclosure-v2";
const LEGACY_COLLAPSED_NOTIFICATIONS_STORAGE_KEY = "promi-collapsed-notifications-v1";
const MAX_REMEMBERED_NOTIFICATIONS = 500;

interface NotificationDisclosureState {
  readonly id: string;
  readonly collapsed: boolean;
}

export function isNotificationCollapsed(notificationId: string, defaultCollapsed = false): boolean {
  const stored = readDisclosureStates().find((entry) => entry.id === notificationId);
  if (stored) return stored.collapsed;
  return readLegacyCollapsedNotificationIds().includes(notificationId) || defaultCollapsed;
}

export function rememberNotificationCollapsed(notificationId: string, collapsed: boolean): void {
  const storage = browserStorage();
  if (!storage) return;
  const states = readDisclosureStates().filter((entry) => entry.id !== notificationId);
  states.push({ id: notificationId, collapsed });
  try {
    storage.setItem(
      NOTIFICATION_DISCLOSURE_STORAGE_KEY,
      JSON.stringify(states.slice(-MAX_REMEMBERED_NOTIFICATIONS)),
    );
  } catch {
    // Presentation persistence is best-effort; storage can be unavailable or full.
  }
}

function readDisclosureStates(): NotificationDisclosureState[] {
  const storage = browserStorage();
  if (!storage) return [];
  try {
    const value: unknown = JSON.parse(storage.getItem(NOTIFICATION_DISCLOSURE_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const id = Reflect.get(entry, "id");
      const collapsed = Reflect.get(entry, "collapsed");
      return typeof id === "string" && typeof collapsed === "boolean"
        ? [{ id, collapsed }]
        : [];
    });
  } catch {
    return [];
  }
}

function readLegacyCollapsedNotificationIds(): string[] {
  const storage = browserStorage();
  if (!storage) return [];
  try {
    const value: unknown = JSON.parse(storage.getItem(LEGACY_COLLAPSED_NOTIFICATIONS_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

function browserStorage(): Storage | undefined {
  if (typeof localStorage === "undefined") return undefined;
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}
