import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import {
  pluginPageApprovalsSchema,
  type PluginPageApproval, type PluginPageCapability, type PluginPageOpened, type PluginPagePermission,
} from "@promi/protocol";
import { HTML_PREVIEW_CONTENT_SECURITY_POLICY } from "../../../filesystem/html-preview.js";
import { pluginPageChannelsHelper } from "./channel-helper.js";

const storedSchema = pluginPageApprovalsSchema.extend({ version: z.literal(1) });
interface Access {
  sessionId: string;
  permission: PluginPagePermission;
  file: string;
  expiresAt: number;
  lifetime: AbortController;
  channelNonce?: string;
}
interface DocumentCapability { sessionId: string; html: string; accessToken: string; expiresAt: number }
const MAX_ACTIVE = 256;

/** Private user approvals + bounded per-open authority. Neither approvals nor bridge tokens belong in model-visible state. */
export class PluginPageAccess {
  private readonly active = new Map<string, Access>();
  private readonly revocations = new Map<string, number>();
  private readonly documents = new Map<string, DocumentCapability>();
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  approvals(): PluginPageApproval[] {
    if (!existsSync(this.file)) return [];
    // A corrupt/forward-version store fails closed and is never overwritten by recovery defaults.
    if (readFileSync(this.file).byteLength > 2 * 1024 * 1024) throw new Error("Plugin page approvals are too large");
    return storedSchema.parse(JSON.parse(readFileSync(this.file, "utf8"))).approvals;
  }
  remembered(fingerprint: string): boolean { return this.approvals().some((item) => item.fingerprint === fingerprint); }
  revocation(fingerprint: string): number { return this.revocations.get(fingerprint) ?? 0; }
  revoke(fingerprint: string): void {
    this.write(this.approvals().filter((item) => item.fingerprint !== fingerprint));
    this.revocations.set(fingerprint, this.revocation(fingerprint) + 1);
    if (this.revocations.size > MAX_ACTIVE) { const oldest = this.revocations.keys().next().value; if (oldest) this.revocations.delete(oldest); }
    for (const [token, access] of this.active) if (access.permission.fingerprint === fingerprint) this.drop(token);
    this.prune();
  }
  open(sessionId: string, permission: PluginPagePermission, file: string, html: string, decision?: "once" | "remember"): PluginPageOpened {
    if (decision === undefined && !this.remembered(permission.fingerprint)) throw new Error("Approve this page's requested access before opening it");
    if (decision === "remember") {
      const retained = this.approvals().filter((item) => item.plugin !== permission.plugin || item.id !== permission.id);
      const { remembered: _remembered, revocation: _revocation, ...metadata } = permission;
      this.write([...retained, { ...metadata, approvedAt: new Date(this.now()).toISOString() }]);
    }
    this.prune();
    if (this.active.size >= MAX_ACTIVE) throw new Error("Too many plugin pages are open; close a page before opening another");
    const accessToken = randomBytes(32).toString("base64url"), documentToken = randomBytes(32).toString("base64url");
    const channelNonce = permission.permissions.capabilities.includes("channels") ? randomBytes(32).toString("base64url") : undefined;
    this.active.set(accessToken, { sessionId, permission, file, expiresAt: this.now() + 24 * 60 * 60 * 1000, lifetime: new AbortController(), ...(channelNonce ? { channelNonce } : {}) });
    this.documents.set(documentToken, { sessionId, html, accessToken, expiresAt: this.now() + 60_000 });
    return { path: `/app/sessions/${encodeURIComponent(sessionId)}/plugin-pages/${documentToken}`, accessToken, ...(channelNonce ? { channelNonce } : {}), revocation: permission.revocation, capabilities: permission.permissions.capabilities, fingerprint: permission.fingerprint };
  }
  assert(token: string, sessionId: string, currentFingerprint: (plugin: string, id: string) => string, capability?: PluginPageCapability): Access {
    this.prune();
    const access = this.active.get(token);
    if (!access || access.sessionId !== sessionId) throw new Error("This page's permission expired or was revoked; reopen it to continue");
    let fingerprint: string;
    try { fingerprint = currentFingerprint(access.permission.plugin, access.permission.id); }
    catch {
      this.drop(token);
      throw new Error("This plugin page is unavailable; reopen it after enabling it");
    }
    if (fingerprint !== access.permission.fingerprint) {
      this.drop(token);
      throw new Error("This plugin page changed; approve its new access before reopening it");
    }
    if (capability && !access.permission.permissions.capabilities.includes(capability)) throw new Error(`This page was not approved for ${capability}`);
    return access;
  }
  consume(sessionId: string, token: string, currentFingerprint: (plugin: string, id: string) => string): { html: string; policy: string } | undefined {
    const document = this.documents.get(token);
    if (!document || document.sessionId !== sessionId) return undefined;
    this.documents.delete(token);
    if (document.expiresAt <= this.now()) { this.drop(document.accessToken); return undefined; }
    try {
      const access = this.assert(document.accessToken, sessionId, currentFingerprint);
      const capabilities = access.permission.permissions.capabilities;
      return { html: withPageHelpers(document.html, capabilities, access.channelNonce), policy: pluginPagePolicy(capabilities) };
    } catch { return undefined; }
  }
  close(sessionId: string, token: string): void {
    if (this.active.get(token)?.sessionId === sessionId) this.drop(token);
    this.prune();
  }
  closeChat(sessionId: string): void {
    for (const [token, access] of this.active) if (access.sessionId === sessionId) this.drop(token);
    this.prune();
  }
  private drop(token: string): void {
    const access = this.active.get(token);
    this.active.delete(token);
    access?.lifetime.abort();
  }
  private prune(): void {
    const now = this.now();
    for (const [token, access] of this.active) if (access.expiresAt <= now) this.drop(token);
    for (const [token, document] of this.documents) {
      if (document.expiresAt <= now) this.drop(document.accessToken);
      if (document.expiresAt <= now || !this.active.has(document.accessToken)) this.documents.delete(token);
    }
  }
  private write(approvals: PluginPageApproval[]): void {
    const document = storedSchema.parse({ version: 1, approvals });
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}

export function pluginPagePolicy(capabilities: readonly PluginPageCapability[]): string {
  // Both response CSP and the iframe preserve an opaque origin, even if opened directly.
  const scripts = capabilities.includes("scripts");
  const sandbox = ["sandbox", ...(scripts ? ["allow-scripts"] : []), ...(capabilities.includes("downloads") ? ["allow-downloads"] : [])].join(" ");
  return `${HTML_PREVIEW_CONTENT_SECURITY_POLICY.replace("script-src 'unsafe-inline'", scripts ? "script-src 'unsafe-inline'" : "script-src 'none'")}; ${sandbox}`;
}

/**
 * `window.tools.call()` for pages approved for `tools.call`. It only posts to the parent frame; the
 * host forwards the calls with the page's bridge token, which never enters the page. Calls run in
 * order. An array returns an array of results; one call object returns one result.
 *
 * The same pages get `window.chats.open(chatId)`, which asks the host to open another chat. It
 * resolves once the host has navigated and rejects when the chat does not exist. A page that can
 * run the chat's tools could already reach other chats through them; opening one is only navigation.
 */
export const PLUGIN_PAGE_TOOLS_HELPER = `<script>(() => {
  const pending = new Map();
  let next = 0;
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || (message.type !== "promi:tools.result" && message.type !== "promi:chats.result") || typeof message.callId !== "string") return;
    const waiter = pending.get(message.callId);
    if (!waiter) return;
    pending.delete(message.callId);
    if (typeof message.error === "string") waiter.reject(new Error(message.error));
    else if (message.type === "promi:chats.result") waiter.resolve(undefined);
    else waiter.resolve(waiter.single ? message.results[0] : message.results);
  });
  const call = (calls) => new Promise((resolve, reject) => {
    const single = !Array.isArray(calls);
    const list = (single ? [calls] : calls).map((item) => ({ name: item && item.name, arguments: (item && (item.arguments ?? item.args)) ?? {} }));
    const callId = "tools-" + (++next);
    pending.set(callId, { resolve, reject, single });
    window.parent.postMessage({ type: "promi:tools.call", callId, calls: list }, "*");
  });
  const open = (chatId) => new Promise((resolve, reject) => {
    const callId = "chats-" + (++next);
    pending.set(callId, { resolve, reject, single: true });
    window.parent.postMessage({ type: "promi:chats.open", callId, chatId: String(chatId) }, "*");
  });
  Object.defineProperty(window, "tools", { value: Object.freeze({ call }), enumerable: true });
  Object.defineProperty(window, "chats", { value: Object.freeze({ open }), enumerable: true });
})();</script>`;

/**
 * Ctrl+S or Cmd+S saves in any page that runs scripts, as it does in Promi's own editors, instead of
 * opening the browser's "Save page" dialog. The page can handle it itself: a keydown handler that
 * calls `preventDefault()`, or a `promi:save-shortcut` listener that does, wins. Otherwise the helper
 * clicks the page's save button: the one marked `data-promi-save`, or else a visible button labelled
 * "Save". The host sends `promi:save-shortcut` too when the shortcut is pressed outside the frame.
 */
export const PLUGIN_PAGE_SAVE_SHORTCUT_HELPER = `<script>(() => {
  const label = /^save(?:\\s+(?:changes|file|all))?$/i;
  const named = (element) => label.test((element.getAttribute("aria-label") || element.textContent || element.value || "").trim());
  const saveButton = () => document.querySelector("[data-promi-save]")
    || [...document.querySelectorAll("button, input[type=button], input[type=submit]")].find((element) => element.getClientRects().length > 0 && named(element));
  const save = () => {
    if (!window.dispatchEvent(new Event("promi:save-shortcut", { cancelable: true }))) return;
    const button = saveButton();
    if (button && !button.disabled && button.getAttribute("aria-disabled") !== "true") button.click();
  };
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    if (!event.repeat) save();
  });
  window.addEventListener("message", (event) => {
    if (event.source === window.parent && event.data && event.data.type === "promi:save-shortcut") save();
  });
})();</script>`;

/** Insert the helpers before the page's own scripts, after any doctype so the page keeps standards mode. */
export function withPageHelpers(html: string, capabilities: readonly PluginPageCapability[], channelNonce?: string): string {
  const helpers = [
    ...(capabilities.includes("scripts") ? [PLUGIN_PAGE_SAVE_SHORTCUT_HELPER] : []),
    ...(capabilities.includes("tools.call") ? [PLUGIN_PAGE_TOOLS_HELPER] : []),
    ...(capabilities.includes("channels") && channelNonce ? [pluginPageChannelsHelper(channelNonce)] : []),
  ].join("");
  if (!helpers) return html;
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html);
  if (!doctype) return `${helpers}${html}`;
  return `${doctype[0]}${helpers}${html.slice(doctype[0].length)}`;
}
