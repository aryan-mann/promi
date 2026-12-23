import { CoreHttpError, runComposerAction, setComposerSendAllowed } from "@promi/client";
import {
  type ComposerAction,
  type ComposerActionResultKind,
  type ComposerActionRun,
  type ComposerDraft,
  type CoreConnection,
  DICTATION_SAMPLE_RATE,
  MAX_COMPOSER_ACTION_FILE_BYTES,
  MAX_DICTATION_SECONDS,
  MIN_SPEECH_SECONDS,
  speechSeconds,
} from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { invalidateComposerSendAccess } from "./actions-query.js";
import { selectionInput } from "./apply-result.js";
import { encodeWav, microphoneErrorMessage, resampleToDictationRate, toPcm16 } from "./audio.js";

/** `starting` waits for the microphone, `recording` listens, `working` waits for the plugin's tool. */
export type ComposerActionPhase = "idle" | "starting" | "recording" | "working";

export interface ComposerActionNotice {
  readonly tone: "info" | "error";
  readonly message: string;
}

/** The tool's text and what to do with it, with the draft it was asked about. */
export interface ComposerActionOutput {
  readonly action: ComposerAction;
  readonly text: string;
  readonly result: ComposerActionResultKind;
  readonly draft: ComposerDraft;
}

export interface ComposerActions {
  readonly phase: ComposerActionPhase;
  /** One held recording, never the conversational send path. */
  readonly dictating: boolean;
  /** The action recording or running, if any. */
  readonly active: ComposerAction | undefined;
  /** Input loudness from 0 to 1 while recording. */
  readonly level: number;
  readonly waveform: readonly number[];
  /** Seconds recorded so far. */
  readonly seconds: number;
  readonly notice: ComposerActionNotice | undefined;
  /** A `send` action waiting for the user to allow its plugin to send messages. */
  readonly pendingApproval: ComposerAction | undefined;
  /**
   * Start an action. Call it straight from a tap: recording and file pickers need the gesture.
   * `voice` (audio actions only) sends what it hears, which needs the plugin's send approval.
   */
  run(action: ComposerAction, options?: { readonly voice?: boolean }): void;
  dictate(action: ComposerAction): void;
  /** Stop recording and hand the recording to the action, as soon as recording has started. */
  finish(): void;
  /** Stop recording or running without changing anything. */
  cancel(): void;
  dismissNotice(): void;
  /** Allow the waiting action's plugin to send messages, then run it. Call it from a tap. */
  allowSend(): void;
  declineSend(): void;
}

interface Recording {
  readonly action: ComposerAction;
  readonly voice: boolean;
  readonly draft: ComposerDraft;
  readonly ready: Promise<void> | undefined;
  readonly stream: MediaStream;
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly recorder: MediaRecorder;
  readonly chunks: Blob[];
  readonly startedAt: number;
  timer?: ReturnType<typeof setInterval>;
}

const EMPTY_METER = { level: 0, seconds: 0, waveform: Array<number>(36).fill(0) };
const SILENT_NOTICE: ComposerActionNotice = { tone: "info", message: "Didn't hear any speech, so nothing was added." };

/**
 * Runs plugin composer actions. Promi gathers the input itself (a recording, a picked file or
 * image, the selection, or nothing), posts it to the core, which calls the plugin's tool, and gives
 * the tool's text to `onResult` to insert, replace or send. The microphone is opened only for an
 * audio action and released as soon as recording stops; switching chats or unmounting cancels.
 */
export function useComposerActions(options: {
  connection: CoreConnection | undefined;
  sessionId: string | undefined;
  getDraft(): ComposerDraft;
  onResult(output: ComposerActionOutput): void | Promise<void>;
}): ComposerActions {
  const { connection, sessionId } = options;
  const queryClient = useQueryClient();
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const [phase, setPhase] = useState<ComposerActionPhase>("idle");
  const phaseRef = useRef(phase);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  const [dictating, setDictating] = useState(false);
  const [active, setActive] = useState<ComposerAction>();
  const [meter, setMeter] = useState(EMPTY_METER);
  const [pendingApproval, setPendingApproval] = useState<ComposerAction>();
  // Kept with the chat it belongs to, so another chat's composer never shows it.
  const [noticeState, setNoticeState] = useState<{ sessionId: string | undefined; notice: ComposerActionNotice }>();
  const setNotice = useCallback((notice: ComposerActionNotice | undefined) => {
    setNoticeState(notice ? { sessionId, notice } : undefined);
  }, [sessionId]);
  const recordingRef = useRef<Recording | undefined>(undefined);
  const abortRef = useRef<AbortController | undefined>(undefined);
  // Bumped by every start and cancel, so a late microphone grant, file or result is dropped.
  const generation = useRef(0);
  // A release of push-to-talk before the microphone opened: finish as soon as it does.
  const finishWhenReady = useRef<number | undefined>(undefined);

  const reset = useCallback(() => {
    setPhase("idle");
    setDictating(false);
    setActive(undefined);
    setMeter(EMPTY_METER);
  }, []);

  const release = useCallback((recording: Recording) => {
    if (recording.timer !== undefined) clearInterval(recording.timer);
    for (const track of recording.stream.getTracks()) track.stop();
  }, []);

  const cancel = useCallback(() => {
    generation.current += 1;
    abortRef.current?.abort();
    abortRef.current = undefined;
    const recording = recordingRef.current;
    recordingRef.current = undefined;
    if (recording) {
      recording.recorder.ondataavailable = null;
      if (recording.recorder.state !== "inactive") recording.recorder.stop();
      release(recording);
      void recording.context.close().catch(() => undefined);
    }
    reset();
  }, [release, reset]);

  /** Post the input, then hand the tool's text on. `prepare` finishes gathering the input first. */
  const call = useCallback((
    action: ComposerAction,
    current: number,
    prepare: () => Promise<ComposerActionRun | ComposerActionNotice>,
    ready: Promise<void> | undefined,
    cleanup?: () => void,
  ) => {
    if (!connection || !sessionId) return;
    const abort = new AbortController();
    abortRef.current = abort;
    setActive(action);
    setPhase("working");
    void (async () => {
      try {
        const request = await prepare();
        if (generation.current !== current) return;
        if (!("draft" in request)) {
          setNotice(request);
          return;
        }
        await ready;
        const outcome = await runComposerAction(connection, sessionId, action, request, abort.signal);
        if (generation.current !== current) return;
        if (outcome.status === "silent") setNotice(SILENT_NOTICE);
        else if (!outcome.text.trim()) setNotice({ tone: "info", message: `${action.label} had nothing to add.` });
        // A changed action or stale response must not turn ordinary dictation into Send or Replace.
        else if (request.input.kind === "audio" && !request.voice && action.result === "insert" && outcome.result !== "insert") {
          setNotice({ tone: "error", message: "Dictation changed. Nothing was sent. Try again." });
        } else await latest.current.onResult({ action, text: outcome.text, result: outcome.result, draft: request.draft });
      } catch (error) {
        if (generation.current !== current || abort.signal.aborted) return;
        setNotice({ tone: "error", message: actionErrorMessage(action, error) });
      } finally {
        cleanup?.();
        if (generation.current === current) {
          abortRef.current = undefined;
          recordingRef.current = undefined;
          reset();
        }
      }
    })();
  }, [connection, reset, sessionId, setNotice]);

  const finish = useCallback(() => {
    const recording = recordingRef.current;
    if (!recording) {
      if (phaseRef.current === "starting") finishWhenReady.current = generation.current;
      return;
    }
    if (recording.recorder.state === "inactive") return;
    const current = generation.current;
    const stopped = new Promise<void>((resolve) => { recording.recorder.addEventListener("stop", () => resolve(), { once: true }); });
    recording.recorder.stop();
    release(recording);
    call(recording.action, current, async () => {
      await stopped;
      const blob = new Blob(recording.chunks, { type: recording.recorder.mimeType || recording.chunks[0]?.type || "" });
      const decoded = await recording.context.decodeAudioData(await blob.arrayBuffer());
      const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
      const pcm = toPcm16(resampleToDictationRate(channels, decoded.sampleRate));
      // Silence and background noise never leave the device.
      if (speechSeconds(pcm, DICTATION_SAMPLE_RATE) < MIN_SPEECH_SECONDS) return SILENT_NOTICE;
      return {
        draft: recording.draft,
        input: { kind: "audio", data: await base64(new Blob([encodeWav(pcm)])) },
        ...(recording.voice ? { voice: true as const } : {}),
      };
    }, recording.ready, () => { void recording.context.close().catch(() => undefined); });
  }, [call, release]);

  const finishRef = useRef(finish);
  useEffect(() => { finishRef.current = finish; });

  const record = useCallback((action: ComposerAction, draft: ComposerDraft, current: number, ready: Promise<void> | undefined, voice: boolean) => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setNotice({
        tone: "error",
        message: window.isSecureContext
          ? "This browser can't record audio."
          : `${action.label} needs a secure connection. Open Promi over https or on this computer.`,
      });
      return;
    }
    // Created while handling the tap: Safari only lets audio start from a user gesture.
    let context: AudioContext;
    try { context = new AudioContext(); }
    catch (error) { setNotice({ tone: "error", message: microphoneErrorMessage(error) }); return; }
    setDictating(!voice && action.result === "insert");
    setActive(action);
    setPhase("starting");
    let acquired: MediaStream | undefined;
    void navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
      .then((stream) => {
        if (generation.current !== current) {
          for (const track of stream.getTracks()) track.stop();
          void context.close().catch(() => undefined);
          return;
        }
        acquired = stream;
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(analyser);
        void context.resume().catch(() => undefined);
        const recorder = new MediaRecorder(stream);
        const recording: Recording = { action, voice, draft, ready, stream, context, analyser, recorder, chunks: [], startedAt: performance.now() };
        recorder.ondataavailable = (event) => { if (event.data.size > 0) recording.chunks.push(event.data); };
        recorder.start(1_000);
        const samples = new Float32Array(analyser.fftSize);
        recording.timer = setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const value of samples) sum += value * value;
          const decibels = 10 * Math.log10(sum / samples.length + 1e-12);
          const seconds = (performance.now() - recording.startedAt) / 1_000;
          const level = Math.max(0, Math.min(1, (decibels + 60) / 45));
          setMeter(previous => ({ level, seconds, waveform: [...previous.waveform.slice(1), level] }));
          if (seconds >= MAX_DICTATION_SECONDS) finishRef.current();
        }, 100);
        recordingRef.current = recording;
        setPhase("recording");
        if (finishWhenReady.current === current) {
          finishWhenReady.current = undefined;
          finishRef.current();
        }
      })
      .catch((error: unknown) => {
        for (const track of acquired?.getTracks() ?? []) track.stop();
        void context.close().catch(() => undefined);
        if (generation.current !== current) return;
        reset();
        setNotice({ tone: "error", message: microphoneErrorMessage(error) });
      });
  }, [reset, setNotice]);

  /** Gather the action's input and run it; `ready` is a send approval still being saved. */
  const begin = useCallback((action: ComposerAction, ready: Promise<void> | undefined, voice = false) => {
    if (recordingRef.current || abortRef.current || !connection || !sessionId) return;
    setNotice(undefined);
    finishWhenReady.current = undefined;
    generation.current += 1;
    const current = generation.current;
    const draft = latest.current.getDraft();
    switch (action.input) {
      case "none":
        call(action, current, async () => ({ draft, input: { kind: "none" } }), ready);
        return;
      case "selection": {
        const text = selectionInput(draft);
        if (!text.trim()) {
          setNotice({ tone: "info", message: `Type or select some text for ${action.label} first.` });
          return;
        }
        call(action, current, async () => ({ draft, input: { kind: "selection", text } }), ready);
        return;
      }
      case "file":
      case "image": {
        const kind = action.input;
        void pickFile(action.accept?.join(",") ?? (kind === "image" ? "image/*" : undefined)).then((file) => {
          if (!file || generation.current !== current) return;
          call(action, current, async () => {
            if (file.size === 0) return { tone: "error", message: "That file is empty." };
            if (file.size > MAX_COMPOSER_ACTION_FILE_BYTES) {
              return { tone: "error", message: `Files for ${action.label} can be up to ${String(MAX_COMPOSER_ACTION_FILE_BYTES / 1024 / 1024)} MB.` };
            }
            const mimeType = file.type || "application/octet-stream";
            return { draft, input: { kind, name: file.name || "file", mimeType, data: await base64(file) } };
          }, ready);
        });
        return;
      }
      case "audio":
        record(action, draft, current, ready, voice);
    }
  }, [call, connection, record, sessionId, setNotice]);

  const run = useCallback((action: ComposerAction, options?: { readonly voice?: boolean }) => {
    const voice = options?.voice === true && action.input === "audio";
    if (voice && !action.sendAllowed) {
      // Voice mode asks for send access itself, before it starts listening for Space.
      setNotice({ tone: "error", message: `Allow ${action.pluginName} to send messages to use voice mode.` });
      return;
    }
    if (action.result === "send" && !action.sendAllowed) {
      setNotice(undefined);
      setPendingApproval(action);
      return;
    }
    begin(action, undefined, voice);
  }, [begin, setNotice]);

  const dictate = useCallback((action: ComposerAction) => {
    if (action.input === "audio" && action.result === "insert" && phaseRef.current === "idle") begin(action, undefined);
  }, [begin]);

  const allowSend = useCallback(() => {
    const action = pendingApproval;
    setPendingApproval(undefined);
    if (!action || !connection) return;
    // Saved alongside gathering the input, so the tap still counts for the microphone or picker.
    const ready = setComposerSendAllowed(connection, action.plugin, true)
      .then(() => invalidateComposerSendAccess(queryClient, connection));
    ready.catch(() => undefined);
    begin({ ...action, sendAllowed: true }, ready);
  }, [begin, connection, pendingApproval, queryClient]);

  // Leaving the chat or the page ends the recording and drops any result still on its way.
  useEffect(() => () => { cancel(); setPendingApproval(undefined); }, [cancel, sessionId]);

  return {
    phase,
    dictating,
    dictate,
    active,
    level: meter.level,
    waveform: meter.waveform,
    seconds: meter.seconds,
    notice: noticeState?.sessionId === sessionId ? noticeState?.notice : undefined,
    pendingApproval,
    run,
    finish,
    cancel,
    dismissNotice: useCallback(() => setNoticeState(undefined), []),
    allowSend,
    declineSend: useCallback(() => setPendingApproval(undefined), []),
  };
}

/**
 * Open the system file picker. The input is kept in the page (out of sight) while it is open,
 * since some mobile browsers drop the choice from an input that is not in the document.
 */
function pickFile(accept: string | undefined): Promise<File | undefined> {
  for (const stale of document.querySelectorAll("input[data-composer-action-picker]")) stale.remove();
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.dataset.composerActionPicker = "";
    input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true");
    input.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0";
    if (accept) input.accept = accept;
    const done = (file: File | undefined) => { input.remove(); resolve(file); };
    input.addEventListener("change", () => done(input.files?.[0]), { once: true });
    input.addEventListener("cancel", () => done(undefined), { once: true });
    document.body.append(input);
    input.click();
  });
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("That file could not be read."));
    reader.readAsDataURL(blob);
  });
}

function actionErrorMessage(action: ComposerAction, error: unknown): string {
  if (error instanceof CoreHttpError) return error.message;
  if (error instanceof DOMException && error.name === "EncodingError") return "That recording could not be read. Try again.";
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `${action.label} took too long. Check your connection and try again.`;
  }
  if (error instanceof TypeError) return "Couldn't reach Promi. Check your connection and try again.";
  return error instanceof Error ? error.message : String(error);
}
