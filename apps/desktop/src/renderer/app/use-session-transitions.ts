import { useCallback, useState } from "react";

import {
  SessionTransitionCoordinator,
  type SessionTransition,
  type SessionTransitionTarget,
} from "../session-loading.js";

export function useSessionTransitions() {
  const [sessionTransitionCoordinator] = useState(() => new SessionTransitionCoordinator());
  const [sessionTransition, setSessionTransition] = useState<SessionTransition>();

  const beginSessionTransition = useCallback(
    (target: SessionTransitionTarget): SessionTransition => {
      const transition = sessionTransitionCoordinator.begin(target);
      setSessionTransition(transition);
      return transition;
    },
    [sessionTransitionCoordinator],
  );

  const finishSessionTransition = useCallback((transition: SessionTransition): void => {
    setSessionTransition(sessionTransitionCoordinator.finish(transition));
  }, [sessionTransitionCoordinator]);

  const supersedeSessionTransition = useCallback((): void => {
    setSessionTransition(sessionTransitionCoordinator.supersede());
  }, [sessionTransitionCoordinator]);

  const isCurrentSessionTransition = useCallback(
    (transition: SessionTransition): boolean =>
      sessionTransitionCoordinator.isCurrent(transition),
    [sessionTransitionCoordinator],
  );

  return {
    sessionTransitionCoordinator,
    sessionTransition,
    beginSessionTransition,
    finishSessionTransition,
    supersedeSessionTransition,
    isCurrentSessionTransition,
  };
}
