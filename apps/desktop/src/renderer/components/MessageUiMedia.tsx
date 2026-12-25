import { createHtmlPreview, fetchSessionFileImage, readSessionFile } from "@promi/client";
import type { MessageUiElement } from "@promi/protocol";
import { ChevronDown, ChevronUp, Maximize2, PanelRight } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { useOptionalCanvas } from "../canvas/actions.js";
import { HtmlPickToolbar } from "../picking/HtmlPicker.js";
import { LightboxImage } from "./ImageLightbox.js";
import { Button } from "./ui/button.js";
import { UiHtml } from "./UiToolActivity.js";

/** Local pages, images inlined, up to about 5 MB; larger ones belong in the canvas. */
const MAX_INLINE_HTML_CHARS = 5_000_000;

type Load<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error"; message: string };

const fileName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;
const noResponse = async () => {};

/**
 * `<promi:html file>`: core reads the file through the chat's trusted-folder policy and serves it
 * from the canvas HTML preview route, in a sandboxed, network-free, display-only frame.
 */
export function MessageUiHtml({ node }: { readonly node: MessageUiElement }) {
  const connection = useCoreConnection();
  const canvas = useOptionalCanvas();
  const sessionId = canvas?.sessionId;
  const path = node.attributes.file ?? "";
  const [load, setLoad] = useState<Load<string>>({ status: "loading" });
  useEffect(() => {
    if (!connection || !sessionId) return;
    const controller = new AbortController();
    setLoad({ status: "loading" });
    void readSessionFile(connection, sessionId, path, controller.signal).then((file) => {
      if (controller.signal.aborted) return;
      if (file.kind !== "text") throw new Error("This file is not HTML text.");
      if (file.truncated || file.content.length > MAX_INLINE_HTML_CHARS) throw new Error("This page is too large to show inline. Open it in the canvas.");
      if (!file.content.trim()) throw new Error("This page is empty.");
      setLoad({ status: "ready", value: file.content });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoad({ status: "error", message: error instanceof Error ? error.message : "Could not load this page." });
    });
    return () => controller.abort();
  }, [connection, path, sessionId]);
  const loadPreview = useCallback((document: string, signal: AbortSignal) => {
    if (!connection || !sessionId) return Promise.reject(new Error("Connect to this chat to show this page."));
    return createHtmlPreview(connection, sessionId, document, signal);
  }, [connection, sessionId]);
  const title = node.attributes.title ?? fileName(path);
  const height = node.attributes.height ? Number(node.attributes.height) : undefined;
  const bodyId = useId();
  const [pickSlot, setPickSlot] = useState<HTMLSpanElement | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const ready = load.status === "ready";
  return (
    <figure className="message-ui-media message-ui-html" aria-label={title} data-minimized={minimized}>
      <figcaption className="message-ui-media-head">
        <span className="message-ui-media-title">{title}</span>
        <span className="message-ui-media-actions">
          {!minimized && !fullscreen && <span className="html-pick-slot" ref={setPickSlot} />}
          <Button type="button" variant="ghost" size="icon-sm" aria-expanded={!minimized} aria-controls={bodyId}
            aria-label={minimized ? `Expand ${title}` : `Minimize ${title}`} title={minimized ? "Expand" : "Minimize"}
            onClick={() => setMinimized((current) => !current)}>
            {minimized ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}
          </Button>
          {ready ? (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Open ${title} full screen`} title="Full screen"
              aria-pressed={fullscreen} onClick={() => setFullscreen(true)}>
              <Maximize2 aria-hidden="true" />
            </Button>
          ) : null}
          {canvas ? (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Open ${title} in canvas`} title="Open in canvas"
              onClick={() => canvas.openPath(path)}>
              <PanelRight aria-hidden="true" />
            </Button>
          ) : null}
        </span>
      </figcaption>
      {/* Minimizing hides the page rather than unloading it, so it keeps its state. */}
      <div className="message-ui-media-body" id={bodyId} hidden={minimized}>
        {ready
          ? <HtmlPickToolbar value={pickSlot}>
              <UiHtml html={load.value} initialHeight={height} answered={false} onRespond={noResponse} loadPreview={loadPreview}
                pickSource={sessionId ? { sessionId, path } : undefined}
                fullscreen={fullscreen} onFullscreenChange={setFullscreen} />
            </HtmlPickToolbar>
          : <MediaState path={path} load={load} label="page" />}
      </div>
    </figure>
  );
}

/** `<promi:images>`: a grid of `<promi:image>` children. */
export function MessageUiImages({ node }: { readonly node: MessageUiElement }) {
  const images = node.children.filter((child): child is MessageUiElement => child.kind === "element" && child.name === "promi:image");
  return (
    <figure className="message-ui-media message-ui-images" aria-label={node.attributes.title ?? "Images"}>
      {node.attributes.title ? <figcaption className="message-ui-media-head"><span className="message-ui-media-title">{node.attributes.title}</span></figcaption> : null}
      <div className="message-ui-image-grid" data-count={Math.min(images.length, 3)}>
        {images.map((image) => <MessageUiImage key={image.key} node={image} />)}
      </div>
    </figure>
  );
}

/** `<promi:image>`: a local image read through the trusted-folder policy (the canvas image route). Click opens it in the image viewer, which can also send it to the canvas. */
export function MessageUiImage({ node }: { readonly node: MessageUiElement }) {
  return <LocalMessageImage path={node.attributes.src ?? ""} alt={node.attributes.alt ?? ""} caption={node.attributes.caption} />;
}

export function LocalMessageImage({ path, alt, caption, sessionId: owner }: {
  path: string; alt: string; caption?: string; sessionId?: string;
}) {
  const connection = useCoreConnection();
  const canvas = useOptionalCanvas();
  const sessionId = owner ?? canvas?.sessionId;
  const [load, setLoad] = useState<Load<string>>({ status: "loading" });
  useEffect(() => {
    if (!connection || !sessionId) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setLoad({ status: "loading" });
    void fetchSessionFileImage(connection, sessionId, path, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setLoad({ status: "ready", value: objectUrl });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoad({ status: "error", message: error instanceof Error ? error.message : "Could not load this image." });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [connection, path, sessionId]);
  return (
    <figure className="message-ui-image">
      {load.status === "ready"
        ? <LightboxImage src={load.value} alt={alt} caption={caption} onOpenInCanvas={canvas ? () => canvas.openPath(path) : undefined} />
        : <MediaState path={path} load={load} label="image" />}
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

function MediaState({ path, load, label }: { readonly path: string; readonly load: Load<unknown>; readonly label: string }) {
  if (load.status === "error") return <p className="message-ui-media-state error" role="status" title={load.message}>Couldn’t show {fileName(path)}. {load.message}</p>;
  return <p className="message-ui-media-state" role="status">Loading {label}…</p>;
}
