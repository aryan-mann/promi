import { changeVoiceChoiceHint, sendAccessPlace } from "../voice/speech-setup.js";
import type { ComposerAction } from "@promi/protocol";
import { AudioLines, Eye, EyeOff, LoaderCircle, Mic, Square, X } from "lucide-react";

import type { DictationHold } from "../voice/use-dictation-hold.js";
import type { VoiceMode } from "../voice/use-voice-mode.js";
import { voiceStatusText } from "../voice/voice-mode.js";
import { LevelMeter } from "./LevelMeter.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { AgentMark } from "./AgentMark.js";

/** Phone labels stay short: the Talk button beside them interrupts, so they don't need to say so. */
/** Beside the composer actions: turns voice mode on and off. */
export function VoiceModeButton({ voice, mobile, disabled, hold }: { voice: VoiceMode; mobile: boolean; disabled: boolean; hold: DictationHold }) {
  if (!voice.available) return null;
  const label = voice.on ? "Turn off voice mode" : "Voice mode";
  const hint = mobile ? "Tap for voice mode, hold to dictate" : "Click for voice mode, hold to append dictation";
  return (
    <Button
      type="button"
      unstyled
      className={mobile ? "mobile-composer-action voice-mode-toggle" : "composer-action voice-mode-toggle"}
      data-testid="voice-mode-toggle"
      aria-pressed={voice.on}
      // Keep focus where it was so Space doesn't press this button again.
      onMouseDown={(event) => event.preventDefault()}
      {...hold.handlers}
      data-hold={hold.enabled || undefined}
      onContextMenu={event => { if (hold.enabled) event.preventDefault(); }}
      onClick={() => { if (!hold.consumeClick()) voice.toggle(); }}
      disabled={disabled && !voice.on}
      aria-label={label}
      aria-description={hold.enabled ? `${hint}. Slide left to cancel.` : undefined}
      title={hold.enabled ? hint : mobile || voice.on ? label : "Voice mode: hold Space to talk and hear replies"}
    >
      <AudioLines size={17} aria-hidden="true" />
    </Button>
  );
}

/**
 * Above the composer while voice mode is on: what it is doing, the Talk button (hold to talk, or
 * tap to start and tap again to send), Stop, hide text, and exit.
 */
export function VoiceModeBar({ voice, mobile }: { voice: VoiceMode; mobile: boolean }) {
  if (!voice.on) return null;
  const busy = voice.status === "thinking" || voice.status === "speaking";
  return (
    <div
      className={mobile ? "voice-mode-bar mobile" : "voice-mode-bar"}
      data-testid="voice-mode-bar"
      data-status={voice.status}
      data-voice={voice.voice ? "plugin" : "browser"}
    >
      <Button
        type="button"
        unstyled
        className="voice-mode-talk"
        data-testid="voice-mode-talk"
        data-listening={voice.status === "listening" ? "true" : undefined}
        aria-label={voice.status === "listening" ? "Send what you said" : "Talk"}
        title="Hold to talk, or tap to start and tap again to send"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          voice.pressTalk();
        }}
        onPointerUp={() => voice.releaseTalk()}
        onPointerCancel={() => voice.releaseTalk()}
        onContextMenu={(event) => event.preventDefault()}
        disabled={voice.status === "transcribing"}
      >
        {voice.status === "transcribing"
          ? <LoaderCircle className="spin" size={18} aria-hidden="true" />
          : <Mic size={18} aria-hidden="true" />}
      </Button>
      <div className="voice-mode-status" role="status" aria-live="polite">
        <AgentMark size={20} state={voice.status === "listening" ? "listening" : voice.status === "speaking" ? "responding" : voice.status === "ready" ? "idle" : "thinking"} />
        {voice.status === "speaking" ? <LevelMeter level={voice.level} className="voice-mode-meter" /> : null}
        <span className="voice-mode-status-text" data-testid="voice-mode-status">{voiceStatusText({ status: voice.status, mobile, spaceTypes: voice.spaceTypes, talk: voice.talk })}</span>
      </div>
      {busy ? (
        <Button
          type="button"
          unstyled
          className="voice-mode-icon"
          data-testid="voice-mode-stop"
          onMouseDown={(event) => event.preventDefault()}
          onClick={voice.interrupt}
          aria-label="Stop speaking"
          title="Stop speaking"
        >
          <Square size={14} fill="currentColor" strokeWidth={0} aria-hidden="true" />
        </Button>
      ) : null}
      <Button
        type="button"
        unstyled
        className="voice-mode-icon"
        data-testid="voice-mode-hide-text"
        aria-pressed={voice.hideText}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => voice.setHideText(!voice.hideText)}
        aria-label={voice.hideText ? "Show reply text" : "Hide reply text"}
        title={voice.hideText ? "Show reply text" : "Hide reply text"}
      >
        {voice.hideText ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      </Button>
      <Button
        type="button"
        unstyled
        className="voice-mode-icon"
        data-testid="voice-mode-exit"
        onMouseDown={(event) => event.preventDefault()}
        onClick={voice.stop}
        aria-label="Turn off voice mode"
        title="Turn off voice mode"
      >
        <X size={16} aria-hidden="true" />
      </Button>
      {voice.notice ? (
        <p className={voice.notice.tone === "error" ? "voice-mode-notice error" : "voice-mode-notice"} data-testid="voice-mode-notice" role={voice.notice.tone === "error" ? "alert" : "status"}>
          {voice.notice.message}
        </p>
      ) : null}
    </div>
  );
}

/** First-use setup comes from speech-plugin metadata, never a renderer-specific provider list. */
function VoiceSetupDialog({ voice }: { voice: VoiceMode }) {
  const output = voice.pendingVoiceSetup;
  const setup = output?.setup;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) voice.dismissVoiceSetup(); }}>
      <DialogContent className="edit-chat-dialog" showCloseButton={!voice.choosingVoice} data-semantic-id="voice-setup-choice">
        <DialogTitle>{setup?.title ?? "Couldn't start voice mode"}</DialogTitle>
        <DialogDescription>
          {setup?.description}
          {output && setup ? ` ${changeVoiceChoiceHint(output)}` : null}
        </DialogDescription>
        {voice.voiceSetupError ? <p role="alert">{voice.voiceSetupError}</p> : null}
        <div className="dialog-actions">
          {setup ? <>
            <Button type="button" variant="outline" disabled={voice.choosingVoice} onClick={() => voice.chooseVoice(false)}>Use browser voice</Button>
            <Button type="button" disabled={voice.choosingVoice} onClick={() => voice.chooseVoice(true)}>{voice.choosingVoice ? "Saving…" : setup.confirmLabel}</Button>
          </> : <Button type="button" variant="outline" onClick={voice.dismissVoiceSetup}>Close</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Voice mode sends what dictation hears, so Promi asks once first. */
export function VoiceModeApprovalDialog({ voice }: { voice: VoiceMode }) {
  if (voice.pendingVoiceSetup || voice.voiceSetupError) return <VoiceSetupDialog voice={voice} />;
  const action: ComposerAction | undefined = voice.pendingApproval;
  if (!action) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) voice.declineSend(); }}>
      <DialogContent className="edit-chat-dialog" showCloseButton={false} data-testid="voice-mode-approval">
        <form onSubmit={(event) => { event.preventDefault(); voice.allowSend(); }}>
          <DialogTitle>Send what you say right away?</DialogTitle>
          <DialogDescription>
            In voice mode, what you say is sent as a message from you in this chat as soon as you let go
            of Space, without showing it to you first. Promi asks once. You can turn this off in {sendAccessPlace(action)}.
          </DialogDescription>
          <div className="dialog-actions">
            <DialogClose render={<Button type="button" variant="outline" />}>Not now</DialogClose>
            <Button type="submit">Allow and start</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
