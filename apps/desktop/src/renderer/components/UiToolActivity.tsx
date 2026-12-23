import { HtmlPicker, HtmlPickToolbar } from "../picking/HtmlPicker.js";
import { withPickBridge } from "../picking/html-bridge.js";
import type { AppInteraction, AppInteractionResponse, UiToolInput } from "@promi/protocol";
import { boundedJsonValueSchema, uiToolInputSchema } from "@promi/protocol";
import { use, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Maximize2, Minimize2 } from "lucide-react";

import {
  normalizeWorkToolEntry,
  type ToolWorkEntry,
} from "../assistant-work.js";
import {
  hasSubmittedHtmlAnswer,
  parseUiResult,
  secureUiDocument,
} from "../inline-ui.js";
import { normalizedToolResultDetails, uiActivityTitle } from "../tool-presentation.js";
import { Button } from "./ui/button.js";
import { useWorkDisclosure } from "./WorkExpansion.js";

const MAX_RESULT_BYTES = 100_000;
const DEFAULT_HTML_HEIGHT = 180;

interface UiToolActivityProps {
  entry: ToolWorkEntry;
  interaction?: Extract<AppInteraction, { kind: "ui" }>;
  onRespond(response: AppInteractionResponse): Promise<void>;
}

export function UiToolActivity(props: UiToolActivityProps) {
  const [open, setOpen] = useWorkDisclosure(true);
  const id = useId();
  const normalized = normalizeWorkToolEntry(props.entry);
  const parsed = uiToolInputSchema.safeParse(normalized.input);
  if (!parsed.success) return null;
  if (
    "kind" in parsed.data &&
    parsed.data.kind === "questions" &&
    normalized.status === "in-progress"
  ) return null;
  return (
    <section className="inline-activity tool" data-semantic-id="inline-ui-activity">
      <Button unstyled type="button" className="tool-head"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
        <ChevronRight className={open ? "tool-caret open" : "tool-caret"} aria-hidden="true" />
        <span>{uiActivityTitle(parsed.data)}</span>
      </Button>
      <div id={id} className="tool-body" hidden={!open}>
        <UiToolContent {...props} input={parsed.data} />
      </div>
    </section>
  );
}

function UiToolContent({ entry, interaction, onRespond, input }: UiToolActivityProps & { input: UiToolInput }) {
  const normalized = normalizeWorkToolEntry(entry);
  const pending = interaction?.toolCallId === entry.content.toolCallId ? interaction : undefined;
  if ("file" in input) {
    const details = recordValue(normalizedToolResultDetails(normalized));
    const persistedHtml = details.kind === "html_file" && typeof details.html === "string"
      ? details.html
      : undefined;
    const html = pending?.presentation.kind === "html"
      ? pending.presentation.html
      : persistedHtml;
    if (!html) {
      return (
        <div className="ui-tool-activity ui-html-state" role="status">
          {normalized.status === "in-progress"
            ? "Loading inline HTML…"
            : "Couldn’t display this HTML file."}
        </div>
      );
    }
    return (
      <UiHtml
        html={html}
        initialHeight={input.initialHeight}
        answered={hasSubmittedHtmlAnswer(entry)}
        interaction={pending?.presentation.kind === "html" ? pending : undefined}
        onRespond={onRespond}
      />
    );
  }
  if (input.kind === "html") {
    return (
      <UiHtml
        html={input.html}
        initialHeight={input.initialHeight}
        answered={hasSubmittedHtmlAnswer(entry)}
        interaction={pending?.presentation.kind === "html" ? pending : undefined}
        onRespond={onRespond}
      />
    );
  }
  const result = parseUiResult(entry) as { value?: Record<string, unknown> } | undefined;
  return <UiQuestionAnswers questions={input.questions} result={result?.value} />;
}

/** Display-only unless given a pending interactive request; also used by `<promi:html>`. */
export function UiHtml({
  html,
  initialHeight,
  answered: persistedAnswer,
  interaction,
  onRespond,
  loadPreview,
  pickSource,
  fullscreen: controlledFullscreen,
  onFullscreenChange,
}: {
  html: string;
  initialHeight?: number;
  answered: boolean;
  interaction?: Extract<AppInteraction, { kind: "ui" }>;
  onRespond(response: AppInteractionResponse): Promise<void>;
  /**
   * Serve the document from core's HTML preview route instead of srcdoc. A srcdoc frame inherits
   * the app's script-src 'self' policy, so its inline scripts never run; the preview route sends
   * its own network-free policy that allows them.
   */
  pickSource?: { sessionId: string; path: string };
  loadPreview?: (document: string, signal: AbortSignal) => Promise<string>;
  /**
   * Lets a surrounding header own the full-screen toggle. The frame then shows its own button only
   * while full screen, as the way back out.
   */
  fullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const submittingRef = useRef(false);
  const activeInteractionIdRef = useRef<string | undefined>(interaction?.id);
  const mountedRef = useRef(true);
  const autoResize = useRef(initialHeight === undefined);
  const resizeStart = useRef<{ pointerId: number; y: number; height: number } | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const [showOriginal, setShowOriginal] = useState(false);
  const [localFullscreen, setLocalFullscreen] = useState(false);
  const inlineToolbar = use(HtmlPickToolbar);
  const [fullscreenToolbar, setFullscreenToolbar] = useState<HTMLSpanElement | null>(null);
  const headerOwnsFullscreen = onFullscreenChange !== undefined;
  const fullscreen = headerOwnsFullscreen ? controlledFullscreen ?? false : localFullscreen;
  const setFullscreen = headerOwnsFullscreen ? onFullscreenChange : setLocalFullscreen;
  const [height, setHeight] = useState(initialHeight ?? DEFAULT_HTML_HEIGHT);
  const answered = persistedAnswer;
  const interactionId = interaction?.id;
  const resizeToken = useMemo(() => crypto.randomUUID(), [html]);
  const answerToken =
    !answered &&
    interaction?.presentation.kind === "html" &&
    interaction.presentation.interactive
      ? interaction.presentation.token
      : undefined;
  const pickable = Boolean(pickSource && loadPreview && !interaction && !answerToken);
  const previewHtml = useMemo(() => pickable ? withPickBridge(html) : html, [html, pickable]);
  const document = useMemo(
    () => secureUiDocument(previewHtml, resizeToken, answerToken),
    [answerToken, previewHtml, resizeToken],
  );
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    activeInteractionIdRef.current = interactionId;
    submittingRef.current = false;
    setSubmitting(false);
    setSubmitError(undefined);
  }, [interactionId]);
  const [preview, setPreview] = useState<{ document: string; fullscreen: boolean; url?: string; error?: string } | undefined>(undefined);
  useEffect(() => {
    if (!loadPreview) return;
    const controller = new AbortController();
    setPreview(undefined);
    void loadPreview(document, controller.signal).then(
      (url) => { if (!controller.signal.aborted) setPreview({ document, fullscreen, url }); },
      (error: unknown) => { if (!controller.signal.aborted) setPreview({ document, fullscreen, error: error instanceof Error ? error.message : "Could not prepare this page." }); },
    );
    return () => controller.abort();
    // Preview URLs are one-shot capabilities, and entering or leaving full screen remounts the
    // frame, so each mount gets a fresh one.
  }, [document, fullscreen, loadPreview]);
  const previewUrl = preview?.document === document && preview.fullscreen === fullscreen ? preview.url : undefined;
  const previewError = preview?.document === document && preview.fullscreen === fullscreen ? preview.error : undefined;
  useEffect(() => {
    if (!fullscreen) return;
    const exitOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", exitOnEscape);
    return () => window.removeEventListener("keydown", exitOnEscape);
  }, [fullscreen, setFullscreen]);
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "promi-ui-resize" && data.token === resizeToken && Number.isFinite(data.height)) {
        if (autoResize.current && !fullscreen) {
          setHeight(Math.min(900, Math.max(80, Math.ceil(data.height) + 8)));
        }
        return;
      }
      if (
        !answerToken ||
        !interaction ||
        submittingRef.current ||
        data.type !== "promi-ui-answer" ||
        data.token !== answerToken
      ) return;
      if (!boundedJsonValueSchema.safeParse(data.value).success) return;
      let bytes = 0;
      try { bytes = new TextEncoder().encode(JSON.stringify(data.value)).byteLength; } catch { return; }
      if (bytes > MAX_RESULT_BYTES) return;
      const respondingId = interaction.id;
      submittingRef.current = true;
      setSubmitting(true);
      setSubmitError(undefined);
      void onRespond({ kind: "ui", interactionId: respondingId, value: data.value }).then(
        () => {
          if (!mountedRef.current || activeInteractionIdRef.current !== respondingId) return;
          setShowOriginal(false);
          setFullscreen(false);
        },
        (error: unknown) => {
          if (!mountedRef.current || activeInteractionIdRef.current !== respondingId) return;
          setSubmitError(error instanceof Error ? error.message : "Could not send response.");
        },
      ).finally(() => {
        if (activeInteractionIdRef.current !== respondingId) return;
        submittingRef.current = false;
        if (mountedRef.current) setSubmitting(false);
      });
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [answerToken, fullscreen, interaction, onRespond, resizeToken, setFullscreen]);
  // Full screen renders through a portal: the transcript viewport uses CSS containment, which would
  // otherwise trap a fixed-position frame inside the chat column. The frame reloads on toggle.
  const frameView = (
    <div className={fullscreen ? "ui-html-resizable fullscreen" : "ui-html-resizable"}>
      {fullscreen && <div className="ui-html-fullscreen-toolbar">
        <span className="html-pick-slot" ref={setFullscreenToolbar} />
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Exit inline content full screen"
          title="Exit full screen" aria-pressed onClick={() => setFullscreen(false)}>
          <Minimize2 aria-hidden="true" />
        </Button>
      </div>}
      <div className="ui-html-frame" style={{ height: fullscreen ? undefined : height }}>
        {!loadPreview ? (
          <iframe
            ref={frame}
            title="Inline content"
            sandbox="allow-scripts"
            srcDoc={document}
          />
        ) : previewUrl ? (
          <iframe
            ref={frame}
            title="Inline content"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={previewUrl}
          />
        ) : (
          <p className="ui-html-state" role="status">{previewError ?? "Preparing page…"}</p>
        )}
        {!fullscreen && !headerOwnsFullscreen && (
          <Button type="button" variant="ghost" size="icon-sm" className="ui-html-fullscreen-action"
            aria-label="Open inline content full screen" title="Full screen" aria-pressed={false} onClick={() => setFullscreen(true)}>
            <Maximize2 aria-hidden="true" />
          </Button>
        )}
        {previewUrl && pickSource && previewHtml !== html && (
          <HtmlPickToolbar value={fullscreen ? fullscreenToolbar : inlineToolbar}>
            <HtmlPicker key={previewUrl} frame={frame} sessionId={pickSource.sessionId} source={pickSource.path} />
          </HtmlPickToolbar>
        )}
      </div>
      <div
        className="ui-html-resize-handle"
        role="separator"
        aria-label="Resize inline content"
        aria-orientation="horizontal"
        aria-valuemin={80}
        aria-valuemax={900}
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={(event) => {
          event.preventDefault();
          autoResize.current = false;
          resizeStart.current = { pointerId: event.pointerId, y: event.clientY, height };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = resizeStart.current;
          if (!start || start.pointerId !== event.pointerId) return;
          setHeight(clampHtmlHeight(start.height + event.clientY - start.y));
        }}
        onPointerUp={(event) => {
          if (resizeStart.current?.pointerId !== event.pointerId) return;
          resizeStart.current = undefined;
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          autoResize.current = false;
          setHeight((current) => clampHtmlHeight(current + (event.key === "ArrowDown" ? 20 : -20)));
        }}
      >
        <span aria-hidden="true" />
      </div>
    </div>
  );
  return (
    <div className="ui-tool-activity ui-html" data-semantic-id="inline-html-ui">
      {answered ? (
        <div className="ui-html-complete">
          <span role="status">Answered</span>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setShowOriginal((visible) => !visible)}
          >
            {showOriginal ? "Hide original" : "Show original"}
          </Button>
        </div>
      ) : null}
      {submitError ? <p className="ui-html-state" role="alert">{submitError}</p> : null}
      {!answered || showOriginal ? (fullscreen ? createPortal(frameView, globalThis.document.body) : frameView) : null}
      {interaction && !answered ? (
        <Button
          type="button"
          variant="ghost"
          disabled={submitting}
          onClick={() => {
            if (submittingRef.current) return;
            const respondingId = interaction.id;
            submittingRef.current = true;
            setSubmitting(true);
            setSubmitError(undefined);
            void onRespond({ kind: "cancel", interactionId: respondingId }).catch((error: unknown) => {
              if (!mountedRef.current || activeInteractionIdRef.current !== respondingId) return;
              setSubmitError(error instanceof Error ? error.message : "Could not cancel.");
            }).finally(() => {
              if (activeInteractionIdRef.current !== respondingId) return;
              submittingRef.current = false;
              if (mountedRef.current) setSubmitting(false);
            });
          }}
        >
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

function clampHtmlHeight(height: number): number {
  return Math.min(900, Math.max(80, Math.round(height)));
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function UiQuestionAnswers({
  questions,
  result,
}: {
  questions: readonly {
    id: string;
    question: string;
    header?: string;
  }[];
  result?: Record<string, unknown>;
}) {
  return (
    <div className="ui-tool-activity ui-answers">
      {questions.map((question) => {
        const answer = result?.[question.id];
        return (
          <p key={question.id}>
            <strong>{question.header ?? question.question}</strong>: {Array.isArray(answer)
              ? answer.join(", ")
              : String(answer ?? "—")}
          </p>
        );
      })}
    </div>
  );
}
