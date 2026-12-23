import { fetchSessionImage, fetchTranscriptImage } from "@promi/client";
import type { ComponentProps } from "react";
type MarkdownComponentProps<T extends "img"> = Omit<ComponentProps<T>, "src"> & { src?: string };
import {
  createContext,
  memo,
  use,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { useCoreConnection } from "../app-state-query.js";
import { copyFilePath } from "../clipboard.js";
import { LightboxImage } from "./ImageLightbox.js";
import { Button } from "./ui/button.js";

const ChatImageSessionContext = createContext<string | undefined>(undefined);

type ImageLoad =
  | { path: string; status: "loading" }
  | { path: string; status: "ready"; source: string }
  | { path: string; status: "error"; message: string };

export function ChatImageSession({
  sessionId,
  children,
}: {
  sessionId?: string;
  children: ReactNode;
}) {
  return (
    <ChatImageSessionContext value={sessionId}>
      {children}
    </ChatImageSessionContext>
  );
}

export const ChatImage = memo(function ChatImage({
  src,
  alt = "",
  className,
  ...imageProps
}: MarkdownComponentProps<"img">) {
  const path = localImagePath(src);
  if (!path) {
    return <LightboxImage {...imageProps} src={src} alt={alt} className={className} />;
  }
  return <LocalChatImage {...imageProps} path={path} alt={alt} className={className} />;
});

function LocalChatImage({
  path,
  alt,
  className,
  ...imageProps
}: Omit<MarkdownComponentProps<"img">, "src"> & { path: string }) {
  const connection = useCoreConnection();
  const sessionId = use(ChatImageSessionContext);
  const [load, setLoad] = useState<ImageLoad>({ path, status: "loading" });

  useEffect(() => {
    if (!connection || !sessionId) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchSessionImage(connection, sessionId, path, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setLoad({ path, status: "ready", source: objectUrl });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({
          path,
          status: "error",
          message: error instanceof Error
            ? error.message
            : `Image at ${imageFileName(path)} not found`,
        });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [connection, path, sessionId]);

  const current = load.path === path ? load : { path, status: "loading" as const };
  const missingLabel = `Image at ${imageFileName(path)} not found`;
  if (current.status === "ready") {
    return (
      <LightboxImage
        {...imageProps}
        src={current.source}
        alt={alt}
        className={["chat-image", className].filter(Boolean).join(" ")}
      />
    );
  }
  if (current.status === "error") {
    return (
      <Button unstyled
        type="button"
        className="chat-image-state error"
        aria-label={`${missingLabel}. Copy path`}
        title={`${current.message}\nClick to copy path`}
        onClick={() => void copyFilePath(path)}
      >
        {missingLabel}
      </Button>
    );
  }
  return (
    <span className="chat-image-state" role="img" aria-label={alt || "Loading image"}>
      Loading image…
    </span>
  );
}

export function TranscriptImage({ messageId, index, alt }: { messageId: string; index: number; alt: string }) {
  const connection = useCoreConnection();
  const sessionId = use(ChatImageSessionContext);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ source: string } | { error: true }>();
  useEffect(() => {
    if (!connection || !sessionId || attempt === 0) return;
    const controller = new AbortController();
    let source: string | undefined;
    void fetchTranscriptImage(connection, sessionId, messageId, index, controller.signal)
      .then(blob => {
        if (controller.signal.aborted) return;
        source = URL.createObjectURL(blob);
        setState({ source });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ error: true }); });
    return () => {
      controller.abort();
      if (source) URL.revokeObjectURL(source);
    };
  }, [attempt, connection, index, messageId, sessionId]);
  if (state && "source" in state) {
    return <LightboxImage className="message-image" src={state.source} alt={alt} />;
  }
  if (attempt > 0 && !state) return <span role="status">Loading image…</span>;
  return <Button type="button" variant="outline" size="sm" disabled={!connection || !sessionId}
    onClick={() => { setState(undefined); setAttempt(current => current + 1); }}>
    {state ? "Retry loading image" : "Load image"}
  </Button>;
}

function imageFileName(path: string): string {
  return path.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) || path;
}

/** Keep ordinary web/data URLs native; route filesystem-looking sources through the host. */
export function localImagePath(source: string | undefined): string | undefined {
  if (!source || source.startsWith("//")) return undefined;
  if (/^(?:https?|data|blob):/i.test(source)) return undefined;
  if (/^[a-z][a-z\d+.-]*:/i.test(source) && !source.startsWith("file:")) return undefined;
  try {
    return decodeURI(source);
  } catch {
    return source;
  }
}
