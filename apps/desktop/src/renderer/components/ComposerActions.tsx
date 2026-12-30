import type { ComposerAction } from "@promi/protocol";
import { sendAccessPlace } from "../voice/speech-setup.js";
import {
  Bot, Calendar, Check, ChevronLeft, Clipboard, Clock, Code, Ellipsis, FileText, Image, Languages, List, LoaderCircle,
  type LucideIcon, Mic, Paperclip, PenLine, Puzzle, Quote, Scissors, Search, Smile, Sparkles, Trash2, Type, WandSparkles, X, Zap,
} from "lucide-react";

import { composerActionKey, splitComposerActions } from "../composer-actions/apply-result.js";
import { formatDictationTime } from "../composer-actions/audio.js";
import type { ComposerActions } from "../composer-actions/use-composer-actions.js";
import { MAX_DICTATION_SECONDS } from "@promi/protocol";
import { LevelMeter } from "./LevelMeter.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu.js";


const ICONS: Record<string, LucideIcon> = {
  mic: Mic, sparkles: Sparkles, wand: WandSparkles, scissors: Scissors, quote: Quote, file: FileText,
  image: Image, paperclip: Paperclip, clipboard: Clipboard, languages: Languages, calendar: Calendar,
  clock: Clock, text: Type, list: List, zap: Zap, smile: Smile, code: Code, search: Search, bot: Bot, pen: PenLine,
};

function ActionIcon({ action, size }: { action: ComposerAction; size: number }) {
  const Icon = (action.icon && ICONS[action.icon]) || (action.input === "audio" ? Mic : Puzzle);
  return <Icon size={size} aria-hidden="true" />;
}

function keepComposerFocus(event: { preventDefault(): void }) {
  event.preventDefault();
}

function actionTitle(action: ComposerAction): string {
  return action.description ? `${action.label}: ${action.description}` : action.label;
}

/**
 * Plugin buttons beside send, in plugin order. A phone keeps two and a wider composer three;
 * the rest go in a "More actions" menu so several plugins still fit.
 */
export function ComposerActionButtons({
  actions,
  composer,
  mobile,
  disabled,
}: {
  actions: readonly ComposerAction[];
  composer: ComposerActions;
  mobile: boolean;
  disabled: boolean;
}) {
  if (actions.length === 0) return null;
  const { inline, overflow } = splitComposerActions(actions, mobile);
  const busy = composer.phase !== "idle";
  const className = mobile ? "mobile-composer-action" : "composer-action";
  return (
    <>
      {inline.map((action) => {
        const starting = composer.phase === "starting" && composer.active === action;
        const label = starting ? "Starting microphone…" : action.label;
        return (
          <Button
            key={composerActionKey(action)}
            type="button"
            unstyled
            className={className}
            data-testid="composer-action"
            data-action={composerActionKey(action)}
            // Keep focus (and the caret) in the text box: on a phone, losing it reflows the composer
            // between press and release, so the tap would miss the button.
            onMouseDown={keepComposerFocus}
            onClick={() => composer.run(action)}
            disabled={disabled || busy}
            aria-label={label}
            title={starting ? label : actionTitle(action)}
          >
            {starting ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <ActionIcon action={action} size={17} />}
          </Button>
        );
      })}
      {overflow.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" unstyled />}
            className={className}
            data-testid="composer-actions-more"
            onMouseDown={keepComposerFocus}
            disabled={disabled || busy}
            aria-label="More actions"
            title="More actions"
          >
            <Ellipsis size={17} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="composer-actions-menu">
            {overflow.map((action) => (
              <DropdownMenuItem
                key={composerActionKey(action)}
                data-testid="composer-action"
                data-action={composerActionKey(action)}
                title={action.description ?? action.pluginName}
                onClick={() => composer.run(action)}
              >
                <ActionIcon action={action} size={15} />
                <span>{action.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}

/** One-shot dictation: release inserts, never submits. Keep the waveform button stationary. */
interface ActionStripProps { composer: ComposerActions; mobile: boolean; discard: boolean }
function DictationStrip({ composer, mobile, discard }: ActionStripProps) {
  const listening = composer.phase === "recording";
  const working = composer.phase === "working";
  return <div className={mobile ? "composer-action-strip mobile quick-dictation" : "composer-action-strip quick-dictation"} data-semantic-id="quick-dictation">
    {listening ? <>
      <span className="quick-dictation-time" role="timer">{formatDictationTime(composer.seconds)}</span>
      <span className="quick-dictation-wave" aria-hidden="true">
        {composer.waveform.map((level, index) => <i key={index} style={{ transform: `scaleY(${0.1 + 0.9 * level})` }} />)}
      </span>
      <span className="quick-dictation-hint" role="status">{discard
        ? <><Trash2 size={15} /> Release to cancel</>
        : <><ChevronLeft size={15} /> Slide to cancel</>}</span>
    </> : <>
      <div className="composer-action-status" role="status">
        <LoaderCircle className="spin" size={16} />{working ? "Transcribing…" : "Starting microphone…"}
      </div>
      <Button unstyled type="button" className="composer-action-cancel" aria-label="Cancel dictation" onClick={composer.cancel}><X size={17} /></Button>
    </>}
  </div>;
}

/**
 * Takes the place of the text box while an action records or runs: cancel, then a live level and
 * timer with done (or the five-minute limit) for audio, or a spinner while the plugin works.
 */
export function ComposerActionStrip({ composer, mobile, discard }: ActionStripProps) {
  if (composer.dictating) return <DictationStrip composer={composer} mobile={mobile} discard={discard} />;
  const action = composer.active;
  const working = composer.phase === "working";
  const recording = composer.phase === "recording";
  const remaining = MAX_DICTATION_SECONDS - composer.seconds;
  const cancelLabel = recording ? "Cancel recording" : `Cancel ${action?.label ?? "action"}`;
  return (
    <div
      className={mobile ? "composer-action-strip mobile" : "composer-action-strip"}
      data-testid="composer-action-strip"
      data-phase={composer.phase}
    >
      <Button type="button" unstyled className="composer-action-cancel" onClick={composer.cancel} aria-label={cancelLabel} title={cancelLabel}>
        <X size={17} aria-hidden="true" />
      </Button>
      <div className="composer-action-status" role="status" aria-live="polite">
        {recording ? (
          <>
            <LevelMeter level={composer.level} />
            <span className="composer-action-time">{formatDictationTime(composer.seconds)}</span>
            <span className="composer-action-hint">
              {remaining <= 30 ? `Stops in ${String(Math.max(0, Math.ceil(remaining)))}s` : "Listening"}
            </span>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" size={16} aria-hidden="true" />
            <span className="composer-action-hint">
              {working ? (action?.input === "audio" ? "Transcribing…" : `${action?.label ?? "Working"}…`) : "Starting microphone…"}
            </span>
          </>
        )}
      </div>
      {action?.input === "audio" ? (
        <Button
          type="button"
          size="icon"
          unstyled={mobile}
          className={mobile ? "mobile-composer-send" : "circle send"}
          data-testid="composer-action-done"
          onClick={composer.finish}
          disabled={!recording}
          aria-label="Finish recording"
          title="Finish recording"
        >
          <Check size={17} strokeWidth={2.25} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

/** Why the last action changed nothing, under the composer until dismissed or retried. */
export function ComposerActionNoticeLine({ composer }: { composer: ComposerActions }) {
  const notice = composer.notice;
  if (!notice) return null;
  return (
    <p
      className={notice.tone === "error" ? "composer-note composer-action-notice error" : "composer-note composer-action-notice"}
      role={notice.tone === "error" ? "alert" : "status"}
      data-testid="composer-action-notice"
    >
      <span>{notice.message}</span>
      <Button unstyled type="button" className="composer-action-notice-dismiss" onClick={composer.dismissNotice} aria-label="Dismiss" title="Dismiss">
        <X size={13} aria-hidden="true" />
      </Button>
    </p>
  );
}

/** Asked once per plugin before its first action that sends a message by itself. */
export function ComposerSendApprovalDialog({ composer }: { composer: ComposerActions }) {
  const action = composer.pendingApproval;
  if (!action) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) composer.declineSend(); }}>
      <DialogContent className="edit-chat-dialog" showCloseButton={false} data-testid="composer-send-approval">
        <form onSubmit={(event) => { event.preventDefault(); composer.allowSend(); }}>
          <DialogTitle>Let {action.pluginName} send messages?</DialogTitle>
          <DialogDescription>
            “{action.label}” sends what {action.pluginName} writes as a message from you in this chat, without
            showing it to you first. Promi asks once for this plugin. You can turn it off in {sendAccessPlace(action)}.
          </DialogDescription>
          <div className="dialog-actions">
            <DialogClose render={<Button type="button" variant="outline" />}>Not now</DialogClose>
            <Button type="submit">Allow and run</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
