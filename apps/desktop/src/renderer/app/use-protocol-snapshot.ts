import { useCallback, useSyncExternalStore } from "react";

import type { RemoteStateStore } from "./remote-state-store.js";

/**
 * Primitive selectors keep root App() immune to per-token streaming deltas: they only flip
 * on phase boundaries, detachment, or first snapshot arrival.
 */
export function useProtocolSnapshot(remoteStateStore: RemoteStateStore) {
  const selectProtocolBusy = useCallback(() => {
    const phase = remoteStateStore.getSnapshot()?.snapshot?.phase;
    return phase !== undefined && phase !== "idle";
  }, [remoteStateStore]);
  const selectRemoteDetached = useCallback(
    () => remoteStateStore.getSnapshot()?.attached === false,
    [remoteStateStore],
  );
  const selectHasAuthoritativeSnapshot = useCallback(
    () => remoteStateStore.getSnapshot() !== undefined,
    [remoteStateStore],
  );
  const protocolBusy = useSyncExternalStore(
    remoteStateStore.subscribe,
    selectProtocolBusy,
    selectProtocolBusy,
  );
  const remoteDetached = useSyncExternalStore(
    remoteStateStore.subscribe,
    selectRemoteDetached,
    selectRemoteDetached,
  );
  const hasAuthoritativeSnapshot = useSyncExternalStore(
    remoteStateStore.subscribe,
    selectHasAuthoritativeSnapshot,
    selectHasAuthoritativeSnapshot,
  );
  return { protocolBusy, remoteDetached, hasAuthoritativeSnapshot };
}
