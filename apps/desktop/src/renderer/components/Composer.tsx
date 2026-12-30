import type { ChatSession } from "@promi/client";
import {
  MAX_SESSION_MESSAGE_CHARS, type AppCommand, type SessionContextUsage,
  type SessionImage, type SessionPhase, type TransientNotice,
} from "@promi/protocol";
import { memo, type ClipboardEvent, type DragEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { formatPicks, removePicks, usePicks } from "../picking/picks.js";
import { canLeavePick, clearPicking, setPickMode, usePicking } from "../picking/pick-session.js";
import { ComposerDraftChips } from "./ComposerOverlay.js";
import { PicksChip } from "../picking/PickReview.js";
import { ReplyPicker } from "../picking/ReplyPicker.js";
import { useCoreConnection } from "../app-state-query.js";
import { clipboardUploadFiles } from "../clipboard-uploads.js";
import { useComposerActionList, useSpeechOutputList } from "../composer-actions/actions-query.js";
import { composerButtonActions, insertText, replaceText } from "../composer-actions/apply-result.js";
import { type ComposerActionOutput, useComposerActions } from "../composer-actions/use-composer-actions.js";
import { formatDocumentAttachments, formatUploadReferences } from "../composer-attachments.js";
import { applyComposerDraft, readComposerDraft, saveComposerDraft, type ComposerDraft } from "../composer-draft.js";
import { composerSubmitActions, routeComposerSubmit, type ComposerSubmitMode } from "../composer-submit.js";
import type { ConversationTurnCost } from "../conversation-costs.js";
import { beginMessageSend } from "../message-send-profiler.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { useOfferReadAloud } from "../voice/read-aloud.js";
import { useDictationHold } from "../voice/use-dictation-hold.js";
import { useVoiceMode } from "../voice/use-voice-mode.js";
import {
  ComposerActionButtons, ComposerActionNoticeLine, ComposerActionStrip, ComposerSendApprovalDialog,
} from "./ComposerActions.js";
import { ComposerImageViewer } from "./ComposerImageViewer.js";
import { VoiceModeApprovalDialog, VoiceModeBar, VoiceModeButton } from "./VoiceMode.js";
import { composerImagePayload } from "./composer/attachment-images.js";
import { ComposerAttachmentChips, ComposerAttachmentPicker, MobileComposerAttachButton } from "./composer/ComposerAttachments.js";
import { MobileComposerBar } from "./composer/MobileComposerBar.js";
import { ComposerSketchButton } from "./composer/ComposerSketch.js";
import { ComposerSendControls } from "./composer/ComposerSendControls.js";
import { useComposerSuggestions } from "./composer/ComposerSuggestions.js";
import { VOICE_COMMAND, withVoiceCommand, withConnectionsCommand, openConnections } from "./composer/suggestion-queries.js";
import { useComposerAttachments } from "./composer/use-composer-attachments.js";
import { useComposerTextareaSize } from "./composer/use-composer-textarea-size.js";
import { Popover } from "./ui/popover.js";
import { Textarea } from "./ui/textarea.js";
import { toast } from "./ui/toast.js";

export {
  applyComposerImageDraft, composerImagePayload, isSupportedImageType, mergeUniqueComposerImages, type ComposerImage,
} from "./composer/attachment-images.js";
export { ContextUsage, CostHistory, CostHistoryContent, costSummaryLabel } from "./composer/ConversationUsage.js";
export {
  composerActiveCursor, composerMentionQuery, slashCommandArgumentQuery, slashCommandQuery,
  type ComposerMentionQuery, type SlashCommandArgumentQuery, VOICE_COMMAND, withVoiceCommand,
} from "./composer/suggestion-queries.js";

export type ComposerDisabledReason =
  | "opening"
  | "reconnecting"
  | "interaction"
  | "submitting"
  | "model";

interface ComposerProps {
  sessionId?: string;
  disabledReason?: ComposerDisabledReason;
  streaming: boolean;
  /** Another message is already waiting or being sent from the queue. */
  hasQueuedMessage?: boolean;
  interruptible: boolean;
  phase?: SessionPhase;
  commands: readonly AppCommand[];
  /** Changes when the chat's extensions reload; suggestion triggers are fetched again. */
  extensionGeneration?: number;
  contextUsage?: SessionContextUsage;
  notices: readonly TransientNotice[];
  costHistory: readonly ConversationTurnCost[];
  draft?: ComposerDraft;
  onDraftApplied(id: number, sessionId: string | undefined): void;
  onSend: (text: string, images: readonly SessionImage[]) => Promise<boolean>;
  /** Delivers a message into the reply that is running now, instead of queueing it for after. */
  onSteer?: (text: string, images: readonly SessionImage[], intent: "default" | "explicit") => Promise<boolean>;
  onStop: () => void;
  /** The open chat, which voice mode reads replies from as they stream. */
  getChatSession?: () => ChatSession | undefined;
  /** Rendered beside context usage below the field. */
  model?: ReactNode;
  /** The current chat’s display name. */
  chatTitle?: string;
  /** Phones: the round button at the left of the bar under the field (the nav island for a page conversation). */
  mobileLeading?: ReactNode;
  /** Phones: the round button at the right of the bar under the field (the canvas island). */
  mobileTrailing?: ReactNode;
}

export function composerDisabledPlaceholder(reason: ComposerDisabledReason): string {
  switch (reason) {
    case "opening":
      return "Opening chat...";
    case "reconnecting":
      return "Reconnecting...";
    case "interaction":
      return "Finish the request above...";
    case "submitting":
      return "Sending...";
    case "model":
      return "Connect or choose a model to send a message";
  }
}

/**
 * One rounded field holding the message and everything that acts on it.
 *
 * The controls live inside the field rather than beside it because they all belong to the
 * message being written: which model will answer it and sending it. Phones keep + and Send
 * in the field, with shortcuts for attachments, voice and sketch in the bar under it.
 */
export const Composer = memo(function Composer({
  sessionId,
  disabledReason,
  streaming,
  hasQueuedMessage = false,
  interruptible,
  phase,
  commands,
  extensionGeneration,
  draft,
  onDraftApplied,
  onSend,
  onSteer,
  onStop,
  getChatSession,
  chatTitle = "Chat",
  mobileLeading,
  mobileTrailing,
}: ComposerProps) {
  const mobile = useMobileLayout();
  const ComposerTextarea = mobile ? "textarea" : Textarea;
  const connection = useCoreConnection();
  const [sendPending, setSendPending] = useState(false);
  const [text, setText] = useState(() => readComposerDraft(sessionId));
  const appliedDraftId = useRef<number>(undefined);
  const textRef = useRef(text);
  const updateDraftText = useCallback((next: string) => {
    textRef.current = next;
    setText(next);
    // Keep in-memory drafts synchronous and debounce localStorage writes off the keystroke path.
    saveComposerDraft(sessionId, next);
  }, [sessionId]);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [previewImageId, setPreviewImageId] = useState<string>();
  const [selectionSlot, setSelectionSlot] = useState<HTMLDivElement | null>(null);
  const picks = usePicks(sessionId);
  const picking = usePicking(sessionId, state => Boolean(state.mode || state.edit));
  const pickingReply = usePicking(mobile ? sessionId : undefined, state => state.mode === "reply");
  const startPicking = sessionId ? () => setPickMode(sessionId, "reply") : undefined;
  const [draggingAttachment, setDraggingAttachment] = useState(false);
  const attachments = useComposerAttachments(connection, sessionId, disabledReason !== undefined || sendPending, textRef);
  const { attachmentPending, images, documents, addFiles, restoreImages, showAttachmentError } = attachments;
  const disabled = disabledReason !== undefined || sendPending || attachmentPending;

  // Plugin composer actions. Their text goes where the caret was when the action started, replaces
  // the selection (or draft), or, for a plugin the user allowed to, is sent as a message.
  const composerActionList = useComposerActionList();
  // The waveform owns both voice mode and hold-to-dictate.
  const buttonActions = useMemo(() => composerButtonActions(composerActionList), [composerActionList]);
  const actionsAvailable = buttonActions.length > 0 && sessionId !== undefined;
  const placeText = (next: { text: string; caret: number }) => {
    updateDraftText(next.text);
    setCommandMenuDismissed(false);
    requestAnimationFrame(() => {
      const element = textarea.current;
      if (!element) return;
      if (!mobile) element.focus();
      element.setSelectionRange(next.caret, next.caret);
      syncCursor(next.text, next.caret);
    });
  };
  const composerActions = useComposerActions({
    connection,
    sessionId,
    getDraft: () => {
      const element = textarea.current;
      const draftText = textRef.current;
      return element && element.value === draftText
        ? { text: draftText, selectionStart: element.selectionStart, selectionEnd: element.selectionEnd }
        : { text: draftText, selectionStart: draftText.length, selectionEnd: draftText.length };
    },
    onResult: async ({ action, text: output, result, draft: asked }: ComposerActionOutput) => {
      // The text box is hidden while an action runs, so the draft is still the one it was given.
      if (result === "insert") {
        const draft = textRef.current;
        // Desktop holds append, even if the user left text selected. Phone dictation
        // and ordinary insert actions still use the captured caret or selection.
        const range = !mobile && action.input === "audio"
          ? { start: draft.length, end: draft.length }
          : { start: asked.selectionStart, end: asked.selectionEnd };
        placeText(insertText(draft, range, output));
      } else if (result === "replace") placeText(replaceText({ ...asked, text: textRef.current }, output));
      else if (!(await onSend(output, []))) throw new Error(`Couldn't send ${action.label}'s message. Try again.`);
    },
  });
  const actionBusy = composerActions.dictating || (composerActions.phase !== "idle" && composerActions.phase !== "starting");
  const voice = useVoiceMode({
    connection,
    sessionId,
    getChatSession,
    actions: composerActionList,
    speechOutputs: useSpeechOutputList(),
    composerActions,
    turnRunning: streaming,
    onInterrupt: onStop,
  });
  const hold = useDictationHold(sessionId, !voice.on && !disabled && !picking ? voice.dictation : undefined, composerActions);
  // Replies in the transcript offer "Say out loud" with this chat's voice.
  useOfferReadAloud(voice.readAloud);
  // `/voice` turns voice mode on or off here, without reaching the core. It needs a dictation
  // plugin, like the voice mode button, and replaces any core command of the same name.
  const allCommands = useMemo(() => withConnectionsCommand(withVoiceCommand(commands, voice.available)), [commands, voice.available]);
  const runVoiceCommand = (): void => {
    updateDraftText("");
    setCommandMenuDismissed(false);
    // Runs within the key press or click, so voice mode may start audio.
    voice.toggle();
  };
  const suggestions = useComposerSuggestions({
    connection, sessionId, extensionGeneration, disabled, commands, allCommands,
    text, textRef, updateDraftText, textarea, runVoiceCommand,
  });
  const { setDismissed: setCommandMenuDismissed, syncCursor } = suggestions;

  // Blurring on press would bring the mobile bar back and move + or Send before the click lands.
  const keepDraftFocus = (event: MouseEvent<HTMLElement>) => {
    if (event.button === 0 && document.activeElement === textarea.current) event.preventDefault();
  };

  useEffect(() => {
    if (!draft || appliedDraftId.current === draft.id) return;
    appliedDraftId.current = draft.id;
    updateDraftText(applyComposerDraft(textRef.current, draft));
    if (draft.images?.length) restoreImages(draft);
    setCommandMenuDismissed(false);
    onDraftApplied(draft.id, sessionId);
    requestAnimationFrame(() => textarea.current?.focus());
  }, [draft, onDraftApplied, restoreImages, sessionId, setCommandMenuDismissed, updateDraftText]);

  useComposerTextareaSize(textarea, text, textRef, mobile, actionBusy);

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = clipboardUploadFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    setDraggingAttachment(false);
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  };

  const hasAttachments = images.length > 0 || documents.length > 0 || picks.length > 0;
  const submit = async (mode: ComposerSubmitMode = "default"): Promise<void> => {
    const trimmed = text.trim();
    if ((trimmed.length === 0 && !hasAttachments) || disabled) return;
    if (sessionId && !canLeavePick(sessionId)) return;
    if (/^\/connections(?:\s|$)/iu.test(trimmed)) {
      updateDraftText(trimmed.slice("/connections".length).trimStart());
      setCommandMenuDismissed(false);
      openConnections();
      return;
    }
    if (voice.available && trimmed.toLowerCase() === `/${VOICE_COMMAND.name}`) {
      runVoiceCommand();
      return;
    }
    const commandName = trimmed.startsWith("/") ? trimmed.slice(1).split(/\s/, 1)[0] : undefined;
    const attachmentCommand = commandName
      ? commands.some((command) => command.source === "command" && command.name === commandName)
      : false;
    if (attachmentCommand && hasAttachments) {
      showAttachmentError("Commands cannot receive attachments. Send them as a message instead.");
      return;
    }
    const references = formatUploadReferences(documents, images.length);
    const baseMessage = [trimmed, formatPicks(picks), references].filter(Boolean).join("\n\n");
    if (baseMessage.length > MAX_SESSION_MESSAGE_CHARS) {
      showAttachmentError("The message is too long. Shorten it or remove an attachment.");
      return;
    }
    const legacyDocuments = documents.filter(document => !document.path);
    const formattedDocuments = formatDocumentAttachments(
      legacyDocuments,
      MAX_SESSION_MESSAGE_CHARS - baseMessage.length - (baseMessage && legacyDocuments.length ? 2 : 0),
    );
    if (legacyDocuments.length > 0 && !formattedDocuments.text) {
      showAttachmentError("The message is too long to include the attached documents");
      return;
    }
    if (formattedDocuments.truncated) {
      toast.add({
        title: "Attachment content truncated",
        description: "The files exceed the message context limit, so only the beginning will be sent.",
      });
    }
    const messageText = [baseMessage, formattedDocuments.text].filter(Boolean).join("\n\n");
    const messageImages = [...images, ...documents.flatMap(document => document.images)].map(composerImagePayload);
    beginMessageSend(sessionId);
    setSendPending(true);
    let accepted: boolean;
    try {
      const route = routeComposerSubmit(attachmentCommand ? "command" : submitActions.primary, mode);
      accepted = route !== "submit" && onSteer
        ? await onSteer(messageText, messageImages, route === "steer-explicit" ? "explicit" : "default")
        : await onSend(messageText, messageImages);
    } catch (error) {
      toast.add({
        title: "Could not send message",
        description: error instanceof Error ? error.message : "Try again",
        type: "error",
      });
      return;
    } finally {
      setSendPending(false);
    }
    if (!accepted) return;
    updateDraftText("");
    attachments.clearSent(documents);
    if (sessionId) removePicks(sessionId, picks);
    if (sessionId && canLeavePick(sessionId, false)) clearPicking(sessionId);
    setCommandMenuDismissed(false);
  };

  const showStop = streaming && text.trim().length === 0 && !hasAttachments;
  const submittedCommandName = /^\/([^\s]+)/u.exec(text.trim())?.[1];
  const submittedCommand = submittedCommandName !== undefined && allCommands.some(command =>
    command.name === submittedCommandName && (command.source === "command" || command.source === "prompt" || command.source === "skill"));
  const submitActions = composerSubmitActions({ streaming, command: submittedCommand, canSteer: onSteer !== undefined && !mobile, hasQueue: hasQueuedMessage });
  const sendDisabled = disabled || (text.trim().length === 0 && !hasAttachments);
  const attachmentPicker = (
    <ComposerAttachmentPicker disabled={disabled} addFiles={addFiles}
      onPick={mobile && sessionId ? () => {
        textarea.current?.blur();
        setCommandMenuDismissed(true);
        setPickMode(sessionId, pickingReply ? undefined : "reply");
      } : startPicking} />
  );
  // Voice mode and plugin actions: beside Send on desktop, in the bar under the field on phones.
  const voiceAndActions = (
    <>
      {sessionId !== undefined ? (
        <VoiceModeButton voice={voice} mobile={mobile} hold={hold}
          disabled={disabledReason !== undefined || composerActions.phase === "working" || (composerActions.phase !== "idle" && !composerActions.dictating)} />
      ) : null}
      {actionsAvailable ? (
        <ComposerActionButtons
          actions={buttonActions}
          composer={composerActions}
          mobile={mobile}
          disabled={disabledReason !== undefined}
        />
      ) : null}
    </>
  );

  return (
    <Popover
      open={suggestions.open}
      onOpenChange={(open, details) => {
        if (!open && details.reason !== "focus-out") setCommandMenuDismissed(true);
      }}
    >
      <div
        className={draggingAttachment ? "composer-area dragging-image" : "composer-area"}
        data-testid="message-composer"
        data-semantic-id="message-composer"
        data-layout={mobile ? "mobile" : "desktop"}
        data-state={disabledReason ?? (attachmentPending ? "preparing-attachment" : sendPending ? "submitting" : streaming ? "working" : "ready")}
        data-voice-mode={voice.on ? voice.status : undefined}
        data-dictation={composerActions.dictating ? (hold.discard ? "discard" : composerActions.phase) : undefined}
        onDragEnter={(event) => {
          if ([...event.dataTransfer.types].includes("Files")) setDraggingAttachment(true);
        }}
        onDragOver={(event) => {
          if (![...event.dataTransfer.types].includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setDraggingAttachment(false);
          }
        }}
        onDrop={handleDrop}
      >
        <ComposerImageViewer
          images={attachments.previewImages}
          selectedId={previewImageId}
          onSelectedIdChange={setPreviewImageId}
        />
        <VoiceModeBar voice={voice} mobile={mobile} />
        {sessionId && <ComposerDraftChips>
          <PicksChip key={sessionId} sessionId={sessionId} disabled={disabled} />
        </ComposerDraftChips>}
        {sessionId && (!disabled || picking) && <ReplyPicker key={sessionId} sessionId={sessionId} actionSlot={selectionSlot} />}
        <div className={mobile ? "mobile-composer-line" : "composer-line"}>
          <div className={mobile ? "mobile-composer-row" : "composer-row"} data-testid="composer-draft" data-semantic-id="composer-draft">
            <div className={mobile ? "mobile-composer-field" : "composer"} ref={suggestions.anchor}>
              <ComposerAttachmentChips
                mobile={mobile}
                fileChips={attachments.fileChips}
                inlineImages={attachments.inlineImages}
                removeDocument={attachments.removeDocument}
                setPreviewImageId={setPreviewImageId}
              />
              <div className={mobile ? "mobile-composer-input-row" : "composer-input-row"} data-action-busy={actionBusy ? "true" : undefined}>
                {actionBusy ? null : mobile ? (
                  <div className="mobile-composer-add" data-semantic-id="mobile-composer-add" onMouseDown={keepDraftFocus}>
                    {attachmentPicker}
                  </div>
                ) : attachmentPicker}
                {actionBusy ? <ComposerActionStrip composer={composerActions} mobile={mobile} discard={hold.discard} /> : (
                  <ComposerTextarea
                    ref={textarea}
                    className={mobile ? "mobile-composer-textarea" : "composer-textarea"}
                    aria-label={`Message ${chatTitle}`}
                    data-testid="composer-input"
                    onFocus={() => { if (sessionId && picking && canLeavePick(sessionId, false)) setPickMode(sessionId); }}
                    value={text}
                    onChange={(event) => {
                      const nextText = event.target.value;
                      updateDraftText(nextText);
                      syncCursor(nextText, event.target.selectionStart);
                      if (suggestions.dismissed) setCommandMenuDismissed(false);
                    }}
                    onSelect={({ currentTarget: field }) => syncCursor(field.value, field.selectionStart === field.selectionEnd ? field.selectionStart : undefined)}
                    onKeyDown={(event) => suggestions.handleKeyDown(event, submit)}
                    onPaste={handlePaste}
                    placeholder={
                      disabledReason
                        ? composerDisabledPlaceholder(disabledReason)
                        : voice.on && !mobile ? "Hold Space to talk, or type" : chatTitle
                    }
                    disabled={disabled}
                    rows={1}
                    spellCheck
                  />
                )}

                {/* The desktop waveform owns pointer capture until the hold ends. */}
                {actionBusy && (mobile || !composerActions.dictating) ? null : (
                  <div className={mobile ? "mobile-composer-controls" : "composer-controls"} data-semantic-id="composer-send-controls" data-testid="composer-send-controls"
                    onMouseDown={mobile ? keepDraftFocus : undefined}>
                    {mobile ? null : voiceAndActions}
                    <ComposerSendControls
                      mobile={mobile}
                      action={showStop
                        ? { kind: "stop", phase, interruptible, onStop: voice.on ? voice.interrupt : onStop }
                        : {
                            kind: "submit", primary: submitActions.primary, alternate: submitActions.alternate,
                            disabled: sendDisabled, submit,
                          }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
          {mobile ? (
            <MobileComposerBar leading={mobileLeading} trailing={mobileTrailing} selectionRef={setSelectionSlot}>
              <MobileComposerAttachButton disabled={disabled} addFiles={addFiles} onPick={startPicking} />
              {voiceAndActions}
              <ComposerSketchButton disabled={disabled} onSave={(file) => void addFiles([file])} />
            </MobileComposerBar>
          ) : null}
        </div>

        <ComposerActionNoticeLine composer={composerActions} />
        <ComposerSendApprovalDialog composer={composerActions} />
        <VoiceModeApprovalDialog voice={voice} />

        {suggestions.popup}

        {attachmentPending ? (
          <p className="composer-note">Preparing attachment…</p>
        ) : null}
      </div>
    </Popover>
  );
});
