import { PROMI_APP_CONTRACT_VERSION } from "@promi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  addTrustedDirectory,
  authenticatedUrl,
  createHtmlPreview,
  createWebSocketTransportFactory,
  deleteSession,
  importPiSessions,
  onRefreshRequired,
  RefreshRequiredError,
  reorderPendingWork,
  editQueuedMessage,
  searchChats,
} from "./index.js";

const connection = {
  httpOrigin: "http://127.0.0.1:1234",
  serverId: "00000000-0000-4000-8000-000000000001",
  webSocketUrl: "ws://127.0.0.1:1234/pi",
  token: "secret",
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("@promi/client", () => {
  it("adds a timeout signal to core HTTP requests", async () => {
    const request = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", request);

    await deleteSession(connection, "chat-1");

    expect(request).toHaveBeenCalledOnce();
  });

  it("rejects a WebSocket handshake that never opens", async () => {
    vi.useFakeTimers();
    const factory = createWebSocketTransportFactory(
      connection,
      NeverOpenWebSocket as unknown as typeof WebSocket,
    );
    const pending = factory();
    const rejected = expect(pending).rejects.toThrow("connection timed out");

    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
  });

  it("profiles WebSocket receipt around protocol handling", async () => {
    const order: string[] = [];
    const onReceive = vi.fn(() => order.push("receive"));
    const onData = vi.fn(() => order.push("data"));
    const onHandled = vi.fn(() => order.push("handled"));
    const factory = createWebSocketTransportFactory(
      connection,
      OpenWebSocket as unknown as typeof WebSocket,
      onReceive,
      onHandled,
    );
    const transport = await factory();
    transport.receive(onData);
    const frame = { t: "ping", n: 1 };
    const payload = JSON.stringify(frame);

    OpenWebSocket.latest?.receive(payload);

    expect(order).toEqual(["receive", "data", "handled"]);
    expect(onReceive).toHaveBeenCalledWith(expect.objectContaining({ bytes: payload.length, data: payload }));
    expect(onHandled).toHaveBeenCalledWith(expect.objectContaining({ bytes: payload.length }));
    expect(onData).toHaveBeenCalledWith(frame);
    transport.close();
  });

  it("preserves existing URL parameters while authenticating", () => {
    expect(authenticatedUrl("http://127.0.0.1:1234/app?before=h-1", "secret")).toBe(
      `http://127.0.0.1:1234/app?before=h-1&token=secret&contract=${PROMI_APP_CONTRACT_VERSION}`,
    );
  });

  it("asks for a reload when the core refuses a change from another app contract", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(
      { error: "Promi was updated. Reload to continue.", code: "refresh_required", contract: 3 },
      { status: 409 },
    )));
    const seen: number[] = [];
    const unsubscribe = onRefreshRequired((contract) => seen.push(contract));
    try {
      const error = await deleteSession(connection, "chat-1").catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(RefreshRequiredError);
      expect((error as RefreshRequiredError).coreContract).toBe(3);
      expect(seen).toEqual([3]);
    } finally {
      unsubscribe();
    }
  });

  it("keeps ordinary conflicts as ordinary errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Chat is busy" }, { status: 409 })));
    const seen: number[] = [];
    const unsubscribe = onRefreshRequired((contract) => seen.push(contract));
    try {
      const error = await deleteSession(connection, "chat-1").catch((caught: unknown) => caught);
      expect(error).not.toBeInstanceOf(RefreshRequiredError);
      expect(seen).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("encodes and validates chat search results", async () => {
    const request = vi.fn(async (input: string | URL) => {
      expect(String(input)).toContain("query=launch+checklist");
      return Response.json({
        results: [{
          chatId: "chat-1",
          title: "Launch notes",
          snippet: "The launch checklist",
          archived: false,
          updatedAt: 2,
        }],
      });
    });
    vi.stubGlobal("fetch", request);

    await expect(searchChats(connection, "launch checklist")).resolves.toEqual([
      expect.objectContaining({ chatId: "chat-1" }),
    ]);
  });

  it("sends bounded compare-and-set edits and preserves conflicts without retrying", async () => {
    const request = vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toContain("/app/sessions/chat%2F1/queue/item%2F1?token=secret");
      expect(init?.method).toBe("PATCH");
      expect(JSON.parse(String(init?.body))).toEqual({ expectedText: "before", text: "after" });
      return Response.json({ error: "Message changed elsewhere" }, { status: 409 });
    });
    vi.stubGlobal("fetch", request);
    await expect(editQueuedMessage(connection, "chat/1", "item/1", { expectedText: "before", text: "after" }))
      .rejects.toMatchObject({ status: 409, message: "Message changed elsewhere" });
    expect(request).toHaveBeenCalledOnce();
    await expect(editQueuedMessage(connection, "chat/1", "item/1", { expectedText: "before", text: "x".repeat(60_001) })).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
  });

  it("sends the complete pending-work order", async () => {
    const request = vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toContain("/app/sessions/chat-1/queue/order?token=secret");
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toEqual({
        ids: ["00000000-0000-4000-8000-000000000002"],
      });
      return Response.json({ id: "chat-1" });
    });
    vi.stubGlobal("fetch", request);

    await reorderPendingWork(
      connection,
      "chat-1",
      ["00000000-0000-4000-8000-000000000002"],
    );
    expect(request).toHaveBeenCalledOnce();
  });

  it("creates an HTML preview without putting the app bearer in its URL", async () => {
    const request = vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toContain("/app/sessions/chat-1/html-previews?token=secret");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ html: "<script>ready()</script>" });
      return Response.json({
        path: "/app/sessions/chat-1/html-previews/abcdefghijklmnopqrstuvwxyzABCDEFGH123456789",
      });
    });
    vi.stubGlobal("fetch", request);

    const preview = await createHtmlPreview(
      connection,
      "chat-1",
      "<script>ready()</script>",
    );

    expect(preview).toBe(
      "http://127.0.0.1:1234/app/sessions/chat-1/html-previews/abcdefghijklmnopqrstuvwxyzABCDEFGH123456789",
    );
    expect(preview).not.toContain("secret");
  });

  it("imports normal Pi chats through the authenticated core endpoint", async () => {
    const request = vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toContain("/app/sessions/import/pi?token=secret");
      expect(init?.method).toBe("POST");
      return Response.json({ imported: 3, skipped: 1 });
    });
    vi.stubGlobal("fetch", request);

    await expect(importPiSessions(connection)).resolves.toEqual({
      imported: 3,
      skipped: 1,
    });
  });

  it("sends and validates a trusted directory access mode", async () => {
    const request = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        path: "/tmp/project",
        access: "read",
      });
      return Response.json({
        workspaceDirectory: "/tmp/workspace",
        trustedDirectories: [{ path: "/tmp/project", access: "read" }],
      });
    });
    vi.stubGlobal("fetch", request);

    await expect(
      addTrustedDirectory(connection, "/tmp/project", "read"),
    ).resolves.toEqual({
      workspaceDirectory: "/tmp/workspace",
      trustedDirectories: [{ path: "/tmp/project", access: "read" }],
    });
  });
});

class OpenWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static latest: OpenWebSocket | undefined;

  readonly url: string;
  binaryType = "blob";
  readyState = OpenWebSocket.CONNECTING;
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(url: string | URL) {
    this.url = String(url);
    OpenWebSocket.latest = this;
    queueMicrotask(() => {
      this.readyState = OpenWebSocket.OPEN;
      this.emit("open", new Event("open"));
    });
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const listeners = this.listeners.get(type) ?? new Set<(event: Event) => void>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(): void {}

  close(): void {
    this.readyState = OpenWebSocket.CLOSED;
    this.emit("close", new Event("close"));
  }

  receive(data: string): void {
    this.emit("message", new MessageEvent("message", { data }));
  }

  private emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

class NeverOpenWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  binaryType = "blob";
  readyState = NeverOpenWebSocket.CONNECTING;

  constructor(url: string | URL) {
    this.url = String(url);
  }

  addEventListener(): void {}

  removeEventListener(): void {}

  send(): void {}

  close(): void {
    this.readyState = NeverOpenWebSocket.CLOSED;
  }
}
