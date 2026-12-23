import { useCallback, useEffect, useEffectEvent, useState, type Dispatch, type SetStateAction } from "react";

import { toast } from "../components/ui/toast.js";
import { isProtocolDisconnectNotice } from "./helpers.js";

export interface AppNotices {
  notice: string | undefined;
  setNotice: Dispatch<SetStateAction<string | undefined>>;
  sessionNotices: ReadonlyMap<string, string>;
  setSessionNotices: Dispatch<SetStateAction<ReadonlyMap<string, string>>>;
  showSessionNotice(sessionId: string, message: string): void;
}

/** App-wide and per-chat error notices, kept until shown as a toast. */
export function useAppNotices(): AppNotices {
  const [notice, setNotice] = useState<string>();
  const [sessionNotices, setSessionNotices] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const showSessionNotice = useCallback((sessionId: string, message: string): void => {
    setSessionNotices((current) => {
      const next = new Map(current);
      next.delete(sessionId);
      next.set(sessionId, message);
      while (next.size > 20) {
        const oldest = next.keys().next().value;
        if (oldest === undefined) break;
        next.delete(oldest);
      }
      return next;
    });
  }, []);
  return { notice, setNotice, sessionNotices, setSessionNotices, showSessionNotice };
}

/** Shows the active chat's notice, or else an app-wide one, then consumes it. */
export function useNoticeToasts(
  { notice, setNotice, sessionNotices, setSessionNotices }: AppNotices,
  activeSessionId: string | undefined,
): void {
  const activeSessionNotice = activeSessionId
    ? sessionNotices.get(activeSessionId)
    : undefined;
  const visibleNotice = activeSessionNotice ?? (
    notice && !isProtocolDisconnectNotice(notice) ? notice : undefined
  );
  const consumeNotice = useEffectEvent(() => {
    if (activeSessionNotice && activeSessionId) {
      setSessionNotices((current) => {
        const next = new Map(current);
        next.delete(activeSessionId);
        return next;
      });
      return;
    }
    setNotice(undefined);
  });
  useEffect(() => {
    if (!visibleNotice) return;
    if (!isProtocolDisconnectNotice(visibleNotice)) {
      const description = visibleNotice.replace(/^invalid\/[\w-]+:\s*/u, "");
      toast.add({ description, type: "error" });
    }
    consumeNotice();
  }, [visibleNotice, activeSessionId]);
}
