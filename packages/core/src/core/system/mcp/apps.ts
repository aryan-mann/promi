import { randomUUID } from "node:crypto";
import type { McpAppRequest, McpAppView } from "@promi/protocol";
import { mcpObject } from "@promi/runtime/plugins";
import type { AppStateService } from "../../state/app-state.js";
import { HtmlPreviewCapabilities } from "../../filesystem/html-preview.js";
import { rowIdentity } from "../product-tools/state.js";
import type { SessionStore } from "../../chats/session-store.js";
import type { NativeSourceGuard } from "../../vault/private-authority.js";
import { AppError } from "../../transport/errors.js";

type View = { controller: AbortController; document?: string };
type Call = (request: McpAppRequest, check: () => void, signal: AbortSignal) => Promise<unknown>;
const MAX_MCP_APP_RESULT_BYTES = 32 * 1024 * 1024;

interface App {
  chat: string;
  server: string;
  html: string;
  data: Pick<McpAppView, "arguments" | "result">;
  previews: HtmlPreviewCapabilities;
  views: Map<string, View>;
  calls: number[];
  active: number;
  serverResources: boolean;
  call: Call;
  current(): void;
  close(reason: string): void;
}

/** Keep app content with its original approved source. Only tab identity enters activity state. */
export class NativeMcpApps {
  private readonly apps = new Map<string, App>();
  constructor(private readonly activity: AppStateService, private readonly store: SessionStore) {}

  reportUnavailable() {
    this.activity.addDiagnostic({ level: "warning", source: "MCP Apps", message: "The tool completed, but its app could not open." });
  }

  captureChatGuard(chat: string): () => void {
    const row = this.store.get(chat);
    if (!row) throw new Error("Chat has ended");
    const identity = rowIdentity(row), role = this.store.productRoleEpoch(chat);
    return () => {
      const currentRow = this.store.get(chat);
      if (!currentRow || rowIdentity(currentRow) !== identity || this.store.productRoleEpoch(chat) !== role) {
        throw new Error("Chat changed");
      }
    };
  }

  present(chat: string, server: string, tool: string, html: string, data: App["data"], source: NativeSourceGuard,
    serverResources: boolean, call: Call) {
    source.assertCurrent();
    const row = this.store.get(chat);
    if (!row) throw new Error("Chat has ended");
    const identity = rowIdentity(row), role = this.store.productRoleEpoch(chat);
    for (const app of this.apps.values()) if (app.chat === chat && app.server === server) app.close("replaced");
    if (this.apps.size >= 16) this.apps.values().next().value?.close("stale");
    const id = randomUUID(), previews = new HtmlPreviewCapabilities({ maxCapabilities: 8 });
    const views = new Map<string, View>();
    const revoked = () => close("source-revoked");
    const close = (reason: string) => {
      if (!this.apps.delete(id)) return;
      source.signal.removeEventListener("abort", revoked);
      previews.clear();
      for (const view of views.values()) view.controller.abort();
      views.clear();
      this.activity.closePresentation(id, reason);
    };
    const current = () => {
      try {
        source.assertCurrent();
        const currentRow = this.store.get(chat);
        if (!currentRow || rowIdentity(currentRow) !== identity || this.store.productRoleEpoch(chat) !== role) throw new Error("Chat changed");
      } catch (error) { revoked(); throw error; }
    };
    this.apps.set(id, { chat, server, html, data, current, close, previews, views, call, serverResources, calls: [], active: 0 });
    source.signal.addEventListener("abort", revoked, { once: true });
    try {
      current();
      this.activity.presentItem(chat, { kind: "mcp_app", config: { appId: id, serverName: server, toolName: tool } }, id);
    } catch (error) { revoked(); throw error; }
  }

  view(chat: string, id: string): McpAppView | undefined {
    const app = this.apps.get(id);
    if (app?.chat !== chat) return;
    app.current();
    if (app.views.size >= 8) {
      const oldest = app.views.keys().next().value;
      if (oldest) this.closeView(chat, id, oldest);
    }
    const preview = app.previews.create(chat, app.html);
    const viewToken = randomUUID();
    const document = preview.path.slice(preview.path.lastIndexOf("/") + 1);
    app.views.set(viewToken, { controller: new AbortController(), document });
    return { ...preview, ...app.data, viewToken, serverResources: app.serverResources };
  }
  consume(chat: string, token: string) {
    for (const app of this.apps.values()) {
      if (app.chat !== chat) continue;
      const html = app.previews.consume(chat, token);
      if (html !== undefined) {
        const view = [...app.views.values()].find(candidate => candidate.document === token);
        if (!view) return;
        app.current();
        delete view.document;
        return html;
      }
    }
  }
  openApps(chat: string) { return [...this.apps].filter(([, app]) => app.chat === chat).map(([id]) => id); }
  closeApp(chat: string, id: string) {
    const app = this.apps.get(id);
    if (app?.chat !== chat) return false;
    app.close("host-closed"); return true;
  }

  closeView(chat: string, id: string, token: string) {
    const app = this.apps.get(id);
    if (app?.chat !== chat) return false;
    const view = app.views.get(token);
    if (!view) return false;
    app.views.delete(token);
    view.controller.abort();
    if (view.document) app.previews.consume(chat, view.document);
    return true;
  }

  closeChatViews(chat: string) {
    for (const [id, app] of this.apps) {
      if (app.chat !== chat) continue;
      for (const token of app.views.keys()) this.closeView(chat, id, token);
    }
  }

  closeChat(chat: string) {
    for (const app of this.apps.values()) if (app.chat === chat) app.close("chat-ended");
  }

  async request(chat: string, id: string, request: McpAppRequest, abandoned: AbortSignal) {
    const app = this.apps.get(id);
    const view = app?.chat === chat ? app.views.get(request.viewToken) : undefined;
    if (!app || !view || view.document) throw new AppError("not_found", "This app view has ended.");
    const signal = AbortSignal.any([view.controller.signal, abandoned, AbortSignal.timeout(120_000)]);
    const check = () => { signal.throwIfAborted(); app.current(); };
    check();
    const cutoff = performance.now() - 60_000;
    app.calls = app.calls.filter(time => time > cutoff);
    if (app.active >= 2 || app.calls.length >= 30) throw new AppError("busy", "This app is making too many requests. Try again shortly.");
    app.active++;
    app.calls.push(performance.now());
    try {
      const result = await app.call(request, check, signal);
      check();
      return mcpObject(result, MAX_MCP_APP_RESULT_BYTES);
    } finally { app.active--; }
  }
}
