import { closeRuntimeApp, fetchRuntimeLibrary, invokeRuntimeApp, openRuntimeApp } from "@promi/client";
import { runtimeToolCallSchema, type RuntimeApp } from "@promi/protocol";
import { Maximize2, PanelRight, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { useOptionalCanvas } from "../canvas/actions.js";
import { Button } from "./ui/button.js";
import "./runtime-app-view.css";

type Props = { app: RuntimeApp; sessionId: string };
type View = Awaited<ReturnType<typeof openRuntimeApp>> & { scripts: string[] };

export function RuntimeAppView({ app, sessionId }: Props) {
  const [revision, refresh] = useState(0);
  return <AppFrame key={JSON.stringify([sessionId, app, revision])} app={app} sessionId={sessionId} reload={() => refresh(n => n + 1)} />;
}

function AppFrame({ app: input, sessionId, reload }: Props & { reload(): void }) {
  // The parent key changes for every semantic input change, not for a new
  // object allocated while projecting the same streaming transcript.
  const [app] = useState(input);
  const connection = useCoreConnection();
  const canvas = useOptionalCanvas();
  const container = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [view, setView] = useState<View>();
  const [error, setError] = useState<string>();
  // One-use documents cannot be cached or refetched on focus. The frame owns its
  // port, in-flight request and grant, not the transcript or a shared query cache.
  useEffect(() => {
    const anchor = container.current;
    if (!connection || !anchor) return;
    const controller = new AbortController();
    let token: string | undefined;
    let started = false;
    function start() {
      if (started || !connection || controller.signal.aborted) return;
      const core = connection;
      started = true;
      const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
      void openRuntimeApp(connection, sessionId, app, theme, controller.signal).then(async result => {
        if (controller.signal.aborted) return;
        token = result.token;
        const scripts = await Promise.all(result.libraries.map(id => fetchRuntimeLibrary(core, id)));
        if (!controller.signal.aborted) setView({ ...result, scripts });
      }).catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Could not open this app.");
      });
    }
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer?.disconnect(); start(); }
    }, { rootMargin: "360px" }) : undefined;
    if (observer) observer.observe(anchor); else start();
    return () => {
      observer?.disconnect();
      controller.abort();
      if (token) void closeRuntimeApp(connection, sessionId, token).catch(() => {});
    };
  }, [app, connection, sessionId]);

  useEffect(() => {
    const target = frame.current;
    const token = view?.token;
    const scripts = view?.scripts;
    if (!target || !view || !connection) return;
    const controller = new AbortController();
    let port: MessagePort | undefined;
    let busy = false;
    function connect() {
      if (!target?.contentWindow || !scripts?.length || !connection || port) return;
      const start = { type: "promi:runtime-start", libraries: scripts };
      if (!token) {
        target.contentWindow.postMessage(start, "*");
        return;
      }
      const { port1, port2 } = new MessageChannel();
      port = port1;
      port1.onmessage = async ({ data }: MessageEvent<unknown>) => {
        if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string" || data.id.length > 80) return;
        const { id, ...call } = data;
        const request = runtimeToolCallSchema.safeParse(call);
        if (busy || !request.success) {
          port1.postMessage({ id, ok: false, error: "Invalid or concurrent app request" });
          return;
        }
        busy = true;
        try {
          const reply = await invokeRuntimeApp(connection, sessionId, token, request.data, controller.signal);
          if (!controller.signal.aborted) port1.postMessage({ id, ...reply });
        } catch {
          port1.postMessage({ id, ok: false, error: "Could not complete this request" });
        } finally { busy = false; }
      };
      target.contentWindow.postMessage(start, "*", [port2]);
    }
    // Register before navigating. The sandbox has an opaque origin; only the
    // specific frame receives a port. Never accept ambient window messages.
    target.addEventListener("load", connect, { once: true });
    target.src = view.url;
    return () => {
      target.removeEventListener("load", connect);
      controller.abort();
      port?.close();
    };
  }, [connection, sessionId, view]);

  const title = view?.title ?? app.title ?? (app.type === "preset" ? app.name : "App");
  return <section className="runtime-app" data-semantic-id="app-view" ref={container} aria-label={title}>
    <header><span>{title}</span>
      <Button type="button" size="icon-sm" variant="ghost" title="Reload app" aria-label="Reload app" onClick={reload}><RotateCw /></Button>
      {canvas && app.type === "app" && <Button type="button" size="icon-sm" variant="ghost" aria-label="Open file in canvas" title="Open file in canvas" onClick={() => canvas.openPath(app.path)}><PanelRight /></Button>}
      {view && document.fullscreenEnabled && <Button type="button" size="icon-sm" variant="ghost" aria-label="Full screen" title="Full screen" onClick={() => void container.current?.requestFullscreen().catch(() => {})}><Maximize2 /></Button>}
    </header>
    {error ? <p role="alert">{error}</p> : view ?
      <iframe title={title} ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer" height={app.height ?? 360} /> :
      <div role="status" style={{ minHeight: app.height ?? 360 }}>{connection ? "Loading…" : "Connect to open this app."}</div>}
  </section>;
}
