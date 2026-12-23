import { callComputer, openComputer, stopComputer } from "@promi/client";
import type { ComputerInput, ComputerOpened } from "@promi/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { useCanvas } from "./actions.js";
import { computerProvidersOptions, computerSessionsOptions, computerTargetsOptions } from "./computer-queries.js";
import { computerPoint, connectComputerVideo } from "./computer-video.js";

/** Trusted host surface. With no provider plugin it has no source, capture or input capability. */
export function ComputerCanvas({ config, visible }: { config: { plugin: string; provider: string }; visible: boolean }) {
  const connection = useCoreConnection();
  const { sessionId: chatId } = useCanvas();
  const providers = useQuery(computerProvidersOptions(connection));
  const provider = providers.data?.find((item) => item.plugin === config.plugin && item.id === config.provider);
  const targets = useQuery({ ...computerTargetsOptions(connection, chatId, config.plugin, config.provider), enabled: false });
  const sessions = useQuery(computerSessionsOptions(connection, chatId));
  const [targetId, setTargetId] = useState("");
  const [withInput, setWithInput] = useState(false);
  const [opened, setOpened] = useState<ComputerOpened>();
  const [notice, setNotice] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const owner = useRef<AbortController | undefined>(undefined);
  const input = useRef<((event: ComputerInput) => void) | undefined>(undefined);
  const active = useRef<ComputerOpened | undefined>(undefined);
  const lastPointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const pressedButtons = useRef(new Set<"left" | "middle" | "right">());
  const start = useMutation({
    mutationFn: async () => {
      const target = targets.data?.find((item) => item.id === targetId);
      if (!connection || !provider || !target || !visible) throw new Error("Choose a screen first");
      owner.current?.abort();
      const controller = new AbortController();
      owner.current = controller;
      setNotice("");
      const result = await openComputer(connection, chatId, {
        plugin: config.plugin, provider: config.provider, target,
        scopes: withInput ? ["view", "human-input"] : ["view"],
        purpose: withInput ? "Watch and control this computer from the canvas" : "Watch this computer from the canvas",
      }, controller.signal);
      if (controller.signal.aborted) {
        void stopComputer(connection, chatId, result.session.id).catch(() => undefined);
        return;
      }
      active.current = result;
      setOpened(result);
    },
  });
  const stop = () => {
    owner.current?.abort();
    const current = active.current;
    active.current = undefined;
    input.current = undefined;
    setOpened(undefined);
    if (current && connection) void stopComputer(connection, chatId, current.session.id).catch(() => undefined);
  };

  // Cancel pending permission/open work at the visibility boundary, not only once video exists.
  useLayoutEffect(() => {
    if (visible) return;
    owner.current?.abort();
    const current = active.current;
    active.current = undefined;
    input.current = undefined;
    setOpened(undefined);
    if (current && connection) void stopComputer(connection, chatId, current.session.id).catch(() => undefined);
  }, [visible, connection, chatId]);

  // Activity/canvas hiding also cleans effects. Do not revive a retained viewer handle on remount.
  useEffect(() => () => {
    owner.current?.abort();
    const current = active.current;
    active.current = undefined;
    input.current = undefined;
    if (current && connection) void stopComputer(connection, chatId, current.session.id).catch(() => undefined);
  }, [connection, chatId]);

  useEffect(() => {
    if (!opened || !connection || !video.current) return;
    const controller = owner.current;
    if (!visible || !controller || controller.signal.aborted || active.current !== opened) {
      controller?.abort();
      if (active.current === opened) active.current = undefined;
      input.current = undefined;
      setOpened(undefined);
      void stopComputer(connection, chatId, opened.session.id).catch(() => undefined);
      return;
    }
    lastPointer.current = undefined;
    pressedButtons.current.clear();
    const end = () => {
      controller.abort();
      active.current = undefined;
      input.current = undefined;
      setOpened(undefined);
      setNotice("Access ended in Promi. If the source still shows sharing, stop its helper.");
      void stopComputer(connection, chatId, opened.session.id).catch(() => undefined);
    };
    const hidden = () => { if (document.hidden) end(); };
    const blurred = () => { if (opened.session.scopes.includes("human-input")) end(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", blurred);
    window.addEventListener("pagehide", end);
    let sequence = 0;
    let sending = false;
    const queue: ComputerInput[] = [];
    const drain = async () => {
      if (sending) return;
      sending = true;
      try {
        while (queue.length && !controller.signal.aborted) {
          const event = queue.shift();
          if (!event) break;
          await callComputer(connection, chatId, opened.session.id, opened.accessToken, {
            operation: "input", sequence: ++sequence, generation: opened.session.target.generation, input: event,
          }, controller.signal);
        }
      } catch { if (!controller.signal.aborted) end(); }
      finally { sending = false; }
    };
    input.current = (event) => {
      if (controller.signal.aborted || !opened.session.scopes.includes("human-input")) return;
      const last = queue.at(-1);
      if (event.kind === "pointer" && event.action === "move" && last?.kind === "pointer" && last.action === "move") queue.pop();
      if (queue.length >= 16) { end(); return; }
      queue.push(event);
      void drain();
    };
    let heartbeatPending = false;
    const heartbeat = setInterval(() => {
      if (heartbeatPending || controller.signal.aborted) return;
      heartbeatPending = true;
      void callComputer(connection, chatId, opened.session.id, opened.accessToken, { operation: "status" }, controller.signal)
        .catch(() => { if (!controller.signal.aborted) end(); }).finally(() => { heartbeatPending = false; });
    }, 2000);
    void connectComputerVideo(connection, chatId, opened, video.current, controller.signal, end).catch(() => { if (!controller.signal.aborted) end(); });
    return () => {
      clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", blurred);
      window.removeEventListener("pagehide", end);
      queue.length = 0;
      input.current = undefined;
      controller.abort();
      if (active.current === opened) active.current = undefined;
      void stopComputer(connection, chatId, opened.session.id).catch(() => undefined);
    };
  }, [opened, connection, chatId, visible, provider?.generation]);

  const pointer = (event: PointerEvent<HTMLVideoElement>, action: "move" | "down" | "up") => {
    if (!opened || !opened.session.scopes.includes("human-input")) return;
    const mapped = computerPoint(event.currentTarget.getBoundingClientRect(), opened.session.target, event.clientX, event.clientY);
    const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    // Pointer capture still delivers release outside the image. Never drop that button-up.
    const point = mapped ?? (action === "up" && pressedButtons.current.has(button) ? lastPointer.current : undefined);
    if (!point) return;
    lastPointer.current = point;
    event.preventDefault();
    if (action === "down") {
      pressedButtons.current.add(button);
      event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    } else if (action === "up") pressedButtons.current.delete(button);
    input.current?.({ kind: "pointer", action, ...point, button });
  };
  if (!provider) return <section data-semantic-id="computer-canvas"><p>Enable a computer connection plugin, then reopen this tab.</p></section>;
  return <section data-semantic-id="computer-canvas" className="flex h-full flex-col gap-3 p-3">
    <header className="flex items-center justify-between gap-3">
      <strong>{provider.label}</strong>
      {opened ? <><span>{opened.session.scopes.includes("human-input") ? "You have control" : "Viewing only"} · {opened.session.target.label}</span><Button onClick={stop}>Stop sharing</Button></> : null}
    </header>
    {!opened ? <div className="flex flex-col gap-3">
      <p>{provider.description}</p>
      {provider.capabilities.includes("stream") ? <>
        <Button disabled={!connection || targets.isFetching} onClick={() => void targets.refetch()}>Find screens</Button>
        {targets.data ? <label>Screen <select value={targetId} onChange={(event) => setTargetId(event.target.value)}><option value="">Choose a screen</option>{targets.data.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}</select></label> : null}
        {provider.capabilities.includes("input") ? <label><input type="checkbox" checked={withInput} onChange={(event) => setWithInput(event.target.checked)} /> Also let me control it</label> : null}
        <Button disabled={!targetId || start.isPending} onClick={() => start.mutate()}>Connect</Button>
      </> : null}
    </div> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {start.error || targets.error ? <p role="alert">{start.error?.message ?? targets.error?.message}</p> : null}
    <video ref={video} autoPlay muted playsInline tabIndex={opened?.session.scopes.includes("human-input") ? 0 : -1}
      aria-label="Shared computer screen" style={{ width: "100%", minHeight: 0, flex: 1, objectFit: "contain", display: opened ? undefined : "none" }}
      onPointerDown={(event) => pointer(event, "down")} onPointerUp={(event) => pointer(event, "up")} onPointerMove={(event) => pointer(event, "move")}
      onPointerCancel={stop} onBlur={() => { if (opened?.session.scopes.includes("human-input")) stop(); }} onContextMenu={(event) => { if (opened?.session.scopes.includes("human-input")) event.preventDefault(); }}
      onWheel={(event) => {
        if (!opened) return;
        const point = computerPoint(event.currentTarget.getBoundingClientRect(), opened.session.target, event.clientX, event.clientY);
        if (point && opened.session.scopes.includes("human-input")) { event.preventDefault(); input.current?.({ kind: "scroll", ...point, deltaX: Math.max(-5000, Math.min(5000, event.deltaX)), deltaY: Math.max(-5000, Math.min(5000, event.deltaY)) }); }
      }}
      onKeyDown={(event) => { if (opened?.session.scopes.includes("human-input")) { event.preventDefault(); input.current?.({ kind: "key", action: "down", key: event.key, code: event.code }); } }}
      onKeyUp={(event) => { if (opened?.session.scopes.includes("human-input")) { event.preventDefault(); input.current?.({ kind: "key", action: "up", key: event.key, code: event.code }); } }} />
    <div data-semantic-id="computer-access-status">
      {sessions.data?.map(({ session, actor, phase }) => <div key={session.id} className="flex items-center justify-between gap-3">
        <span>{session.target.label} · {phase === "active" ? actor === "agent" ? "Assistant access" : "Your connection" : phase === "stopping" ? "Stopping at the source…" : "Stop not confirmed. Stop the source helper before reconnecting."}</span>
        {phase === "active" ? <Button onClick={() => { if (connection) void stopComputer(connection, chatId, session.id).then(() => sessions.refetch()).catch(() => setNotice("Could not confirm the stop. Close this connection and check the source computer.")); }}>Stop access</Button> : null}
      </div>)}
    </div>
  </section>;
}
