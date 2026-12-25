import { useRef, useState } from "react";

type Args = Record<string, unknown>;
type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void };
type ToolState = { pending: boolean; data?: unknown; error?: string };

/** One per iframe. Gesture checks prevent accidental prompts, not authorization:
 * the untrusted app shares this realm. The host must validate and approve every call. */
export function createToolBridge(parent: MessageEventSource, tools: readonly string[]) {
  const allowed = new Set(tools);
  const pending = new Map<string, Pending>();
  let port: MessagePort | undefined;
  let disconnected = false;
  let click: Pick<MouseEvent, "isTrusted" | "eventPhase"> | undefined;
  let sequence = 0;

  function receive({ data }: MessageEvent<unknown>) {
    if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string") return;
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if ("ok" in data && data.ok === true && "value" in data) request.resolve(data.value);
    else request.reject(new Error("error" in data && typeof data.error === "string" ? data.error : "Tool request failed"));
  }

  function connect({ source, data, ports }: Pick<MessageEvent<unknown>, "source" | "data" | "ports">) {
    if (port || source !== parent || !data || typeof data !== "object" ||
        !("type" in data) || data.type !== "promi:runtime-connect" || !ports[0]) return false;
    port = ports[0];
    port.onmessage = receive;
    port.addEventListener("close", disconnect);
    port.onmessageerror = disconnect;
    return true;
  }

  function disconnect() {
    disconnected = true;
    for (const request of pending.values()) request.reject(new Error("Tool connection lost; check the outcome before retrying"));
    pending.clear();
  }

  function activate(event: Pick<MouseEvent, "isTrusted" | "eventPhase">) {
    if (event.isTrusted) click = event;
  }

  async function callTool(name: string, args: Args = {}): Promise<unknown> {
    if (!allowed.has(name)) throw new Error(`Undeclared tool: ${name}`);
    if (!click?.isTrusted || !click.eventPhase) throw new Error("Call a tool directly from a button click");
    click = undefined;
    const channel = port;
    if (!channel || disconnected) throw new Error("Tool connection unavailable");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected tool arguments as an object");
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        channel.postMessage({ id, name, args });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  function useTool(name: string) {
    const [state, setState] = useState<ToolState>({ pending: false });
    const latest = useRef(0);
    async function call(args?: Args) {
      const current = ++latest.current;
      setState({ pending: true });
      try {
        const data = await callTool(name, args);
        if (current === latest.current) setState({ pending: false, data });
        return data;
      } catch (error) {
        if (current === latest.current) setState({ pending: false, error: error instanceof Error ? error.message : String(error) });
        return undefined;
      }
    }
    return { call, ...state };
  }

  return { connect, activate, runtime: { callTool, useTool } };
}
