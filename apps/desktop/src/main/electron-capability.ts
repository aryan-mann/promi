import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { lstatSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute } from "node:path";

import { APP_NAME } from "@promi/config";
import { clipboard, Notification, shell, type BrowserWindow } from "electron";
import { z } from "zod";

const path = z.string().min(1).max(4096).refine(isAbsolute, "Expected an absolute path");
const requestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("get_desktop_context") }).strict(),
  z.object({ operation: z.literal("notify"), title: z.string().min(1).max(120), body: z.string().max(1000),
    /** The chat that sent it; clicking the notification opens that chat. */
    chatId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u).optional() }).strict(),
  z.object({ operation: z.literal("reveal"), path }).strict(),
  z.object({ operation: z.literal("open_path"), path }).strict(),
  z.object({ operation: z.literal("open_url"), url: z.string().max(4096) }).strict(),
  z.object({ operation: z.literal("clipboard_write"), text: z.string().max(200_000) }).strict(),
]);

/** Opening one of these can run code, so open_path refuses them even inside trusted folders. */
const RUNNABLE = new Set([
  ".app", ".command", ".sh", ".bash", ".zsh", ".fish", ".csh", ".tool", ".pkg", ".mpkg", ".dmg", ".terminal",
  ".workflow", ".action", ".scpt", ".scptd", ".applescript", ".jar", ".py", ".rb", ".pl", ".php", ".js", ".mjs", ".cjs",
  ".exe", ".bat", ".cmd", ".msi", ".ps1", ".vbs", ".prefpane", ".kext", ".plugin", ".bundle", ".webloc", ".inetloc",
  ".fileloc", ".url", ".desktop", ".docm", ".xlsm", ".pptm", ".dotm", ".xltm",
]);
/** The real target of an existing, non-link path; Promi's core already checked it is in a trusted folder. */
function existing(target: string): string {
  if (lstatSync(target).isSymbolicLink()) throw new Error("Links are not opened");
  return realpathSync(target);
}

/**
 * Narrow callback capability used by the optional Electron Pi extension.
 *
 * The core receives only a random loopback endpoint and can invoke this
 * allowlisted schema; it never gets Electron APIs or a generic IPC primitive.
 */
export class ElectronCapabilityServer {
  private readonly token = randomBytes(32).toString("base64url");
  private server: Server | undefined;
  private urlValue: string | undefined;

  constructor(private readonly getWindow: () => BrowserWindow | undefined) {}

  get url(): string {
    if (!this.urlValue) throw new Error("Electron capability server has not started");
    return this.urlValue;
  }

  get bearerToken(): string {
    return this.token;
  }

  async start(): Promise<void> {
    const server = createServer((request, response) => void this.handle(request, response));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address() as AddressInfo;
    this.urlValue = `http://127.0.0.1:${address.port}/invoke`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.urlValue = undefined;
    if (!server?.listening) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST" || request.url !== "/invoke" || !this.authorized(request)) {
      this.json(response, 404, { error: "not_found" });
      return;
    }
    try {
      const input = requestSchema.parse(JSON.parse(await readBody(request)));
      switch (input.operation) {
        case "get_desktop_context": {
          const window = this.getWindow();
          this.json(response, 200, {
            appName: APP_NAME,
            platform: process.platform,
            windowVisible: window?.isVisible() ?? false,
            windowFocused: window?.isFocused() ?? false,
          });
          return;
        }
        case "notify": {
          if (!Notification.isSupported()) throw new Error("Notifications are not supported here");
          const notification = new Notification({ title: input.title, body: input.body });
          const chatId = input.chatId;
          notification.on("click", () => {
            const window = this.getWindow(); if (!window) return;
            window.show(); window.focus();
            // The renderer listens for this window event and navigates; no new preload API.
            if (chatId) void window.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent("promi:open-chat", { detail: ${JSON.stringify(chatId)} }))`).catch(() => {});
          });
          notification.show();
          this.json(response, 200, { shown: true });
          return;
        }
        case "reveal":
          shell.showItemInFolder(existing(input.path));
          this.json(response, 200, { revealed: true });
          return;
        case "open_path": {
          const target = existing(input.path), stat = lstatSync(target);
          if (RUNNABLE.has(extname(target).toLowerCase()) || (stat.isFile() && (stat.mode & 0o111) !== 0)) throw new Error("This file could run code, so it is not opened");
          const failure = await shell.openPath(target);
          if (failure) throw new Error(failure);
          this.json(response, 200, { opened: true });
          return;
        }
        case "open_url": {
          const url = new URL(input.url);
          if (url.protocol !== "https:" || url.username || url.password) throw new Error("Only https links are opened");
          await shell.openExternal(url.href);
          this.json(response, 200, { opened: true });
          return;
        }
        case "clipboard_write":
          clipboard.writeText(input.text);
          this.json(response, 200, { copied: true });
          return;
      }
    } catch (error) {
      this.json(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private authorized(request: IncomingMessage): boolean {
    const supplied = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
    const left = Buffer.from(supplied);
    const right = Buffer.from(this.token);
    return left.length === right.length && timingSafeEqual(left, right);
  }

  private json(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > 262_144) {
        reject(new Error("Electron callback body is too large"));
        request.destroy();
      }
    });
    request.once("end", () => resolve(body));
    request.once("error", reject);
  });
}
