import { replaySession as replaySessionRequest, rewindSessionInput as rewindSessionRequest } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { errorMessage } from "../api.js";
import { copyText } from "../clipboard.js";
import { useRecoveredDraftOffer } from "../components/RecoveredDraftOffer.js";
import { draftForSession, isSessionActionBusy, type SessionComposerDraft } from "../session-loading.js";

interface TranscriptActionsOptions {
  connection: CoreConnection | undefined;
  activeSessionId: string | undefined;
  /** Main Chat, when its full page should offer unsent text from the retired mobile field. */
  recoveredDraftChatId: string | undefined;
  showSessionNotice(sessionId: string, message: string): void;
  setNotice: Dispatch<SetStateAction<string | undefined>>;
}

/** Message actions from the transcript and the composer drafts they restore. */
export function useTranscriptActions({
  connection,
  activeSessionId,
  recoveredDraftChatId,
  showSessionNotice,
  setNotice,
}: TranscriptActionsOptions) {
  const messageActionCountsRef = useRef(new Map<string, number>());
  const [messageActionBusySessionIds, setMessageActionBusySessionIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [composerDraft, setComposerDraft] = useState<SessionComposerDraft>();
  const composerDraftId = useRef(0);

  const beginMessageAction = useCallback((sessionId: string): void => {
    messageActionCountsRef.current.set(
      sessionId,
      (messageActionCountsRef.current.get(sessionId) ?? 0) + 1,
    );
    setMessageActionBusySessionIds(new Set(messageActionCountsRef.current.keys()));
  }, []);

  const finishMessageAction = useCallback((sessionId: string): void => {
    const remaining = (messageActionCountsRef.current.get(sessionId) ?? 1) - 1;
    if (remaining > 0) messageActionCountsRef.current.set(sessionId, remaining);
    else messageActionCountsRef.current.delete(sessionId);
    setMessageActionBusySessionIds(new Set(messageActionCountsRef.current.keys()));
  }, []);

  const rewindMessage = useCallback(
    async (messageId: string) => {
      if (!connection || !activeSessionId) return;
      const sessionId = activeSessionId;
      beginMessageAction(sessionId);
      try {
        const restored = await rewindSessionRequest(connection, sessionId, messageId);
        composerDraftId.current += 1;
        setComposerDraft({ id: composerDraftId.current, sessionId, text: restored.text, images: restored.images });
        if (restored.attachmentNotice) showSessionNotice(sessionId, `${restored.attachmentNotice} Existing draft attachments were kept; review them before sending.`);
      } catch (cause) {
        showSessionNotice(sessionId, errorMessage(cause));
      } finally {
        finishMessageAction(sessionId);
      }
    },
    [
      activeSessionId,
      beginMessageAction,
      connection,
      finishMessageAction,
      showSessionNotice,
    ],
  );

  const copyAssistantMessage = useCallback(async (text: string) => {
    try {
      await copyText(text, "Could not copy this response");
    } catch (cause) {
      setNotice(errorMessage(cause));
    }
  }, []);

  const replayMessage = useCallback(
    async (messageId: string, ref: string) => {
      if (!connection || !activeSessionId) return;
      const separator = ref.indexOf("/");
      if (separator <= 0) return;
      const sessionId = activeSessionId;
      beginMessageAction(sessionId);
      try {
        await replaySessionRequest(connection, sessionId, messageId, {
          provider: ref.slice(0, separator),
          id: ref.slice(separator + 1),
        });
      } catch (cause) {
        showSessionNotice(sessionId, errorMessage(cause));
      } finally {
        finishMessageAction(sessionId);
      }
    },
    [
      activeSessionId,
      beginMessageAction,
      connection,
      finishMessageAction,
      showSessionNotice,
    ],
  );

  const composerDraftApplied = useCallback((id: number, sessionId: string | undefined) => {
    setComposerDraft((current) =>
      current?.id === id && current.sessionId === sessionId ? undefined : current,
    );
  }, []);

  const activeMessageActionBusy = isSessionActionBusy(
    messageActionBusySessionIds,
    activeSessionId,
  );
  const activeComposerDraft = draftForSession(composerDraft, activeSessionId);
  // Unsent text from the retired mobile Ask Promi field, offered on the full-screen page too.
  const recoveredMainDraft = useRecoveredDraftOffer(recoveredDraftChatId);
  const { take: takeRecoveredMainDraft, applied: recoveredMainDraftApplied } = recoveredMainDraft;
  const restoreRecoveredMainDraft = useCallback(() => {
    if (!activeSessionId) return;
    composerDraftId.current += 1;
    const text = takeRecoveredMainDraft(composerDraftId.current);
    if (text) setComposerDraft({ id: composerDraftId.current, sessionId: activeSessionId, text, mode: "append" });
  }, [activeSessionId, takeRecoveredMainDraft]);
  const pageComposerDraftApplied = useCallback((id: number, sessionId: string | undefined) => {
    composerDraftApplied(id, sessionId);
    recoveredMainDraftApplied(id);
  }, [composerDraftApplied, recoveredMainDraftApplied]);
  const rewindFromTranscript = useCallback((messageId: string) => {
    void rewindMessage(messageId);
  }, [rewindMessage]);
  const copyFromTranscript = useCallback((text: string) => {
    void copyAssistantMessage(text);
  }, [copyAssistantMessage]);
  const replayFromTranscript = useCallback((messageId: string, ref: string) => {
    void replayMessage(messageId, ref);
  }, [replayMessage]);

  return {
    activeMessageActionBusy,
    activeComposerDraft,
    recoveredMainDraft,
    restoreRecoveredMainDraft,
    pageComposerDraftApplied,
    rewindFromTranscript,
    copyFromTranscript,
    replayFromTranscript,
  };
}
