import { useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { z } from "zod";
import { Button } from "../components/ui/button.js";
import type { SurfaceProps } from "./linked.js";

const status = z.enum(["ready", "ended"]);
type Phase = "connecting" | "ready" | "ended" | "disconnected";
function palette(node: HTMLElement) {
  const style = getComputedStyle(node);
  const ctx = document.createElement("canvas").getContext("2d");
  function color(key: string) {
    if (!ctx) return undefined;
    ctx.fillStyle = style.getPropertyValue(key).trim();
    return ctx.fillStyle;
  }
  const bg = color("--bg");
  const fg = color("--text");
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: color("--accent-soft"),
  };
}
export function TerminalSurface({ id, title }: SurfaceProps) {
  const mount = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    const node = mount.current;
    if (!node) return;
    const terminal = new Terminal({
      cols: 80,
      rows: 24,
      minimumContrastRatio: 4.5,
      scrollback: 2000,
      fontFamily: "Menlo, monospace",
      fontSize: node.clientWidth < 540 ? 12 : 14,
      lineHeight: 1.2,
      theme: palette(node),
      cursorStyle: "bar",
      cursorBlink: true,
      disableStdin: true,
      allowProposedApi: false,
      allowTransparency: false,
    });
    terminal.open(node);
    terminal.textarea?.setAttribute("aria-label", `Type in ${title}`);
    // Keep terminal shortcuts (e.g. Ctrl+J) out of the app's global handlers.
    const localKey = (event: KeyboardEvent) => event.stopPropagation();
    node.addEventListener("keydown", localKey);
    const focus = () => terminal.focus();
    node.addEventListener("click", focus);
    const ws = new WebSocket(`/lab/terminal/${encodeURIComponent(id)}`);
    ws.binaryType = "arraybuffer";
    let live = true,
      ended = false;
    const fit = () => {
      if (!node.clientWidth || !node.clientHeight) return;
      const px = node.clientWidth < 540 ? 12 : 14;
      if (terminal.options.fontSize !== px) terminal.options.fontSize = px;
      const screen = node.querySelector(".xterm-screen")?.getBoundingClientRect();
      if (!screen?.width || !screen.height) return;
      const cols = Math.max(
        12,
        Math.min(350, Math.floor(((node.clientWidth - 14) * terminal.cols) / screen.width)),
      );
      const rows = Math.max(3, Math.min(120, Math.floor((node.clientHeight * terminal.rows) / screen.height)));
      if (terminal.cols !== cols || terminal.rows !== rows) {
        terminal.resize(cols, rows);
        if (ws.readyState === 1) ws.send(JSON.stringify({ size: [cols, rows] }));
      }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    fit();
    const theme = new MutationObserver(() => {
      terminal.options.theme = palette(node);
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    ws.onopen = () => {
      if (live) ws.send(JSON.stringify({ size: [terminal.cols, terminal.rows] }));
    };
    ws.onmessage = (e) => {
      if (!live || ended) return;
      if (e.data instanceof ArrayBuffer) {
        terminal.write(new Uint8Array(e.data));
        return;
      }
      const signal = status.safeParse(e.data);
      if (!signal.success) {
        ws.close();
        return;
      }
      if (signal.data === "ended") {
        ended = true;
        terminal.options.disableStdin = true;
        setPhase("ended");
        ws.close();
        return;
      }
      terminal.options.disableStdin = false;
      if (document.activeElement === document.body && matchMedia("(pointer:fine)").matches) terminal.focus();
      setPhase("ready");
    };
    ws.onclose = () => {
      if (live && !ended) {
        terminal.options.disableStdin = true;
        setPhase("disconnected");
      }
    };
    // Forward xterm's stream, including bracketed paste and control sequences.
    // Split only for the wire limit, never in the middle of a Unicode pair.
    function send(kind: "input" | "binary", data: string) {
      if (terminal.options.disableStdin || terminal.textarea !== document.activeElement) return;
      for (let start = 0; start < data.length;) {
        if (ws.readyState !== WebSocket.OPEN) return;
        let end = Math.min(start + 8192, data.length);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data.charAt(end - 1))) end--;
        ws.send(JSON.stringify({ [kind]: data.slice(start, end) }));
        start = end;
      }
    }
    const input = terminal.onData((data) => send("input", data));
    const binary = terminal.onBinary((data) => send("binary", data));
    return () => {
      live = false;
      observer.disconnect();
      theme.disconnect();
      input.dispose();
      binary.dispose();
      node.removeEventListener("keydown", localKey);
      node.removeEventListener("click", focus);
      ws.close();
      terminal.dispose();
    };
  }, [id, attempt]);
  return <div className="term-frame" data-semantic-id="terminal-frame">
    <div className="term-viewport" data-semantic-id="linked-terminal" data-phase={phase} ref={mount} />
    {phase !== "ready" && <div className="term-note" role="status">
      {phase === "ended" ? "Pane ended" : phase === "connecting" ? "Connecting…" : "Disconnected"}
      {phase === "disconnected" && <Button variant="outline" size="sm" onClick={() => {
        setPhase("connecting"); retry(n => n + 1);
      }}>Reconnect</Button>}
    </div>}
  </div>;
}
