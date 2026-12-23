import { closeMcpApp, closeMcpAppView, openMcpAppView, requestMcpApp } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { activityStateOptions, useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { useCanvas } from "./actions.js";
import type { CanvasConfig } from "./types.js";

function AppFrame({ connection, sessionId, config }: {
  connection: CoreConnection; sessionId: string; config: CanvasConfig<"mcp_app">;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const iframe = frame.current;
    const target = iframe?.contentWindow;
    if (!iframe || !target) return;
    const controller = new AbortController();
    let disconnect: (() => Promise<void>) | undefined;
    let viewToken: string | undefined;
    const revoke = () => {
      if (!viewToken) return;
      const token = viewToken;
      viewToken = undefined;
      void closeMcpAppView(connection, sessionId, config.appId, token).catch(() => {});
    };
    const cleanup = () => {
      controller.abort();
      revoke();
      void disconnect?.().catch(() => {});
      disconnect = undefined;
    };
    const fail = () => {
      if (controller.signal.aborted) return;
      cleanup();
      setFailed(true);
    };
    // Mint a fresh one-shot URL for this frame and listen before any app script can initialize.
    void Promise.all([openMcpAppView(connection, sessionId, config.appId).then(view => {
      viewToken = view.viewToken;
      if (controller.signal.aborted) revoke();
      return view;
    }), import("./mcp-app-bridge.js")]).then(async ([view, { createMcpAppBridge, PostMessageTransport }]) => {
      if (controller.signal.aborted) return;
      const bridge = createMcpAppBridge(view, fail, (input, signal) =>
        requestMcpApp(connection, sessionId, config.appId, input, AbortSignal.any([controller.signal, signal])));
      disconnect = () => bridge.close();
      await bridge.connect(new PostMessageTransport(target, target));
      if (!controller.signal.aborted) iframe.src = view.url;
    }).catch(fail);
    return cleanup;
  }, [connection, sessionId, config.appId]);
  if (failed) return <p className="mcp-app-canvas-note" role="status">This app could not open.</p>;
  return <iframe ref={frame} className="mcp-app-canvas-frame" title={`${config.serverName} ${config.toolName}`}
    sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}

function closedMessage(reason?: string) {
  if (reason === "host-closed") return "You closed this app.";
  if (reason === "replaced") return "A newer app from this connection replaced it.";
  return "The app has ended.";
}

export function McpAppCanvas({ config }: { config: CanvasConfig<"mcp_app"> }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const [closing, setClosing] = useState(false);
  const [closeFailed, setCloseFailed] = useState(false);
  const activity = useQuery({
    ...activityStateOptions(connection),
    select: envelope => envelope.state.canvasPresentations.find(item => item.id === config.appId && item.sessionId === sessionId),
  });
  const live = connection && activity.data && !activity.data.closed;
  return (
    <section className="mcp-app-canvas" aria-label={`${config.serverName} app`} data-semantic-id="mcp-app-canvas">
      <header className="mcp-app-canvas-head">
        <span className="mcp-app-canvas-title">{config.serverName} · {config.toolName}</span>
        {live && <Button type="button" variant="ghost" size="sm" disabled={closing} onClick={() => {
          setClosing(true); setCloseFailed(false);
          void closeMcpApp(connection, sessionId, config.appId).catch(() => setCloseFailed(true)).finally(() => setClosing(false));
        }}>End app</Button>}
      </header>
      {closeFailed && <p role="alert">Could not close the app.</p>}
      {live ? <AppFrame key={`${connection.serverId}/${config.appId}`} connection={connection} sessionId={sessionId} config={config} />
        : <p className="mcp-app-canvas-note" role="status">{activity.isPending ? "Opening app…" : closedMessage(activity.data?.closed?.reason)}</p>}
    </section>
  );
}
