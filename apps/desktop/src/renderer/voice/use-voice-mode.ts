import { CoreHttpError, setComposerSendAllowed, setVoiceMode, synthesizeSpeech, updateConfig, updatePlugin, type ChatSession } from "@promi/client";
import { VOICE_OWNER, type ComposerAction, type CoreConnection, type SpeechOutput } from "@promi/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ReadAloud } from "./read-aloud.js";
import { invalidateComposerSendAccess, invalidateSpeechOutputs, speechSetupOptions } from "../composer-actions/actions-query.js";
import { browserVoiceChoiceNotice, firstSpeechSetup, firstSpeechVoice } from "./speech-setup.js";
import type { ComposerActions } from "../composer-actions/use-composer-actions.js";
import { decodeSpeechWav, SpeechPlayer, type SpeechEvent, type SynthesizedClip } from "./speech-player.js";
import { BrowserVoiceSink, CombinedSink, WebAudioSink } from "./speech-sinks.js";
import { sentencesToSpeak } from "./speech-text.js";
import { ReplyReader, spaceTalks, talkRelease, talkSteps, voiceStatus, type TalkInput, type VoiceStatus } from "./voice-mode.js";

const HIDE_TEXT_KEY = "promi.voiceMode.hideText";
/** Voice mode events for diagnostics and end-to-end checks; nothing listens in normal use. */
export const VOICE_EVENT = "promi-voice";

export interface VoiceModeNotice {
  readonly tone: "info" | "error";
  readonly message: string;
}

export interface VoiceMode {
  /** Voice mode needs dictation (an audio action) to hear the user. */
  readonly available: boolean;
  /** Only a draft-inserting action may be offered for hold-to-dictate. */
  readonly dictation: ComposerAction | undefined;
  readonly on: boolean;
  readonly status: VoiceStatus;
  /** While speaking, how loud the reply is (0–1), for the waveform. */
  readonly level: number;
  readonly hideText: boolean;
  /** Space types where the cursor is now (a text field, or a message box with text in it). */
  readonly spaceTypes: boolean;
  /** How the user is talking, while listening. */
  readonly talk: TalkInput | undefined;
  /** The plugin voice in use, or undefined for the browser's own voice. */
  readonly voice: SpeechOutput | undefined;
  readonly notice: VoiceModeNotice | undefined;
  /** The transcriber's plugin must be allowed to send what it hears before voice mode starts. */
  readonly pendingApproval: ComposerAction | undefined;
  readonly pendingVoiceSetup: SpeechOutput | undefined;
  readonly voiceSetupError: string | undefined;
  readonly choosingVoice: boolean;
  chooseVoice(local: boolean): void;
  dismissVoiceSetup(): void;
  /** Call from a click: audio may only start from a user gesture. */
  toggle(): void;
  stop(): void;
  setHideText(hide: boolean): void;
  allowSend(): void;
  declineSend(): void;
  /** The Talk button: hold to talk, or tap to start and tap again to send. */
  pressTalk(): void;
  releaseTalk(): void;
  /** Stop speaking and stop the reply, without listening. */
  interrupt(): void;
  /**
   * Reads one reply aloud again, from a click, whether or not voice mode is on; undefined without
   * a voice. In voice mode it replaces whatever was being said, including the reply in progress.
   */
  readonly readAloud: ReadAloud | undefined;
}

function readHideText(): boolean {
  try { return window.localStorage.getItem(HIDE_TEXT_KEY) === "true"; } catch { return false; }
}

function emit(detail: Record<string, unknown>): void {
  window.dispatchEvent(new CustomEvent(VOICE_EVENT, { detail: { ...detail, at: performance.now() } }));
}

/**
 * Voice mode for one chat: hold Space (or the Talk button) to talk, release to send what was
 * heard, and hear the reply sentence by sentence as it streams. Talking again interrupts speech and
 * the reply. Speech comes from the first enabled plugin voice and falls back to the browser's.
 */
export function useVoiceMode(options: {
  readonly connection: CoreConnection | undefined;
  readonly sessionId: string | undefined;
  readonly getChatSession: (() => ChatSession | undefined) | undefined;
  readonly actions: readonly ComposerAction[];
  readonly speechOutputs: readonly SpeechOutput[];
  readonly composerActions: ComposerActions;
  readonly turnRunning: boolean;
  readonly onInterrupt: () => void;
}): VoiceMode {
  const { connection, sessionId, getChatSession, composerActions, turnRunning } = options;
  const queryClient = useQueryClient();
  const transcriber = options.actions.find((action) => action.input === "audio");
  const voice = firstSpeechVoice(options.speechOutputs);
  const [on, setOn] = useState(false);
  const [hideText, setHideTextState] = useState(readHideText);
  const [speaking, setSpeaking] = useState(false);
  const [notice, setNotice] = useState<VoiceModeNotice>();
  const [pendingApproval, setPendingApproval] = useState<ComposerAction>();
  const [pendingVoiceSetup, setPendingVoiceSetup] = useState<SpeechOutput>();
  const [voiceSetupError, setVoiceSetupError] = useState<string>();
  const entryRequest = useRef(0);
  useEffect(() => () => { entryRequest.current += 1; }, []);
  const saveVoiceChoice = useMutation({
    mutationFn: async ({ output, enabled }: { output: SpeechOutput; enabled: boolean }) => {
      if (!connection || !output.setup) throw new Error("Voice settings are unavailable. Try again.");
      // Voice's own choice is a core setting; a plugin's voice is saved in its settings.
      if (output.plugin === VOICE_OWNER && output.setup.setting === "localVoice") await updateConfig(connection, { voice: { localVoice: enabled } });
      else await updatePlugin(connection, output.plugin, { configuration: { [output.setup.setting]: enabled } });
      await invalidateSpeechOutputs(queryClient, connection);
    },
  });
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });

  const sinks = useMemo(() => ({ audio: new WebAudioSink(), browser: new BrowserVoiceSink() }), []);
  const readerRef = useRef<ReplyReader | undefined>(undefined);
  const playerRef = useRef<SpeechPlayer | undefined>(undefined);
  const talkingRef = useRef<{ source: "key" | "pointer"; at: number; tapped?: boolean } | undefined>(undefined);
  const [talk, setTalk] = useState<TalkInput>();
  const [spaceTypes, setSpaceTypes] = useState(false);
  const statusRef = useRef<VoiceStatus>("ready");
  const speakingVoiceRef = useRef<"plugin" | "browser">("plugin");

  const approvedRef = useRef(false);

  const status = voiceStatus({ recorder: composerActions.phase, turnRunning, speaking });
  useEffect(() => { statusRef.current = status; });

  // The speaking waveform follows the reply's audio. The browser's own voice can't be measured,
  // so it gets a gentle stand-in movement instead.
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (status !== "speaking") {
      setLevel(0);
      return;
    }
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = window.requestAnimationFrame(tick);
      if (now - last < 60) return;
      last = now;
      const measured = sinks.audio.level();
      setLevel(measured > 0 ? measured : speakingVoiceRef.current === "browser" ? 0.45 + 0.3 * Math.sin(now / 140) : 0);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [status, sinks]);

  // Rebuilt only when the voice itself changes, not each time the list is fetched again.
  const voicePlugin = voice?.plugin;
  const voiceId = voice?.id;
  const player = useMemo(() => {
    const target = voicePlugin && voiceId ? { plugin: voicePlugin, id: voiceId } : undefined;
    const synthesize = connection && sessionId && target
      ? async (text: string, signal: AbortSignal): Promise<SynthesizedClip> => {
        const { audio, serverMs } = await synthesizeSpeech(connection, sessionId, target, text, signal);
        if (!audio) throw new Error("no audio came back");
        const decoded = decodeSpeechWav(audio);
        return { clip: { kind: "audio", ...decoded }, ...(serverMs !== undefined ? { serverMs } : {}) };
      }
      : undefined;
    let current: SpeechPlayer | undefined;
    current = new SpeechPlayer({
      sink: new CombinedSink(sinks.audio, sinks.browser),
      ...(synthesize ? { synthesize } : {}),
      browserVoice: BrowserVoiceSink.supported(),
      onEvent: (event: SpeechEvent) => {
        emit({ ...event, kind: "speech" });
        if (event.type === "started") speakingVoiceRef.current = event.voice;
        if (event.type === "fallback") {
          setNotice({
            tone: "error",
            message: BrowserVoiceSink.supported()
              ? `The voice isn't working (${event.reason}). Using this browser's voice for now.`
              : `The voice isn't working (${event.reason}). Replies are shown but not spoken.`,
          });
        }
        setSpeaking(current?.active ?? false);
      },
    });
    return current;
  }, [connection, sessionId, sinks, voiceId, voicePlugin]);
  useEffect(() => {
    playerRef.current = player;
    return () => player.stop();
  }, [player]);

  // While on, read each new reply from the chat as it streams; nothing goes through React state.
  useEffect(() => {
    if (!on) return;
    const remote = getChatSession?.();
    if (!remote || remote.id !== sessionId) return;
    readerRef.current ??= new ReplyReader(remote.state.transcript);
    return remote.subscribe((state) => {
      const reader = readerRef.current;
      if (!reader) return;
      for (const sentence of reader.read(state.transcript)) {
        emit({ kind: "sentence", text: sentence });
        playerRef.current?.enqueue(sentence);
      }
    });
  }, [getChatSession, on, sessionId, turnRunning]);

  // Load the plugin's voice as soon as voice mode starts, so the first sentence is quick.
  useEffect(() => {
    if (!on || !connection || !sessionId || !voicePlugin || !voiceId) return;
    const abort = new AbortController();
    const started = performance.now();
    emit({ kind: "prepare", voice: voicePlugin });
    synthesizeSpeech(connection, sessionId, { plugin: voicePlugin, id: voiceId }, "", abort.signal)
      .then(() => emit({ kind: "prepared", ms: performance.now() - started }))
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        const message = error instanceof CoreHttpError || error instanceof Error ? error.message : String(error);
        emit({ kind: "prepare-failed", message });
        setNotice({ tone: "error", message: `The voice couldn't start: ${message}` });
      });
    return () => abort.abort();
  }, [connection, on, sessionId, voiceId, voicePlugin]);

  // Tell the core, so the next prompt tells the model to reply for listening, and the first one
  // after voice mode ends tells it to stop. The chat it was turned on in is the one to turn off.
  const reportedRef = useRef<{ connection: CoreConnection; sessionId: string } | undefined>(undefined);
  useEffect(() => {
    const reported = reportedRef.current;
    if (on && !reported && connection && sessionId) {
      reportedRef.current = { connection, sessionId };
      void setVoiceMode(connection, sessionId, true).catch((error: unknown) => emit({ kind: "report-failed", message: String(error) }));
    } else if (!on && reported) {
      reportedRef.current = undefined;
      void setVoiceMode(reported.connection, reported.sessionId, false).catch((error: unknown) => emit({ kind: "report-failed", message: String(error) }));
    }
  }, [connection, on, sessionId]);
  useEffect(() => {
    // Leaving the chat or closing the page ends voice mode too.
    const end = () => {
      const reported = reportedRef.current;
      if (!reported) return;
      reportedRef.current = undefined;
      void setVoiceMode(reported.connection, reported.sessionId, false, { keepalive: true }).catch(() => undefined);
    };
    window.addEventListener("pagehide", end);
    return () => {
      window.removeEventListener("pagehide", end);
      end();
    };
  }, []);

  const hideTextActive = on && hideText;
  useEffect(() => {
    if (!hideTextActive) return;
    document.documentElement.dataset.voiceHideText = "true";
    return () => { delete document.documentElement.dataset.voiceHideText; };
  }, [hideTextActive]);

  const beginVoice = useCallback((message?: string) => {
    readerRef.current = undefined;
    setNotice(message ? { tone: "info", message } : undefined);
    setOn(true);
    emit({ kind: "on" });
  }, []);

  const start = useCallback(() => {
    if (!connection) return;
    sinks.audio.unlock();
    const request = ++entryRequest.current;
    setVoiceSetupError(undefined);
    void queryClient.fetchQuery(speechSetupOptions(connection)).then(outputs => {
      if (request !== entryRequest.current) return;
      const offer = firstSpeechSetup(outputs);
      if (offer) setPendingVoiceSetup(offer);
      else beginVoice();
    }).catch(() => {
      if (request === entryRequest.current) setVoiceSetupError("Couldn't check voice settings. Try again; nothing has been downloaded.");
    });
  }, [beginVoice, connection, queryClient, sinks]);

  const chooseVoice = useCallback((enabled: boolean) => {
    const output = pendingVoiceSetup;
    if (!output || saveVoiceChoice.isPending) return;
    const request = entryRequest.current;
    sinks.audio.unlock();
    setVoiceSetupError(undefined);
    void saveVoiceChoice.mutateAsync({ output, enabled }).then(() => {
      if (request !== entryRequest.current) return;
      setPendingVoiceSetup(undefined);
      beginVoice(enabled ? undefined : browserVoiceChoiceNotice(output));
    }).catch(() => {
      if (request === entryRequest.current) setVoiceSetupError("Couldn't save your voice choice. Try again or close this dialog.");
    });
  }, [beginVoice, pendingVoiceSetup, saveVoiceChoice, sinks]);

  const dismissVoiceSetup = useCallback(() => {
    entryRequest.current += 1;
    setPendingVoiceSetup(undefined);
    setVoiceSetupError(undefined);
  }, []);

  const stop = useCallback(() => {
    entryRequest.current += 1;
    setPendingVoiceSetup(undefined);
    setVoiceSetupError(undefined);
    playerRef.current?.stop();
    talkingRef.current = undefined;
    setTalk(undefined);
    readerRef.current = undefined;
    const actions = latest.current.composerActions;
    if (actions.phase !== "idle") actions.cancel();
    setOn(false);
    setNotice(undefined);
    emit({ kind: "off" });
  }, []);

  const toggle = useCallback(() => {
    if (on) { stop(); return; }
    if (!transcriber) return;
    if (!transcriber.sendAllowed) { setPendingApproval(transcriber); return; }
    start();
  }, [on, start, stop, transcriber]);

  const allowSend = useCallback(() => {
    const action = pendingApproval;
    setPendingApproval(undefined);
    if (!action || !connection) return;
    sinks.audio.unlock(); // Keep the browser's user-gesture grant before awaiting permission storage.
    const request = entryRequest.current;
    void setComposerSendAllowed(connection, action.plugin, true)
      .then(async () => {
        await invalidateComposerSendAccess(queryClient, connection);
        if (request !== entryRequest.current) return;
        approvedRef.current = true;
        start();
      })
      .catch((error: unknown) => {
        approvedRef.current = false;
        setOn(false);
        setNotice({ tone: "error", message: error instanceof Error ? error.message : String(error) });
      });
  }, [connection, pendingApproval, queryClient, sinks, start]);

  const interrupt = useCallback(() => {
    const remote = getChatSession?.();
    if (remote && readerRef.current) readerRef.current.ignoreAll(remote.state.transcript);
    playerRef.current?.stop();
    if (latest.current.turnRunning) latest.current.onInterrupt();
    emit({ kind: "interrupt" });
  }, [getChatSession]);

  const beginTalk = useCallback((source: "key" | "pointer") => {
    if (!on || !transcriber) return;
    sinks.audio.unlock();
    const steps = talkSteps(statusRef.current, latest.current.turnRunning);
    if (steps.length === 0) return;
    const remote = getChatSession?.();
    if (remote && readerRef.current) readerRef.current.ignoreAll(remote.state.transcript);
    for (const step of steps) {
      if (step === "stop-speech") playerRef.current?.stop();
      else if (step === "interrupt-turn") latest.current.onInterrupt();
    }
    const action = latest.current.actions.find((candidate) => candidate.input === "audio") ?? transcriber;
    talkingRef.current = { source, at: performance.now() };
    setTalk(source === "key" ? "key" : "hold");
    emit({ kind: "talk", steps });
    // Core checks the approval again, so a revocation in Settings since then still stops sending.
    latest.current.composerActions.run({ ...action, sendAllowed: action.sendAllowed || approvedRef.current }, { voice: true });
  }, [getChatSession, on, sinks, transcriber]);

  const sendTalk = useCallback(() => {
    talkingRef.current = undefined;
    setTalk(undefined);
    emit({ kind: "release" });
    latest.current.composerActions.finish();
  }, []);

  const endTalk = useCallback((source: "key" | "pointer") => {
    const talking = talkingRef.current;
    if (!talking || talking.tapped) return;
    const release = talkRelease(performance.now() - talking.at, source);
    if (release === "keep-listening") {
      // A tap started listening; the next tap sends.
      talkingRef.current = { ...talking, tapped: true };
      setTalk("tap");
      return;
    }
    if (release === "discard") {
      // A quick Space tap: speech and the reply have stopped, but there is nothing to send.
      talkingRef.current = undefined;
      setTalk(undefined);
      latest.current.composerActions.cancel();
      emit({ kind: "discard" });
      return;
    }
    sendTalk();
  }, [sendTalk]);

  const pressTalk = useCallback(() => {
    if (talkingRef.current?.tapped) { sendTalk(); return; }
    beginTalk("pointer");
  }, [beginTalk, sendTalk]);
  const releaseTalk = useCallback(() => endTalk("pointer"), [endTalk]);

  // Space talks while it is held, anywhere but a text field, dialog or menu.
  useEffect(() => {
    if (!on) return;
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (talkingRef.current?.source === "key") { event.preventDefault(); return; }
      if (!spaceTalks(event.target)) return;
      event.preventDefault();
      if (!event.repeat) beginTalk("key");
    };
    const up = (event: KeyboardEvent) => {
      // Esc stops speaking (and the reply) without talking, unless something else used it.
      if (event.key === "Escape" && !event.defaultPrevented && (playerRef.current?.active || statusRef.current === "thinking") && spaceTalks(event.target)) {
        interrupt();
        return;
      }
      if (event.code !== "Space" || talkingRef.current?.source !== "key") return;
      event.preventDefault();
      endTalk("key");
    };
    const blur = () => { if (talkingRef.current?.source === "key") endTalk("key"); };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", blur);
    };
  }, [beginTalk, endTalk, interrupt, on]);

  // A recording that ended on its own (an error, or the time limit) is no longer being held.
  useEffect(() => {
    if (composerActions.phase === "idle" || composerActions.phase === "working") {
      talkingRef.current = undefined;
      setTalk(undefined);
    }
  }, [composerActions.phase]);

  // What Space does where the cursor is, for the bar: it changes as focus moves and as the
  // message box fills or empties (including when sending clears it, hence the status).
  useEffect(() => {
    if (!on) { setSpaceTypes(false); return; }
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      // After focusout, focus lands on its next element only once the event has finished.
      timer = window.setTimeout(() => setSpaceTypes(!spaceTalks(document.activeElement)), 0);
    };
    check();
    for (const type of ["focusin", "focusout", "input", "keyup"] as const) document.addEventListener(type, check, true);
    return () => {
      window.clearTimeout(timer);
      for (const type of ["focusin", "focusout", "input", "keyup"] as const) document.removeEventListener(type, check, true);
    };
  }, [on, status]);

  // Without a transcriber there is nothing to listen with.
  useEffect(() => { if (on && !transcriber) stop(); }, [on, stop, transcriber]);

  // Leaving the chat ends voice mode.
  const previousSession = useRef(sessionId);
  useEffect(() => {
    if (previousSession.current === sessionId) return;
    previousSession.current = sessionId;
    stop();
  }, [sessionId, stop]);
  useEffect(() => () => { sinks.audio.close(); sinks.browser.stop(); }, [sinks]);

  const speakReply = useCallback((markdown: string) => {
    const sentences = sentencesToSpeak(markdown);
    if (sentences.length === 0) return;
    sinks.audio.unlock();
    // In voice mode, the reply being read (or still being written) gives way to this one.
    const remote = getChatSession?.();
    if (remote && readerRef.current) readerRef.current.ignoreAll(remote.state.transcript);
    const player = playerRef.current;
    if (!player) return;
    player.stop();
    emit({ kind: "read-aloud", sentences: sentences.length });
    for (const sentence of sentences) player.enqueue(sentence);
    // Let the user cancel even while the first sentence is still being synthesized.
    setSpeaking(player.active);
  }, [getChatSession, sinks]);
  const stopSpeaking = useCallback(() => playerRef.current?.stop(), []);
  const canSpeak = Boolean(voice) || BrowserVoiceSink.supported();
  const readAloud = useMemo<ReadAloud | undefined>(
    () => canSpeak ? { speaking, voiceMode: on, speak: speakReply, stop: stopSpeaking } : undefined,
    [canSpeak, on, speakReply, speaking, stopSpeaking],
  );

  // Outside voice mode, Esc stops a reply being read aloud.
  useEffect(() => {
    if (on || !speaking) return;
    const up = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) playerRef.current?.stop();
    };
    window.addEventListener("keyup", up, true);
    return () => window.removeEventListener("keyup", up, true);
  }, [on, speaking]);

  const setHideText = useCallback((hide: boolean) => {
    setHideTextState(hide);
    try { window.localStorage.setItem(HIDE_TEXT_KEY, String(hide)); } catch { /* Private mode. */ }
  }, []);

  return {
    available: Boolean(transcriber),
    dictation: transcriber?.result === "insert" ? transcriber : undefined,
    on,
    status,
    level,
    hideText,
    spaceTypes,
    talk,
    voice,
    notice,
    pendingApproval,
    pendingVoiceSetup,
    voiceSetupError,
    choosingVoice: saveVoiceChoice.isPending,
    chooseVoice,
    dismissVoiceSetup,
    toggle,
    stop,
    setHideText,
    allowSend,
    declineSend: useCallback(() => setPendingApproval(undefined), []),
    pressTalk,
    releaseTalk,
    interrupt,
    readAloud,
  };
}
