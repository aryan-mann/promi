import { defineExtension, defineTool, schema as s, type ToolExecutionApi } from "@promi/runtime/native";
/** Private launcher input. Never accept this pair from configuration, HTTP or model arguments. */
export interface NativeElectronCallback { url: string; token: string }
export function parseNativeElectronCallback(url: string | undefined, token: string | undefined): NativeElectronCallback | undefined {
  if (url === undefined && token === undefined) return undefined;
  const match = url && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/invoke$/.exec(url);
  if (!url || !token || !match || Number(match[1]) > 65535 || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error("Invalid private Electron callback configuration");
  return { url, token };
}
const NOTIFY_LIMIT = 5, NOTIFY_WINDOW_MS = 60_000;
export function createNativeElectron(o: { callback: NativeElectronCallback;
  authorize(api: ToolExecutionApi, ctx: Parameters<ToolExecutionApi["agent"]>[0]): Promise<{ publicId: string; signal: AbortSignal; assertCurrent(): void }>;
  /** The chat's own folder access decides which paths reveal and open may use. */
  resolvePath(chatId: string, path: string): string;
  confirm(chatId: string, request: { title: string; message: string }, signal: AbortSignal): Promise<boolean>;
}) {
  const callback = parseNativeElectronCallback(o.callback.url, o.callback.token)!;
  const recent = new Map<string, number[]>();
  /** One allowlisted request to the Electron app; only small, known fields come back. */
  async function invoke(body: object, signal: AbortSignal): Promise<Record<string, unknown>> {
    const response = await fetch(callback.url, { method: "POST", redirect: "error", headers: { Authorization: `Bearer ${callback.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    const reader = response.body?.getReader(); if (!reader) throw new Error("Empty response");
    const chunks: Uint8Array[] = []; let bytes = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > 4096) throw new Error("Oversized response"); chunks.push(next.value); } }
    finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid desktop response");
    const record = Object.fromEntries(Object.entries(value));
    if (!response.ok) throw new DesktopRefusal(typeof record.error === "string" ? record.error.slice(0, 300) : "The desktop app refused");
    return record;
  }
  const output = (value: object) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
  return defineExtension({ name: "promi.native-electron", tools: [defineTool({ name: "desktop", deferred: true, replay: "unsafe", executionMode: "sequential",
    description: "The Promi desktop app this chat runs in. context: whether the Promi window is visible and focused, and the platform. notify: a system notification (a few per minute at most). reveal: show a file or folder from this chat's folders in Finder. open: open a file from this chat's folders in its default app, or an https link in the browser; asks the user each time, and never opens files that could run code. copy: put text on the clipboard, replacing what the user had copied. Grants no other control of the computer.",
    parameters: s.union([
      s.obj({ kind: s.lit("context") }),
      s.obj({ kind: s.lit("notify"), title: s.str({ minLength: 1, maxLength: 120 }), body: s.opt(s.str({ maxLength: 1000 })) }),
      s.obj({ kind: s.lit("reveal"), path: s.str({ minLength: 1 }) }),
      s.obj({ kind: s.lit("open"), target: s.str({ minLength: 1, description: "A path in this chat's folders, or an https:// link" }) }),
      s.obj({ kind: s.lit("copy"), text: s.str({ maxLength: 200000 }) }),
    ]),
    async execute(input, api, ctx) {
      const source = await o.authorize(api, ctx); source.assertCurrent();
      const signal = AbortSignal.any([source.signal, AbortSignal.timeout(input.kind === "open" ? 600_000 : 5000)]);
      try {
        if (input.kind === "context") {
          const value = await invoke({ operation: "get_desktop_context" }, signal);
          if (typeof value.appName !== "string" || value.appName.length > 200 || typeof value.platform !== "string" || value.platform.length > 32 || typeof value.windowVisible !== "boolean" || typeof value.windowFocused !== "boolean") throw new Error("Invalid desktop response");
          // Project only allowlisted scalars: the callback can never echo its private token.
          source.assertCurrent(); signal.throwIfAborted();
          const result = { appName: value.appName, platform: value.platform, windowVisible: value.windowVisible, windowFocused: value.windowFocused };
          if (JSON.stringify(result).includes(callback.token)) throw new Error("Private value in callback result");
          return output(result);
        }
        if (input.kind === "notify") {
          const now = Date.now(), times = (recent.get(source.publicId) ?? []).filter(time => now - time < NOTIFY_WINDOW_MS);
          if (times.length >= NOTIFY_LIMIT) throw new DesktopRefusal("Too many notifications from this chat; try again in a minute");
          recent.set(source.publicId, [...times, now]);
          await invoke({ operation: "notify", title: input.title, body: input.body ?? "", chatId: source.publicId }, signal);
          return output({ notified: true });
        }
        if (input.kind === "copy") {
          await invoke({ operation: "clipboard_write", text: input.text }, signal);
          return output({ copied: true });
        }
        if (input.kind === "reveal") {
          const path = o.resolvePath(source.publicId, input.path);
          await invoke({ operation: "reveal", path }, signal);
          return output({ revealed: path });
        }
        const link = /^https:\/\//iu.test(input.target);
        if (!link && /^[a-z][a-z0-9+.-]*:/iu.test(input.target)) throw new DesktopRefusal("Only files in this chat's folders and https links can be opened");
        const target = link ? new URL(input.target).href : o.resolvePath(source.publicId, input.target);
        const approved = await o.confirm(source.publicId, { title: link ? "Open this link?" : "Open this file?",
          message: link ? `Open ${target} in your browser.` : `Open ${target} in its default app.` }, signal);
        source.assertCurrent();
        if (!approved) return output({ opened: false, declined: true });
        await invoke(link ? { operation: "open_url", url: target } : { operation: "open_path", path: target }, signal);
        return output({ opened: target });
      } catch (error) {
        if (error instanceof DesktopRefusal) throw new Error(error.message);
        if (error instanceof Error && /outside|trusted|not allowed|denied|ENOENT|no such file/iu.test(error.message)) throw new Error(`Not available: ${error.message.slice(0, 300)}`);
        throw new Error("Desktop app unavailable or interrupted; no private callback details were returned");
      }
    },
  })] });
}
class DesktopRefusal extends Error {}
