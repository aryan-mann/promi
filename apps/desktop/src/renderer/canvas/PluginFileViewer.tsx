import { AppRoute } from "../../../scripts/app-routes.mjs";
import { callPluginPageTools, readPluginPageFile, writePluginPageFile } from "@promi/client";
import { PLUGIN_PAGE_CHANNEL_TIMEOUT_MS, type CanvasTextFileContent, type PluginContribution } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { chatStateOptions, useCoreConnection } from "../app-state-query.js";
import { useOptionalWorkspaceNavigation } from "../components/WorkspaceNavigation.js";
import { CanvasContentHead } from "./CanvasContentHead.js";
import { fileContentOptions, sessionFilesKey } from "./file-queries.js";
import { createPluginPageChannelBridge } from "./plugin-page-channel-bridge.js";
import { createFileViewerBridge, type AbsentFile } from "./plugin-file-viewer-bridge.js";
import { PluginPagePermissionView, usePageSessionId } from "./PluginPagePermission.js";
import type { OpenPluginPage } from "./plugin-page-lifetime.js";

/** Human-selected file viewer; page execution and bound-file access require explicit user approval. */
export function PluginFileViewer({ contribution, file, headerAction }: {
  contribution: PluginContribution;
  file: CanvasTextFileContent;
  headerAction?: ReactNode;
}) {
  return (
    <PluginViewSection contribution={contribution} name={file.name} path={file.path} headerAction={headerAction}>
      {(view) => <ViewerFrame key={view.page.accessToken} view={view} path={file.path} file={file} title={`${contribution.title} viewer for ${file.name}`} />}
    </PluginViewSection>
  );
}

/** Host-owned consent UI is never rendered inside the unapproved plugin. */
export function PluginViewSection({ contribution, name, path, headerAction, children }: {
  contribution: PluginContribution;
  name: string;
  path?: string;
  headerAction?: ReactNode;
  children(view: OpenPluginPage): ReactNode;
}) {
  return (
    <section className="canvas-file plugin-file-viewer" data-semantic-id="plugin-file-viewer" onKeyDown={forwardSaveShortcut}>
      {/* A panel is already named after its contribution; only a file viewer needs the subtitle. */}
      <CanvasContentHead className="canvas-file-head" title={<div>{name === contribution.title
        ? <strong title={`${contribution.title} from plugin ${contribution.plugin}`}>{name}</strong>
        : <><strong>{name}</strong><span title={`${contribution.title} from plugin ${contribution.plugin}`}>{contribution.title} · {contribution.plugin}</span></>}</div>}>
        {headerAction}
      </CanvasContentHead>
      <PluginPagePermissionView contribution={contribution} path={path}>{children}</PluginPagePermissionView>
    </section>
  );
}

/**
 * Ctrl+S or Cmd+S pressed in the header, outside the page's frame, saves the page as it would inside
 * it. The page's save shortcut helper decides what saving means there.
 */
function forwardSaveShortcut(event: KeyboardEvent<HTMLElement>): void {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
  const frame = event.currentTarget.querySelector<HTMLIFrameElement>("iframe.plugin-file-viewer-frame");
  if (!frame?.contentWindow) return;
  event.preventDefault();
  if (!event.repeat) frame.contentWindow.postMessage({ type: "promi:save-shortcut" }, "*");
}

/** Capability URL supplies a separate response CSP; srcDoc would inherit the app's no-inline-script policy. */
export function ViewerFrame({ view, path, file, title, chatId }: {
  view: OpenPluginPage;
  title: string;
} & (
  | { chatId: string; path?: never; file?: never }
  | { chatId?: never; path: string; file: CanvasTextFileContent | AbsentFile | undefined }
)) {
  const { page, signal } = view;
  const connection = useCoreConnection();
  const sessionId = usePageSessionId(chatId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const workspace = useOptionalWorkspaceNavigation();
  const selectSurface = workspace?.selectSurface;
  const frame = useRef<HTMLIFrameElement>(null), loads = useRef(0);
  const [stopped, setStopped] = useState<string>();
  const canRead = page.capabilities.includes("file.read");
  const canCallTools = page.capabilities.includes("tools.call");
  const bridge = useMemo(() => path === undefined ? undefined : createFileViewerBridge({
    async read() {
      if (!connection) throw new Error("Unable to connect");
      return readPluginPageFile(connection, sessionId, page.accessToken, signal);
    },
    async write(content, revision) {
      if (!connection) throw new Error("Unable to connect");
      const saved = await writePluginPageFile(connection, sessionId, page.accessToken, content, revision, signal);
      signal.throwIfAborted();
      queryClient.setQueryData(fileContentOptions(connection, sessionId, path).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: sessionFilesKey(connection, sessionId) });
      return saved;
    },
    ...(canCallTools ? {
      async callTools(calls) {
        if (!connection) throw new Error("Unable to connect");
        return callPluginPageTools(connection, sessionId, page.accessToken, calls, signal);
      },
      async openChat(chatId) {
        if (!connection) throw new Error("Unable to connect");
        const chats = queryClient.getQueryData(chatStateOptions(connection).queryKey)?.state.chats;
        // A chat the page just created may not be in the cached list yet; check once more.
        const known = chats?.some((chat) => chat.id === chatId) === true
          || (await queryClient.fetchQuery({ ...chatStateOptions(connection), staleTime: 0 })).state.chats.some((chat) => chat.id === chatId);
        if (!known) throw new Error("That chat no longer exists");
        signal.throwIfAborted();
        await navigate({ to: AppRoute.Chat, search: { chat: chatId } });
        // On a phone, show the opened chat rather than its canvas.
        selectSurface?.("conversation");
      },
    } : {}),
    post(message) {
      if (signal.aborted || loads.current > 1) return;
      frame.current?.contentWindow?.postMessage(message, "*");
    },
  }), [connection, sessionId, page.accessToken, path, queryClient, canCallTools, navigate, selectSurface, signal]);

  // Register before yielding: a fast child document may post its initial ready message immediately.
  useLayoutEffect(() => {
    // Opaque frames fire load even on document failure. The first channel request shows
    // the page actually started; the plugin explains process-specific errors after that.
    const unavailable = chatId ? () => {
      view.close();
      setStopped("Couldn’t connect to this view. Disconnect and allow access again to retry.");
    } : undefined;
    const deadline = unavailable ? setTimeout(unavailable, PLUGIN_PAGE_CHANNEL_TIMEOUT_MS) : undefined;
    const channels = connection && page.channelNonce && page.capabilities.includes("channels")
      ? createPluginPageChannelBridge(connection, sessionId, page.accessToken, page.channelNonce, signal, unavailable) : undefined;
    const listener = (event: MessageEvent): void => {
      const child = frame.current?.contentWindow;
      if (!child || signal.aborted || loads.current > 1 || event.source !== child) return;
      if (event.data?.type === "promi:channels.open") {
        const port = event.ports[0];
        if (channels && port && event.ports.length === 1) {
          clearTimeout(deadline);
          channels.receive(event.data, port);
        } else for (const rejected of event.ports) { rejected.postMessage({ type: "closed" }); rejected.close(); }
        return;
      }
      void bridge?.receive(event.data);
    };
    signal.addEventListener("abort", dispose, { once: true });
    window.addEventListener("message", listener);
    function dispose() {
      clearTimeout(deadline);
      channels?.dispose();
      signal.removeEventListener("abort", dispose);
      window.removeEventListener("message", listener);
    }
    return dispose;
  }, [bridge, chatId, connection, page, sessionId, signal, view]);
  useEffect(() => {
    if (bridge && file && canRead && connection) void readPluginPageFile(connection, sessionId, page.accessToken, signal).then((current) => { if (!signal.aborted) bridge.fileChanged(current); }).catch(() => undefined);
  }, [bridge, file, canRead, connection, sessionId, page.accessToken, signal]);


  if (stopped) return <p role="alert" className="canvas-file-state error">{stopped}</p>;
  if (!connection) return <p className="canvas-file-state">Reconnecting…</p>;
  const sandbox = [...(page.capabilities.includes("scripts") ? ["allow-scripts"] : []), ...(page.capabilities.includes("downloads") ? ["allow-downloads"] : [])].join(" ");
  return <iframe ref={frame} className="plugin-file-viewer-frame" title={title} sandbox={sandbox}
    src={new URL(page.path, `${connection.httpOrigin}/`).toString()} referrerPolicy="no-referrer"
    onLoad={() => { loads.current += 1; if (loads.current > 1) { view.close(); setStopped("The view tried to leave its page and was stopped. Close and reopen it to try again."); } }} />;
}
