import { interruptSession, respondToInteraction, submitSessionMessage, type ChatSession } from "@promi/client";
import type { AppInteractionResponse, CoreConnection, SessionImage, ThinkingLevel } from "@promi/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";

import { errorMessage } from "../api.js";
import { invalidateCoreState } from "../app-state-query.js";
import { hasPendingMessage } from "../composer-submit.js";
import {
  abandonMessageSend,
  markMessagePendingClearScheduled,
  markMessageRemoteSubmit,
  markMessageRemoteSubmitResolved,
  markMessageSendHandler,
} from "../message-send-profiler.js";
import { CATCH_UP_QUICK_MESSAGE, deliverWrapUpQuickMessage } from "../quick-message.js";

interface MessageSubmissionOptions {
  connection: CoreConnection | undefined;
  activeSessionId: string | undefined;
  activeSessionIdRef: RefObject<string | undefined>;
  remoteRef: RefObject<ChatSession | undefined>;
  showSessionNotice(sessionId: string, message: string): void;
  setNotice: Dispatch<SetStateAction<string | undefined>>;
}

/** Composer-side requests for the active chat: messages, model changes, and interaction replies. */
export function useMessageSubmission({
  connection,
  activeSessionId,
  activeSessionIdRef,
  remoteRef,
  showSessionNotice,
  setNotice,
}: MessageSubmissionOptions) {
  const queryClient = useQueryClient();
  const submitPendingSessionIdsRef = useRef(new Set<string>());
  const [submitPendingSessionIds, setSubmitPendingSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const { mutateAsync: respondToInteractionAsync } = useMutation({
    mutationFn: async (response: AppInteractionResponse) => {
      if (!connection) throw new Error("Promi is not connected");
      await respondToInteraction(connection, response);
    },
    onSuccess: async () => {
      if (connection) await invalidateCoreState(queryClient, connection, "activity");
    },
  });

  const send = useCallback(
    async (text: string, images: readonly SessionImage[]) => {
      const sessionId = activeSessionId;
      if (!sessionId || !connection || submitPendingSessionIdsRef.current.has(sessionId)) return false;
      markMessageSendHandler(sessionId, remoteRef.current?.state.transcript.length ?? 0);
      submitPendingSessionIdsRef.current.add(sessionId);
      setSubmitPendingSessionIds(new Set(submitPendingSessionIdsRef.current));
      try {
        markMessageRemoteSubmit(sessionId);
        const remote = remoteRef.current;
        if (images.length === 0 && remote?.id === sessionId && remote.attached) {
          // Preserve the exact initiating attachment for extension commands/native replacement.
          await remote.submit(text);
        } else {
          await submitSessionMessage(connection, sessionId, text, images);
        }
        markMessageRemoteSubmitResolved(sessionId);
        return true;
      } catch (cause) {
        abandonMessageSend(sessionId);
        showSessionNotice(sessionId, errorMessage(cause));
        return false;
      } finally {
        markMessagePendingClearScheduled(sessionId);
        submitPendingSessionIdsRef.current.delete(sessionId);
        setSubmitPendingSessionIds(new Set(submitPendingSessionIdsRef.current));
      }
    },
    [activeSessionId, connection, showSessionNotice],
  );

  const stop = useCallback(async () => {
    const remote = remoteRef.current;
    const sessionId = remote?.id;
    if (!remote || !sessionId) return;
    try {
      await remote.abort();
    } catch (cause) {
      showSessionNotice(sessionId, errorMessage(cause));
    }
  }, [showSessionNotice]);

  const respondToUi = useCallback(
    async (response: AppInteractionResponse) => {
      const sessionId = activeSessionIdRef.current;
      try {
        await respondToInteractionAsync(response);
      } catch (cause) {
        if (response.kind === "confirm" || response.kind === "credential_select") throw cause;
        if (sessionId) showSessionNotice(sessionId, errorMessage(cause));
        else setNotice(errorMessage(cause));
      }
    },
    [respondToInteractionAsync, showSessionNotice],
  );

  const selectModel = useCallback(async (ref: string, thinking: ThinkingLevel) => {
    const separator = ref.indexOf("/");
    if (separator <= 0) return;
    const remote = remoteRef.current;
    const sessionId = remote?.id;
    if (!remote || !sessionId) return;
    try {
      await remote.setModelEffort({
        provider: ref.slice(0, separator),
        id: ref.slice(separator + 1),
      }, thinking);
    } catch (cause) {
      showSessionNotice(sessionId, errorMessage(cause));
    }
  }, [showSessionNotice]);

  const selectModelPair = useCallback(async (pair: { model: string; thinking: ThinkingLevel }) => {
    const remote = remoteRef.current;
    if (!remote) throw new Error("Promi is still connecting");
    const separator = pair.model.indexOf("/");
    await remote.setModelEffort({ provider: pair.model.slice(0, separator), id: pair.model.slice(separator + 1) }, pair.thinking);
  }, []);

  const selectThinkingLevel = useCallback(async (level: ThinkingLevel) => {
    const remote = remoteRef.current;
    const sessionId = remote?.id;
    if (!remote || !sessionId) return;
    try {
      await remote.setThinking(level);
    } catch (cause) {
      showSessionNotice(sessionId, errorMessage(cause));
    }
  }, [showSessionNotice]);

  // Delivered into the running reply; long tool waits it interrupts still finish with their result.
  const steer = useCallback(async (text: string, images: readonly SessionImage[], intent: "default" | "explicit") => {
    const sessionId = activeSessionId;
    if (!sessionId || !connection) return false;
    // Use the live attachment at click time too, in case a queue update arrived before React painted it.
    const remote = remoteRef.current;
    if (intent === "default" && (!remote?.attached || remote.id !== sessionId || hasPendingMessage(remote.state.snapshot.pendingWork))) {
      return send(text, images);
    }
    try {
      await interruptSession(connection, sessionId, text, images);
      return true;
    } catch (cause) {
      showSessionNotice(sessionId, errorMessage(cause));
      return false;
    }
  }, [activeSessionId, connection, send, showSessionNotice]);
  const getChatSession = useCallback(() => remoteRef.current, []);
  const stopFromComposer = useCallback(() => {
    void stop();
  }, [stop]);
  const submitQuickMessage = useCallback(async (message: string) => {
    const remote = remoteRef.current;
    const sessionId = remote?.id;
    if (!remote || !sessionId) return;
    try {
      await remote.submit(message);
    } catch (cause) {
      showSessionNotice(sessionId, errorMessage(cause));
      throw cause;
    }
  }, [showSessionNotice]);
  const wrapUp = useCallback(async () => {
    const remote = remoteRef.current;
    const sessionId = remote?.id;
    if (!remote || !sessionId) return;
    try {
      await deliverWrapUpQuickMessage(remote);
    } catch (cause) {
      showSessionNotice(sessionId, errorMessage(cause));
      throw cause;
    }
  }, [showSessionNotice]);
  const catchUp = useCallback(
    () => submitQuickMessage(CATCH_UP_QUICK_MESSAGE),
    [submitQuickMessage],
  );

  return {
    submitPendingSessionIds,
    send,
    steer,
    stopFromComposer,
    respondToUi,
    selectModel,
    selectModelPair,
    selectThinkingLevel,
    getChatSession,
    wrapUp,
    catchUp,
  };
}
