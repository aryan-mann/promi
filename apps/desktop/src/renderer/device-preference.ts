import { useSyncExternalStore } from "react";

/**
 * A small preference kept in this browser's local storage, shared by every Promi tab on the device
 * and never sent to core. Storage can be unavailable (private windows); the value then lasts for
 * the page only.
 */
export interface DevicePreference<T> {
  get(): T;
  set(value: T): void;
  use(): T;
}

export function createDevicePreference<T>(
  key: string,
  parse: (stored: string | null) => T,
  serialize: (value: T) => string = String,
): DevicePreference<T> {
  const listeners = new Set<() => void>();
  let fallback: { value: T } | undefined;

  const read = (): T => {
    if (fallback) return fallback.value;
    try {
      return parse(localStorage.getItem(key));
    } catch {
      return parse(null);
    }
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent): void => {
      if (event.key === key) listener();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  };

  return {
    get: read,
    set(value) {
      try {
        localStorage.setItem(key, serialize(value));
        fallback = undefined;
      } catch {
        fallback = { value };
      }
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, read, () => parse(null)),
  };
}
