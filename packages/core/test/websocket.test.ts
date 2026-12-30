import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost, replicatedState, webSocketLink, type Link, type WebSocketLike } from "@earendil-works/chord";
import { Presentation, productConfigStateSchema, type PresentationSnapshot } from "@promi/protocol";
import { ChordStateMirror } from "../src/core/transport/chord-state.js";
import { MAX_DICTATION_BYTES, PROMI_APP_CONTRACT_VERSION, type AppInteractionResponse, type ChatUpdate, type CoreStateInvalidation } from "@promi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import NodeWebSocket from "ws";

import {
  createHtmlPreview,
  createReviewComment,
  createReviewReply,
  ChatClient,
  createWebSocketTransportFactory,
  exportReviewComments,
  deleteSessionFile as deleteCanvasItem,
  fetchChatDetails,
  fetchCompactionSummary,
  fetchCoreStateSection,
  fetchSessionFileDownload,
  fetchSessionFileImage,
  fetchSessionTrajectory,
  fetchTranscriptImage,
  fetchUserInfo,
  getReviewComparison,
  getReviewFileDiff,
  getReviewPullRequest,
  listCommandCompletions,
  listReviewComments,
  markSessionTemporary,
  markSessionUnread,
  resetChatDisplayModes,
  markSessionViewed,
  renameSessionFile as renameCanvasItem,
  resolveSessionFile,
  selectModelProvider,
  sendReviewComments,
  subscribeCoreState,
  setProjectSnoozedTill,
  updateReviewCommentStatuses,
  updateSkill,
  updateUserInfo,
  uploadChatFile,
  authenticatedUrl,
  fetchMessageUiRegistry,
  submitMessageUiAnswer,
  listComposerActions,
  listComposerSendApprovals,
  runComposerAction,
  setComposerSendAllowed,
  listSpeechOutputs,
  synthesizeSpeech,
  setVoiceMode,
  } from "@promi/client";

import { AppError } from "../src/core/transport/errors.js";
import {
  PromiWebSocketListener,
  boundedWebSocket, MAX_PENDING_BYTES, MAX_INCOMING_FRAME_BYTES,
  type WebSocketListenerOptions,
} from "../src/core/transport/websocket-listener.js";

const SERVER_ID = "00000000-0000-4000-8000-000000000001";
const TOKEN = "test-token-that-is-deliberately-long-enough";
const TAG_ID = "00000000-0000-4000-8000-000000000001";
const FILESYSTEM = {
  workspaceDirectory: "/tmp/test-profile/.agents/workspace",
  trustedDirectories: [],
};
const CONFIG = {
  value: {
    sandbox: { enabled: true, passGithubToken: false },
    plugins: { overrides: {}, configurations: {} },
  },
  availability: { githubToken: false },
};

const idleState: WebSocketListenerOptions["appState"] = {
  snapshotSection: () => { throw new Error("Unexpected state request"); },
  revisionSnapshot: () => ({ bootstrap: 1, chats: 1, settings: 1, models: 1, activity: 1, automations: 1 }),
  subscribe: () => () => {},
};

describe("PromiWebSocketListener", () => {
  const close: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(close.splice(0).map((dispose) => dispose()));
  });

  async function httpListener(service: Partial<WebSocketListenerOptions["service"]>) {
    const listener = new PromiWebSocketListener({
      token: TOKEN, appState: idleState, interactions: { respond: () => {} }, service: serviceStub(service),
    });
    await listener.start();
    close.push(() => listener.close());
    return listener;
  }

  async function wireListener(uploads?: WebSocketListenerOptions["uploads"], service = serviceStub()) {
    const listener = new PromiWebSocketListener({ token: TOKEN, uploads,
      appState: idleState,
      interactions: { respond: () => {} }, service });
    const host = createHost({ name: "server", self: {} });
    const mirror = new ChordStateMirror(replicatedState<PresentationSnapshot>({ serverId: SERVER_ID, revision: 0, attachment: null }), (error) => { throw error; });
    host.serve(Presentation, () => ({ variant: "default", state: mirror, list: async () => [],
      create: async () => { throw new Error("Not configured in transport unit"); },
      attach: async () => { throw new Error("Not configured in transport unit"); }, detach: async () => {} }));
    const retired = vi.fn(async () => {});
    const accepted = vi.fn((link: Link) => {
      host.accept(link, { principal: {}, kind: "client" });
      return { close: async () => { link.close(); await retired(); } };
    });
    await listener.start(accepted);
    close.push(async () => { await listener.close(); await host.close(); mirror.close(); });
    const connection = { httpOrigin: listener.httpOrigin(), webSocketUrl: listener.address!, serverId: SERVER_ID, token: TOKEN };
    return { listener, connection, accepted, retired };
  }

  it("authenticates and bounds raw uploads before sending exact binary data to the chat owner", async () => {
    const save = vi.fn(async (_id: string, name: string, bytes: Buffer) => ({ name, path: `/profile/uploads/2026-12-06/${name}`, size: bytes.length }));
    const { connection } = await wireListener({ assertChat: id => { if (id !== "chat 1") throw new Error("No chat"); }, save });
    const bytes = Uint8Array.of(0, 255, 13, 10);
    const file = new File([bytes], "tést.csv");
    await expect(uploadChatFile(connection, "chat 1", file)).resolves.toMatchObject({ name: "tést.csv", size: 4 });
    expect(save).toHaveBeenCalledWith("chat 1", "tést.csv", Buffer.from(bytes));
    expect(await uploadChatFile(connection, "chat 1", new File([], "empty.csv"))).toMatchObject({ size: 0 });
    const route = `${connection.httpOrigin}/app/sessions/chat%201/uploads`;
    const headers = { "Content-Type": "application/octet-stream", "X-Promi-Upload-Name": "x" };
    expect((await fetch(route, { method: "POST", headers, body: "x" })).status).toBe(401);
    await expect(uploadChatFile(connection, "not-a-chat", file)).rejects.toThrow("Could not save");
    await expect(uploadChatFile(connection, "chat 1", new File([new Uint8Array(20 * 1024 * 1024 + 1)], "large.csv"))).rejects.toThrow("20 MB");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("lists composer actions, runs one with JSON input, and manages send access, with plain errors", async () => {
    const dictate = { plugin: "voice-mode", pluginName: "Voice mode", id: "dictate", label: "Dictate", icon: "mic", input: "audio" as const, result: "insert" as const, languages: ["en"], sendAllowed: false };
    const run = vi.fn(async (sessionId: string, _plugin: string, _id: string, request: { input: { kind: string } }) => {
      if (request.input.kind !== "audio") throw new AppError("invalid_request", "Dictate expects a audio, not a none.");
      if (sessionId === "offline") throw new Error("Couldn't reach the dictation provider.");
      return { status: "done" as const, text: "heard it", result: "insert" as const };
    });
    const allow = vi.fn((plugin: string) => { if (plugin !== "voice-mode") throw new AppError("not_found", "That plugin has no composer action that sends messages"); });
    const revoke = vi.fn();
    const listener = new PromiWebSocketListener({ token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub({
        listComposerActions: () => ({ actions: [dictate] }),
        runComposerAction: run,
        composerSendApprovals: () => ({ approvals: [{ plugin: "voice-mode", approvedAt: "2026-10-23T00:00:00.000Z" }] }),
        allowComposerSend: allow,
        revokeComposerSend: revoke,
      }) });
    await listener.start();
    close.push(() => listener.close());
    const connection = { httpOrigin: listener.httpOrigin(), webSocketUrl: listener.address!, serverId: SERVER_ID, token: TOKEN };

    expect(await listComposerActions(connection)).toEqual([dictate]);
    const draft = { text: "", selectionStart: 0, selectionEnd: 0 };
    const audio = { draft, input: { kind: "audio" as const, data: Buffer.from("RIFF").toString("base64") } };
    expect(await runComposerAction(connection, "chat 1", dictate, audio)).toEqual({ status: "done", text: "heard it", result: "insert" });
    expect(run).toHaveBeenCalledWith("chat 1", "voice-mode", "dictate", audio, expect.any(AbortSignal));
    await expect(runComposerAction(connection, "chat", dictate, { draft, input: { kind: "none" } })).rejects.toMatchObject({ status: 400, message: "Dictate expects a audio, not a none." });
    await expect(runComposerAction(connection, "offline", dictate, audio)).rejects.toMatchObject({ status: 502, message: "Couldn't reach the dictation provider." });
    const malformed = await fetch(authenticatedUrl(`${connection.httpOrigin}/app/sessions/chat/composer-actions/voice-mode/dictate`, TOKEN), { method: "POST", body: "{\"draft\":1}" });
    expect(malformed.status).toBe(400);
    const tooLong = await fetch(authenticatedUrl(`${connection.httpOrigin}/app/sessions/chat/composer-actions/voice-mode/dictate`, TOKEN), {
      method: "POST", body: JSON.stringify({ draft, input: { kind: "audio", data: "A".repeat(Math.ceil((MAX_DICTATION_BYTES * 4) / 3) + 8) } }),
    });
    expect([tooLong.status, await tooLong.json()]).toEqual([400, { error: "Recordings can be up to 5 minutes long." }]);
    const unauthenticated = await fetch(`${connection.httpOrigin}/app/sessions/chat/composer-actions/voice-mode/dictate`, { method: "POST", body: JSON.stringify(audio) });
    expect(unauthenticated.status).toBe(401);

    expect(await listComposerSendApprovals(connection)).toEqual([{ plugin: "voice-mode", approvedAt: "2026-10-23T00:00:00.000Z" }]);
    await setComposerSendAllowed(connection, "voice-mode", true);
    await setComposerSendAllowed(connection, "voice-mode", false);
    // Browser clients read these from another origin, so even the empty answer carries CORS.
    const granted = await fetch(authenticatedUrl(`${connection.httpOrigin}/app/plugins/composer-send-approvals/voice-mode`, TOKEN), { method: "POST" });
    expect([granted.status, granted.headers.get("access-control-allow-origin")]).toEqual([204, "*"]);
    expect(allow).toHaveBeenCalledWith("voice-mode");
    expect(revoke).toHaveBeenCalledWith("voice-mode");
    await expect(setComposerSendAllowed(connection, "other", true)).rejects.toThrow("That plugin has no composer action that sends messages");
  });

  it("records voice mode turning on and off for a chat", async () => {
    const setVoiceModeStub = vi.fn((sessionId: string) => {
      if (sessionId === "gone") throw new AppError("not_found", "That chat no longer exists");
    });
    const listener = new PromiWebSocketListener({ token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub({ setVoiceMode: setVoiceModeStub }) });
    await listener.start();
    close.push(() => listener.close());
    const connection = { httpOrigin: listener.httpOrigin(), webSocketUrl: listener.address!, serverId: SERVER_ID, token: TOKEN };

    await setVoiceMode(connection, "chat 1", true);
    await setVoiceMode(connection, "chat 1", false, { keepalive: true });
    expect(setVoiceModeStub.mock.calls).toEqual([["chat 1", true], ["chat 1", false]]);
    await expect(setVoiceMode(connection, "gone", true)).rejects.toMatchObject({ status: 404 });
    const malformed = await fetch(authenticatedUrl(`${connection.httpOrigin}/app/sessions/chat/voice-mode`, TOKEN), { method: "POST", body: "{\"on\":\"yes\"}" });
    expect(malformed.status).toBe(400);
    const unauthenticated = await fetch(`${connection.httpOrigin}/app/sessions/chat/voice-mode`, { method: "POST", body: "{\"on\":true}" });
    expect(unauthenticated.status).toBe(401);
  });

  it("lists voices and returns one sentence's WAV, stopping the tool when the client gives up", async () => {
    const kokoro = { plugin: "kokoro-voice", pluginName: "Kokoro voice", id: "kokoro", label: "Kokoro" };
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(60)]);
    let abandoned: AbortSignal | undefined;
    const speak = vi.fn(async (sessionId: string, plugin: string, _id: string, request: { text: string }, signal: AbortSignal) => {
      if (plugin !== "kokoro-voice") throw new AppError("not_found", "That voice is no longer available. Its plugin may be off.");
      if (sessionId === "closed") throw new AppError("invalid_request", "Open this chat again to use Kokoro");
      if (request.text === "hang") {
        abandoned = signal;
        return await new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      if (request.text === "") return {};
      if (request.text === "crash") throw new Error("Kokoro stopped (exit 1)");
      return { wav };
    });
    const listener = new PromiWebSocketListener({ token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub({ listSpeechOutputs: () => ({ outputs: [kokoro] }), speak }) });
    await listener.start();
    close.push(() => listener.close());
    const connection = { httpOrigin: listener.httpOrigin(), webSocketUrl: listener.address!, serverId: SERVER_ID, token: TOKEN };

    expect(await listSpeechOutputs(connection)).toEqual([kokoro]);
    const spoken = await synthesizeSpeech(connection, "chat 1", kokoro, "Hello there.");
    expect(Buffer.from(spoken.audio!)).toEqual(wav);
    expect(spoken.serverMs).toEqual(expect.any(Number));
    expect(speak).toHaveBeenCalledWith("chat 1", "kokoro-voice", "kokoro", { text: "Hello there." }, expect.any(AbortSignal));
    expect((await synthesizeSpeech(connection, "chat 1", kokoro, "")).audio).toBeUndefined();
    await expect(synthesizeSpeech(connection, "chat", { plugin: "gone", id: "kokoro" }, "Hi.")).rejects.toMatchObject({ status: 404 });
    await expect(synthesizeSpeech(connection, "closed", kokoro, "Hi.")).rejects.toMatchObject({ status: 400, message: "Open this chat again to use Kokoro" });
    await expect(synthesizeSpeech(connection, "chat", kokoro, "crash")).rejects.toMatchObject({ status: 502, message: "Kokoro stopped (exit 1)" });
    await expect(synthesizeSpeech(connection, "chat", kokoro, "x".repeat(1001))).rejects.toMatchObject({ status: 400, message: "Voice mode says at most 1000 characters at a time." });
    const unauthenticated = await fetch(`${connection.httpOrigin}/app/sessions/chat/speech/kokoro-voice/kokoro`, { method: "POST", body: "{\"text\":\"Hi.\"}" });
    expect(unauthenticated.status).toBe(401);

    // An interrupt drops queued sentences; the tool for one in progress is stopped too.
    const controller = new AbortController();
    const pending = synthesizeSpeech(connection, "chat", kokoro, "hang", controller.signal);
    await vi.waitFor(() => expect(abandoned).toBeDefined());
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(abandoned?.aborted).toBe(true));
  });

  it("hydrates the actual Chord presentation and rejects a stale server identity", async () => {
    const { connection, retired } = await wireListener();
    const client = await ChatClient.connect({ serverId: SERVER_ID, transport: createWebSocketTransportFactory(connection) });
    expect(await client.listSessions()).toEqual([]);
    await client.dispose();
    await vi.waitFor(() => expect(retired).toHaveBeenCalledTimes(1));
    await expect(ChatClient.connect({ serverId: "00000000-0000-4000-8000-000000000002",
      transport: createWebSocketTransportFactory(connection) })).rejects.toThrow("server changed");
    await vi.waitFor(() => expect(retired).toHaveBeenCalledTimes(2));
  });

  it("checks bearer and origin before accepting a Chord connection", async () => {
    const { listener, accepted } = await wireListener();
    for (const options of [
      { headers: { Authorization: "Bearer wrong", Origin: "http://localhost:5173" } },
      { headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://untrusted.example" } },
    ]) {
      const status = await new Promise<number>((resolve, reject) => {
        const socket = new NodeWebSocket(listener.address!, options);
        socket.on("error", () => {});
        socket.once("unexpected-response", (_request, response) => { response.resume(); socket.terminate(); resolve(response.statusCode ?? 0); });
        socket.once("open", () => { socket.terminate(); reject(new Error("Unexpected upgrade")); });
      });
      expect(status).toBe(401);
    }
    expect(accepted).not.toHaveBeenCalled();
    const socket = new NodeWebSocket(listener.address!, { headers: { Authorization: `Bearer ${TOKEN}` } });
    socket.on("error", () => {});
    await new Promise<void>((resolve) => socket.once("open", resolve));
    expect(accepted).toHaveBeenCalledTimes(1);
    socket.terminate();
  });

  it.each(["text", "binary", "oversized"] as const)("rejects %s packed or oversized input and retires the connection", async (mode) => {
    const { listener, retired } = await wireListener();
    const socket = new NodeWebSocket(`${listener.address}?token=${TOKEN}`);
    socket.on("error", () => {});
    await new Promise<void>((resolve) => socket.once("open", resolve));
    const closed = new Promise<number>((resolve) => socket.once("close", resolve));
    const packed = deflateRawSync(JSON.stringify({ text: "bounded" }));
    if (mode === "text") socket.send(JSON.stringify({ t: "call", id: "x", hold: "x", member: "submit", z: ["args", packed.toString("base64")] }));
    else if (mode === "binary") {
      const head = Buffer.from(JSON.stringify({ t: "call", id: "x", hold: "x", member: "submit", z: "args" }));
      const size = Buffer.alloc(4); size.writeUInt32BE(head.length);
      socket.send(Buffer.concat([size, head, packed]));
    } else socket.send("x".repeat(MAX_INCOMING_FRAME_BYTES + 1));
    await closed;
    await vi.waitFor(() => expect(retired).toHaveBeenCalledTimes(1));
  });

  it("checks the encoded UTF-8 frame limit before submission and reports byte sizes", () => {
    const frame = { t: "bye" as const, reason: "🐚é" };
    const bytes = Buffer.byteLength(JSON.stringify(frame), "utf8");
    const send = vi.fn();
    const socket: WebSocketLike = {
      readyState: NodeWebSocket.OPEN, send, close: vi.fn(), addEventListener: () => {},
    };
    const bounded = webSocketLink(socket, { maxOutgoingFrameBytes: bytes - 1 });
    expect(() => bounded.send(frame)).toThrow("Unable to encode Chord frame");
    expect(send).not.toHaveBeenCalled();
    expect(bounded.closed).toBe(false);
    expect(webSocketLink(socket, { maxOutgoingFrameBytes: bytes }).send(frame)).toBe(bytes);
    expect(send).toHaveBeenCalledWith(JSON.stringify(frame));
    expect(webSocketLink(socket).send(frame)).toBe(bytes);
    expect(socket.close).not.toHaveBeenCalled();
  });

  it("applies the outgoing limit to packed binary bytes rather than the inflated payload", () => {
    const frame = { t: "result" as const, id: 1, value: { text: "x".repeat(128 * 1024) } };
    const messages: Array<string | Uint8Array> = [];
    const socket: WebSocketLike = {
      readyState: NodeWebSocket.OPEN, send: (data) => { messages.push(data); },
      close: vi.fn(), addEventListener: () => {},
    };
    const bytes = webSocketLink(socket, { compress: true }).send(frame);
    const packed = messages[0];
    expect(packed).toBeInstanceOf(Uint8Array);
    if (!(packed instanceof Uint8Array)) throw new Error("Expected packed binary frame");
    expect(bytes).toBe(packed.byteLength);
    expect(packed.byteLength).toBeLessThan(128 * 1024);
    const exact = webSocketLink(socket, { compress: true, maxOutgoingFrameBytes: packed.byteLength });
    expect(exact.send(frame)).toBe(packed.byteLength);
    const small = webSocketLink(socket, { compress: true, maxOutgoingFrameBytes: packed.byteLength - 1 });
    expect(() => small.send(frame)).toThrow("Unable to encode Chord frame");
    expect(messages).toHaveLength(2);
    expect(small.closed).toBe(false);
  });

  it("rejects oversized frames before queuing on a connecting socket", () => {
    const send = vi.fn();
    const socket: WebSocketLike = {
      readyState: NodeWebSocket.CONNECTING, send, close: vi.fn(), addEventListener: () => {},
    };
    const link = webSocketLink(socket, { maxOutgoingFrameBytes: 32 });
    expect(() => link.send({ t: "bye", reason: "x".repeat(64) })).toThrow("Unable to encode Chord frame");
    expect(send).not.toHaveBeenCalled();
    expect(link.closed).toBe(false);
  });

  it("fences transport backpressure by UTF-8 bytes plus buffered bytes independently of frame encoding", () => {
    const send = vi.fn(); const terminate = vi.fn();
    const socket: WebSocketLike & { bufferedAmount: number; terminate(): void } = {
      readyState: NodeWebSocket.OPEN, bufferedAmount: MAX_PENDING_BYTES - 2,
      send, terminate, close: () => {}, addEventListener: () => {},
    };
    const bounded = boundedWebSocket(socket);
    bounded.send("é");
    expect(send).toHaveBeenCalledWith("é");
    bounded.send("éa");
    expect(send).toHaveBeenCalledTimes(1);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it("awaits accepted connection cleanup once during listener shutdown", async () => {
    const { listener, connection, retired } = await wireListener();
    const client = await ChatClient.connect({ serverId: SERVER_ID, transport: createWebSocketTransportFactory(connection) });
    let release!: () => void;
    const cleanup = new Promise<void>((resolve) => { release = resolve; });
    retired.mockImplementationOnce(async () => { await cleanup; });
    let finished = false;
    const closing = listener.close().then(() => { finished = true; });
    const again = listener.close();
    await vi.waitFor(() => expect(retired).toHaveBeenCalledTimes(1));
    expect(finished).toBe(false);
    release();
    await Promise.all([closing, again]);
    expect(retired).toHaveBeenCalledTimes(1);
    await client.dispose();
  });

  it("serves revisioned state sections and pushes Socket.IO updates", async () => {
    let publish: ((event: CoreStateInvalidation) => void) | undefined;
    let revisions = {
      bootstrap: 3,
      chats: 4,
      settings: 5,
      models: 6,
      activity: 7,
      automations: 8,
    };
    const listener = new PromiWebSocketListener({
      token: TOKEN,
      appState: {
        snapshotSection: section => {
          if (section !== "models") throw new Error("Unexpected section");
          return { section, revision: revisions[section], state: { modelProviders: [] } };
        },
        revisionSnapshot: () => revisions,
        subscribe: (subscriber) => {
          publish = subscriber;
          return () => {
            publish = undefined;
          };
        },
      },
      interactions: { respond: () => {} },
      service: serviceStub(),
      stateSyncIntervalMs: 25,
    });
    await listener.start();
    close.push(() => listener.close());
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    const models = await fetchCoreStateSection(connection, "models");
    expect(models).toEqual({
      section: "models",
      revision: revisions.models,
      state: { modelProviders: [] },
    });
    const legacyEvents = await fetch(`${connection.httpOrigin}/app/events?token=${TOKEN}`);
    expect(legacyEvents.status).toBe(404);

    let resolveRecoveredSync: ((revision: number) => void) | undefined;
    const recoveredSync = new Promise<number>((resolve) => {
      resolveRecoveredSync = resolve;
    });
    let published = false;
    const update = new Promise<number>((resolve, reject) => {
      const unsubscribe = subscribeCoreState(connection, {
        onInvalidate: (event) => {
          if (event.section === "activity") resolve(event.revision);
        },
        onSync: (currentRevisions) => {
          if (currentRevisions.models === 9) {
            resolveRecoveredSync?.(currentRevisions.models);
          }
          if (published) return;
          expect(currentRevisions.models).toBe(6);
          published = true;
          publish?.({ section: "activity", revision: 8 });
        },
        onDisconnect: reject,
        onError: reject,
      });
      close.push(async () => unsubscribe());
    });
    await expect(update).resolves.toBe(8);
    revisions = { ...revisions, models: 9 };
    await expect(recoveredSync).resolves.toBe(9);

    const unauthorized = new Promise<string>((resolve) => {
      const unsubscribe = subscribeCoreState(
        { ...connection, token: "wrong-token-that-is-also-long-enough" },
        {
          onInvalidate: () => {},
          onSync: () => {},
          onDisconnect: (error) => resolve(error.message),
        },
      );
      close.push(async () => unsubscribe());
    });
    await expect(unauthorized).resolves.toContain("unauthorized");

    // App contract: announced on connection; changes from another contract version are refused
    // with a reload outcome, while reads and clients from before contracts keep working.
    const announced = new Promise<number>((resolve, reject) => {
      const unsubscribe = subscribeCoreState(connection, { onInvalidate: () => {}, onSync: () => {}, onContract: resolve, onError: reject });
      close.push(async () => unsubscribe());
    });
    await expect(announced).resolves.toBe(PROMI_APP_CONTRACT_VERSION);
    const stale = await fetch(`${connection.httpOrigin}/app/reload?token=${TOKEN}&contract=${PROMI_APP_CONTRACT_VERSION + 1}`, { method: "POST" });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "Promi was updated. Reload to continue.", code: "refresh_required", contract: PROMI_APP_CONTRACT_VERSION });
    const staleRead = await fetch(`${connection.httpOrigin}/app/state/models?token=${TOKEN}&contract=${PROMI_APP_CONTRACT_VERSION + 1}`);
    expect(staleRead.status).toBe(200);
    const current = await fetch(authenticatedUrl(`${connection.httpOrigin}/app/reload`, TOKEN), { method: "POST" });
    expect(current.status).toBe(200);
    const unversioned = await fetch(`${connection.httpOrigin}/app/reload?token=${TOKEN}`, { method: "POST" });
    expect(unversioned.status).toBe(200);
  });

  it("rejects a connection without the launch token", async () => {
    const listener = new PromiWebSocketListener({
      token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub(),
    });
    const accepted = vi.fn(() => ({ close: async () => {} }));
    await listener.start(accepted);
    close.push(() => listener.close());

    await expect(
      ChatClient.connect({
        serverId: SERVER_ID,
        transport: createWebSocketTransportFactory(
          {
            httpOrigin: listener.httpOrigin(),
            serverId: "00000000-0000-4000-8000-000000000001",
            webSocketUrl: listener.address as string,
            token: "wrong-token-that-is-also-long-enough",
          },
          WebSocket,
        ),
      }),
    ).rejects.toThrow();
    expect(accepted).not.toHaveBeenCalled();
  });

  it("serves the native UI registry and validates authenticated reply submissions", async () => {
    const submit = vi.fn(async () => ({ status: "submitted" as const, answerId: "a".repeat(64) }));
    const listener = new PromiWebSocketListener({ token: TOKEN, appState: idleState, interactions: { respond: () => {} }, service: serviceStub({
      messageUiRegistry: () => ({ revision: "registry-one", components: [] }),
      submitMessageUiAnswer: submit,
    }) });
    await listener.start();
    close.push(() => listener.close());
    const connection = { httpOrigin: listener.httpOrigin(), serverId: SERVER_ID, webSocketUrl: listener.address as string, token: TOKEN };
    expect(await fetchMessageUiRegistry(connection)).toEqual({ revision: "registry-one", components: [] });
    const answer = { messageId: "m-1", uiId: "reply", registryRevision: "registry-one", values: { name: "Ari" } };
    expect(await submitMessageUiAnswer(connection, "chat-1", answer)).toEqual({ status: "submitted", answerId: "a".repeat(64) });
    expect(submit).toHaveBeenCalledWith("chat-1", answer);
    const endpoint = `${connection.httpOrigin}/app/sessions/chat-1/message-ui/answers`;
    expect((await fetch(endpoint, { method: "POST", body: JSON.stringify(answer) })).status).toBe(401);
    for (const invalid of [{ ...answer, script: "run" }, { ...answer, values: { name: 42 } }, { ...answer, values: { name: "x".repeat(10_001) } }]) {
      expect((await fetch(authenticatedUrl(endpoint, TOKEN), { method: "POST", body: JSON.stringify(invalid) })).status).toBe(409);
    }
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("validates and forwards interaction responses over authenticated HTTP", async () => {
    const interactionId = "6ac8ab25-2d86-47d5-b69d-0c6008bd331e";
    let received: AppInteractionResponse | undefined;
    const listener = new PromiWebSocketListener({
      token: TOKEN,
      appState: idleState,
      interactions: { respond: (response) => (received = response) },
      service: serviceStub(),
    });
    await listener.start();
    close.push(() => listener.close());

    const response = await fetch(
      `${listener.httpOrigin()}/app/interactions/${interactionId}/respond?token=${encodeURIComponent(TOKEN)}`,
      {
        method: "POST",
        body: JSON.stringify({
          kind: "select",
          interactionId,
          value: "Analysis",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(received).toEqual({
      kind: "select",
      interactionId,
      value: "Analysis",
    });
  });

  it("validates chat metadata and project ordering over authenticated HTTP", async () => {
    let received: { id: string; update: ChatUpdate } | undefined;
    let movedProjectId: string | undefined;
    const listener = await httpListener({
      updateChat: (id, update) => {
        received = { id, update };
      },
      moveProjectUp: (id) => {
        movedProjectId = id;
        return {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Planning",
          directory: "/tmp/planning",
          coordinatorChatId: "coordinator",
          createdAt: 1,
          updatedAt: 2,
          position: 0,
          archived: false,
        };
      },
    });

    const url = `${listener.httpOrigin()}/app/sessions/chat-1?token=${encodeURIComponent(TOKEN)}`;
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "PATCH",
      },
    });
    const response = await fetch(url, {
      method: "PATCH",
      body: JSON.stringify({
        title: "Renamed",
        archived: true,
        pinned: true,
        snoozedTill: 1_800_000_000_000,
      }),
    });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("PATCH");
    expect(response.status).toBe(200);
    expect(received).toEqual({
      id: "chat-1",
      update: {
        title: "Renamed",
        archived: true,
        pinned: true,
        snoozedTill: 1_800_000_000_000,
      },
    });

    const moveResponse = await fetch(
      `${listener.httpOrigin()}/app/projects/00000000-0000-4000-8000-000000000001/move-up?token=${encodeURIComponent(TOKEN)}`,
      { method: "POST" },
    );
    expect(moveResponse.status).toBe(200);
    expect(movedProjectId).toBe("00000000-0000-4000-8000-000000000001");
    expect(await moveResponse.json()).toMatchObject({ name: "Planning", position: 0 });
  });

  it("validates, authorizes and forwards project-only snooze writes and clears through HTTP/client", async () => {
    const project = { id: "00000000-0000-4000-8000-000000000001", name: "Work", directory: "/tmp/work",
      coordinatorChatId: "coordinator", createdAt: 1, updatedAt: 2, archived: false };
    const write = vi.fn((id: string, snoozedTill: number | null) => {
      if (id !== project.id) throw new AppError("not_found", "Project not found");
      return { ...project, ...(snoozedTill === null ? {} : { snoozedTill }) };
    });
    const listener = new PromiWebSocketListener({ token: TOKEN,
      appState: idleState, interactions: { respond: () => {} },
      service: serviceStub({ setProjectSnoozedTill: write }) });
    await listener.start();
    close.push(() => listener.close());
    const url = `${listener.httpOrigin()}/app/projects/${project.id}/snooze`;
    expect((await fetch(url, { method: "PATCH", body: JSON.stringify({ snoozedTill: 1_800_000_000_000 }) })).status).toBe(401);
    expect(write).not.toHaveBeenCalled();
    for (const body of [{}, { snoozedTill: "tomorrow" }, { snoozedTill: 1.5 }, { snoozedTill: null, pinned: false }, { snoozedTill: true }]) {
      expect((await fetch(`${url}?token=${encodeURIComponent(TOKEN)}`, { method: "PATCH", body: JSON.stringify(body) })).status).toBe(400);
    }
    expect(write).not.toHaveBeenCalled();
    const connection = { httpOrigin: listener.httpOrigin(), webSocketUrl: listener.address as string, serverId: SERVER_ID, token: TOKEN };
    expect(await setProjectSnoozedTill(connection, project.id, 1_800_000_000_000)).toEqual({ ...project, snoozedTill: 1_800_000_000_000 });
    expect(write).toHaveBeenLastCalledWith(project.id, 1_800_000_000_000);
    expect(await setProjectSnoozedTill(connection, project.id, null)).toEqual(project);
    expect(write).toHaveBeenLastCalledWith(project.id, null);
    await expect(setProjectSnoozedTill(connection, "missing", null)).rejects.toThrow("Project not found");
    expect((await fetch(`${listener.httpOrigin()}/app/projects/missing/snooze?token=${encodeURIComponent(TOKEN)}`,
      { method: "PATCH", body: JSON.stringify({ snoozedTill: null }) })).status).toBe(404);
  });

  it("resolves, renames, and deletes canvas items over authenticated HTTP", async () => {
    const renamed = vi.fn((_id: string, path: string, name: string) => ({
      name,
      path: path.replace(/[^/]+$/, name),
      kind: "file" as const,
      size: 5,
    }));
    const resolved = vi.fn((_id: string, path: string) => ({
      name: "project",
      path,
      kind: "directory" as const,
    }));
    const deleted = vi.fn();
    const listener = await httpListener({
      renameSessionFile: renamed,
      resolveSessionFile: resolved,
      deleteSessionFile: deleted,
    });
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    await expect(resolveSessionFile(
      connection,
      "chat-1",
      "/tmp/workspace/project",
    )).resolves.toEqual({
      name: "project",
      path: "/tmp/workspace/project",
      kind: "directory",
    });
    await expect(renameCanvasItem(
      connection,
      "chat-1",
      "/tmp/workspace/old.txt",
      "new.txt",
    )).resolves.toMatchObject({ name: "new.txt", path: "/tmp/workspace/new.txt" });
    await deleteCanvasItem(connection, "chat-1", "/tmp/workspace/new.txt");

    expect(resolved).toHaveBeenCalledWith("chat-1", "/tmp/workspace/project");
    expect(renamed).toHaveBeenCalledWith("chat-1", "/tmp/workspace/old.txt", "new.txt");
    expect(deleted).toHaveBeenCalledWith("chat-1", "/tmp/workspace/new.txt");
  });

  it("serves trusted canvas images and file downloads over authenticated HTTP", async () => {
    const directory = mkdtempSync(join(tmpdir(), "promi-canvas-files-"));
    const imagePath = join(directory, "photo.jpg");
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00]);
    const downloadPath = join(directory, "archive.bin");
    const downloadBytes = Buffer.from([0x00, 0x01, 0x02, 0xff]);
    writeFileSync(imagePath, imageBytes);
    writeFileSync(downloadPath, downloadBytes);
    const resolveSessionFileImage = vi.fn(() => ({
      path: imagePath,
      contentType: "image/jpeg" as const,
      size: imageBytes.byteLength,
    }));
    const resolveSessionFile = vi.fn(() => ({
      name: "archive.bin",
      path: downloadPath,
      kind: "file" as const,
      size: downloadBytes.byteLength,
    }));
    const listener = new PromiWebSocketListener({
      token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub({ resolveSessionFile, resolveSessionFileImage }),
    });
    await listener.start();
    close.push(async () => {
      await listener.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    const image = await fetchSessionFileImage(connection, "chat-1", imagePath);
    const download = await fetchSessionFileDownload(connection, "chat-1", downloadPath);

    expect(image.type).toBe("image/jpeg");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(imageBytes);
    expect(download.type).toBe("application/octet-stream");
    expect(Buffer.from(await download.arrayBuffer())).toEqual(downloadBytes);
    expect(resolveSessionFileImage).toHaveBeenCalledWith("chat-1", imagePath);
    expect(resolveSessionFile).toHaveBeenCalledWith("chat-1", downloadPath);
  });

  it("serves single-use HTML previews with isolated inline scripts and no external dependencies", async () => {
    const listener = new PromiWebSocketListener({
      token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub(),
    });
    await listener.start();
    close.push(() => listener.close());
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };
    const html = "<!doctype html><script>document.body.dataset.ready = 'yes'</script>";

    const unauthorized = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/html-previews`,
      { method: "POST", body: JSON.stringify({ html }) },
    );
    expect(unauthorized.status).toBe(401);

    const previewUrl = await createHtmlPreview(connection, "chat-1", html);
    expect(previewUrl).not.toContain(TOKEN);
    const preview = await fetch(previewUrl);

    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(preview.headers.get("cache-control")).toBe("no-store");
    expect(preview.headers.get("referrer-policy")).toBe("no-referrer");
    expect(preview.headers.get("x-content-type-options")).toBe("nosniff");
    expect(preview.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
      + "img-src data:; font-src data:; media-src data:; connect-src 'none'; "
      + "worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; "
      + "manifest-src 'none'; form-action 'none'; base-uri 'none'",
    );
    expect(preview.headers.get("permissions-policy")).toContain("camera=()");
    await expect(preview.text()).resolves.toBe(html);

    const reused = await fetch(previewUrl);
    expect(reused.status).toBe(404);

    // A self-contained report with a large inline payload must arrive whole, script included.
    const payload = JSON.stringify(Array.from({ length: 20_000 }, (_, index) => ({ index, label: `row ${index} ${"é".repeat(20)}` })));
    const report = `<!doctype html><script>const data = ${payload}; document.title = String(data.length);</script>`;
    expect(Buffer.byteLength(report)).toBeGreaterThan(1.3 * 1024 * 1024);
    const reportPreview = await fetch(await createHtmlPreview(connection, "chat-1", report));
    expect(reportPreview.status).toBe(200);
    await expect(reportPreview.text()).resolves.toBe(report);
  });

  it("loads a local review and persists comment delivery through authenticated HTTP", async () => {
    const revision = "a".repeat(64);
    const commentId = "00000000-0000-4000-8000-000000000010";
    const comparisonFile = {
      id: "c".repeat(64),
      path: "src/index.ts",
      oldPath: null,
      status: "modified" as const,
      untracked: false,
    };
    const getComparison = vi.fn(async (_id: string, input: {
      repoPath: string;
      mode: "uncommitted" | "unstaged" | "staged" | "last_commit" | "branch";
      baseRef?: string;
    }) => ({
      repoPath: input.repoPath,
      branch: "feature/review",
      mode: input.mode,
      baseRef: input.baseRef ?? null,
      resolvedBaseRef: null,
      head: "b".repeat(40),
      revision,
      files: [comparisonFile],
    }));
    const getPullRequest = vi.fn(async () => ({
      pullRequest: {
        number: 85,
        title: "Improve evaluation runner",
        url: "https://github.com/example-org/sample-repo/pull/85",
      },
    }));
    const getFileDiff = vi.fn(async () => ({
      repoPath: "/tmp/worktree",
      branch: "feature/review",
      mode: "uncommitted" as const,
      baseRef: null,
      resolvedBaseRef: null,
      head: "b".repeat(40),
      comparisonRevision: revision,
      file: comparisonFile,
      revision: "d".repeat(64),
      patch: "",
    }));
    const created = vi.fn((sessionId: string, input: {
      repoPath: string;
      branch: string;
      filePath: string;
      side: "old" | "new";
      lineStart: number;
      lineEnd: number;
      quote: string;
      body: string;
      snapshotRevision: string;
    }) => ({
      ...input,
      id: commentId,
      sessionId,
      status: "draft" as const,
      createdAt: 1,
      updatedAt: 1,
      messages: [{
        id: "00000000-0000-4000-8000-000000000011",
        threadId: commentId,
        authorKind: "user" as const,
        authorLabel: "You",
        modelProvider: null,
        modelId: null,
        body: input.body,
        createdAt: 1,
        updatedAt: 1,
      }],
    }));
    const listed = vi.fn(() => [created("chat-1", {
      repoPath: "/tmp/worktree",
      branch: "feature/review",
      filePath: "src/index.ts",
      side: "new",
      lineStart: 4,
      lineEnd: 4,
      quote: "return true;",
      body: "Cover the failure case.",
      snapshotRevision: revision,
    })]);
    const listener = await httpListener({
      getReviewComparison: getComparison,
      getReviewPullRequest: getPullRequest,
      getReviewFileDiff: getFileDiff,
      createReviewComment: created,
      createReviewReply: (_id, _commentId, input) => ({
        ...listed()[0]!,
        messages: [
          ...listed()[0]!.messages,
          {
            id: "00000000-0000-4000-8000-000000000012",
            threadId: commentId,
            authorKind: "user" as const,
            authorLabel: "You",
            modelProvider: null,
            modelId: null,
            body: input.body,
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      }),
      listReviewComments: listed,
      sendReviewComments: async (_id, input) => ({
        id: "00000000-0000-4000-8000-000000000099",
        databasePath: "/tmp/profile/state/reviews.sqlite",
        threadIds: input.ids,
        createdAt: 3,
      }),
      exportReviewComments: async () => ({ artifactPath: "/tmp/artifacts/review.md" }),
      updateReviewCommentStatuses: (_id, _ids, status) =>
        listed().map((comment) => ({ ...comment, status })),
    });
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    const comparison = await getReviewComparison(connection, "chat-1", {
      repoPath: "/tmp/worktree",
      mode: "uncommitted",
    });
    expect(comparison).toMatchObject({ repoPath: "/tmp/worktree", mode: "uncommitted" });
    await expect(getReviewPullRequest(connection, "chat-1", { repoPath: "/tmp/worktree" }))
      .resolves.toMatchObject({ pullRequest: { number: 85 } });
    await expect(getReviewFileDiff(connection, "chat-1", {
      repoPath: "/tmp/worktree",
      mode: "uncommitted",
      comparisonRevision: comparison.revision,
      fileId: comparison.files[0]?.id ?? "",
    })).resolves.toMatchObject({ file: { path: "src/index.ts" } });
    const comment = await createReviewComment(connection, "chat-1", {
      repoPath: "/tmp/worktree",
      branch: "feature/review",
      filePath: "src/index.ts",
      side: "new",
      lineStart: 4,
      lineEnd: 4,
      quote: "return true;",
      body: "Cover the failure case.",
      snapshotRevision: revision,
    });
    await expect(listReviewComments(
      connection,
      "chat-1",
      "/tmp/worktree",
      "feature/review",
    )).resolves.toHaveLength(1);
    await expect(createReviewReply(connection, "chat-1", comment.id, {
      body: "Please add the regression too.",
    })).resolves.toMatchObject({ messages: [{}, { body: "Please add the regression too." }] });
    await expect(sendReviewComments(connection, "chat-1", {
      repoPath: "/tmp/worktree",
      branch: "feature/review",
      ids: [comment.id],
    })).resolves.toEqual({
      id: "00000000-0000-4000-8000-000000000099",
      databasePath: "/tmp/profile/state/reviews.sqlite",
      threadIds: [comment.id],
      createdAt: 3,
    });
    await expect(exportReviewComments(connection, "chat-1", {
      repoPath: "/tmp/worktree",
      branch: "feature/review",
      ids: [comment.id],
    })).resolves.toEqual({ artifactPath: "/tmp/artifacts/review.md" });
    await expect(updateReviewCommentStatuses(connection, "chat-1", {
      ids: [comment.id],
      status: "sent",
    })).resolves.toEqual([expect.objectContaining({ status: "sent" })]);

    expect(getComparison).toHaveBeenCalledWith("chat-1", {
      repoPath: "/tmp/worktree",
      mode: "uncommitted",
    });
    expect(getPullRequest).toHaveBeenCalledWith("chat-1", { repoPath: "/tmp/worktree" });
    expect(created).toHaveBeenCalledWith("chat-1", expect.objectContaining({
      body: "Cover the failure case.",
    }));
  });

  it("marks a conversation viewed only through the explicit visibility endpoint", async () => {
    const viewed = vi.fn();
    const unread = vi.fn();
    const temporary = vi.fn();
    const clearDisplayModes = vi.fn(() => ({ cleared: 2 }));
    const listener = await httpListener({
      markSessionViewed: viewed,
      markSessionUnread: unread,
      markSessionTemporary: temporary,
      clearChatDisplayModes: clearDisplayModes,
    });

    await markSessionViewed({
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    }, "chat-1");

    await markSessionUnread({
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    }, "chat-2");

    await markSessionTemporary({
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    }, "chat-3");

    expect(viewed).toHaveBeenCalledWith("chat-1");
    expect(await resetChatDisplayModes({
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    })).toBe(2);
    expect(clearDisplayModes).toHaveBeenCalledOnce();
    expect(unread).toHaveBeenCalledWith("chat-2");
    expect(temporary).toHaveBeenCalledWith("chat-3");
  });

  it("does not expose chat tag management or accept a chat tag mutation", async () => {
    const updateChat = vi.fn();
    const listener = new PromiWebSocketListener({ token: TOKEN,
      appState: idleState, interactions: { respond: () => {} },
      service: serviceStub({ updateChat }) });
    await listener.start();
    close.push(() => listener.close());
    const query = `?token=${encodeURIComponent(TOKEN)}`;
    expect((await fetch(`${listener.httpOrigin()}/app/tags${query}`)).status).toBe(404);
    const response = await fetch(`${listener.httpOrigin()}/app/sessions/chat-1${query}`, {
      method: "PATCH", body: JSON.stringify({ tags: [TAG_ID] }),
    });
    expect(response.ok).toBe(false);
    expect(updateChat).not.toHaveBeenCalled();
  });

  it("validates trusted-directory changes over authenticated HTTP", async () => {
    const received: Array<{
      action: "add" | "remove";
      path: string;
      access?: "read" | "read-write";
    }> = [];
    const listener = await httpListener({
      addTrustedDirectory: (path, access) => {
        received.push({ action: "add", path, access });
        return { ...FILESYSTEM, trustedDirectories: [{ path, access }] };
      },
      removeTrustedDirectory: (path) => {
        received.push({ action: "remove", path });
        return FILESYSTEM;
      },
    });

    const url = `${listener.httpOrigin()}/app/trusted-directories?token=${encodeURIComponent(TOKEN)}`;
    const added = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ path: "/tmp/project", access: "read" }),
    });
    const removed = await fetch(url, {
      method: "DELETE",
      body: JSON.stringify({ path: "/tmp/project" }),
    });
    const invalid = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ path: "/tmp/project", access: "execute" }),
    });

    expect(added.status).toBe(200);
    expect(removed.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect(received).toEqual([
      { action: "add", path: "/tmp/project", access: "read" },
      { action: "remove", path: "/tmp/project" },
    ]);
  });

  it("validates product configuration updates over authenticated HTTP", async () => {
    let received: unknown;
    const listener = await httpListener({
      updateConfig: (update) => {
        received = update;
        return productConfigStateSchema.parse({
          value: {
            sandbox: {
              enabled: update.sandbox?.enabled ?? true,
              passGithubToken:
                update.sandbox?.passGithubToken ?? false,
            },
            plugins: {
              overrides: update.plugins?.overrides ?? {},
              configurations: update.plugins?.configurations ?? {},
            },
          },
          availability: { githubToken: true },
        });
      },
    });
    const url = `${listener.httpOrigin()}/app/config?token=${encodeURIComponent(TOKEN)}`;

    const response = await fetch(url, {
      method: "PATCH",
      body: JSON.stringify({ sandbox: { passGithubToken: true } }),
    });
    const invalid = await fetch(url, {
      method: "PATCH",
      body: JSON.stringify({ sandbox: {} }),
    });

    expect(response.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect(received).toEqual({ sandbox: { passGithubToken: true } });
  });

  it("reads and updates the user-owned preferences file", async () => {
    const original = {
      content: "---\nnickname: Ari\n---\n# User info\n",
      revision: "a".repeat(64),
    };
    let received: unknown;
    const listener = await httpListener({
      getUserInfo: () => original,
      updateUserInfo: (update) => {
        received = update;
        return { content: update.content, revision: "b".repeat(64) };
      },
    });
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    await expect(fetchUserInfo(connection)).resolves.toEqual(original);
    await expect(updateUserInfo(connection, {
      content: "# Updated preferences\n",
      revision: original.revision,
    })).resolves.toEqual({
      content: "# Updated preferences\n",
      revision: "b".repeat(64),
    });
    expect(received).toEqual({
      content: "# Updated preferences\n",
      revision: original.revision,
    });
  });

  it("updates skill enablement", async () => {
    const received = vi.fn();
    const listener = await httpListener({
      updateSkill: async (id, update) => {
        received(id, update);
        return {
          id,
          name: id,
          title: "Task workspace",
          description: "A test skill",
          enabled: update.enabled,
          core: false,
          source: "built-in",
        };
      },
    });
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    await expect(updateSkill(connection, "task-workspace", { enabled: false })).resolves.toEqual({
      id: "task-workspace",
      name: "task-workspace",
      title: "Task workspace",
      description: "A test skill",
      enabled: false,
      core: false,
      source: "built-in",
    });
    expect(received).toHaveBeenCalledWith("task-workspace", { enabled: false });
  });

  it("selects an available model without sending a synthetic model request", async () => {
    const received = vi.fn();
    const listener = await httpListener({
      selectModelProvider: async (id, modelId) => {
        received(id, modelId);
        return {
          id,
          name: "Extension provider",
          enabled: true,
          configured: true,
          selectedModelId: modelId,
          supportsApiKey: false,
          models: [{
            id: modelId,
            name: "Extension model",
            enabled: true,
            available: true,
            reasoning: true,
            contextWindow: 128_000,
          }],
        };
      },
    });
    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };

    await expect(
      selectModelProvider(connection, "extension-provider", "extension-model"),
    ).resolves.toMatchObject({
      id: "extension-provider",
      selectedModelId: "extension-model",
    });
    expect(received).toHaveBeenCalledWith("extension-provider", "extension-model");
  });

  it("validates per-chat trusted-directory mutations", async () => {
    let received: { id: string; mutation: unknown } | undefined;
    const listener = await httpListener({
      modifyChatTrustedDirectories: (id, mutation) => {
        received = { id, mutation };
        return {
          id,
          title: "Chat",
          kind: "chat",
          tags: [],
          archived: false,
          trustedDirectories: mutation.add ?? [],
          createdAt: 1,
          updatedAt: 1,
          lastMessageAt: 1, messageCount: 0, needsAttention: false,
        };
      },
    });
    const url = `${listener.httpOrigin()}/app/sessions/chat-1/trusted-directories?token=${encodeURIComponent(TOKEN)}`;

    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify({
        add: [{ path: "/tmp/project", access: "read" }],
        remove: ["/tmp/old"],
      }),
    });
    const invalid = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ add: [] }),
    });

    expect(response.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect(received).toEqual({
      id: "chat-1",
      mutation: {
        add: [{ path: "/tmp/project", access: "read" }],
        remove: ["/tmp/old"],
      },
    });
  });

  it("lists commands for the active session over authenticated HTTP", async () => {
    let requestedId: string | undefined;
    const listener = await httpListener({
      listCommands: (id) => {
        requestedId = id;
        return [
          {
            name: "compact",
            description: "Summarize older messages",
            argumentHint: "[instructions]",
            source: "command",
          },
        ];
      },
    });

    const response = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/commands?token=${encodeURIComponent(TOKEN)}`,
    );

    expect(response.status).toBe(200);
    expect(requestedId).toBe("chat-1");
    await expect(response.json()).resolves.toEqual([
      {
        name: "compact",
        description: "Summarize older messages",
        argumentHint: "[instructions]",
        source: "command",
      },
    ]);
  });

  it("returns extension command argument completions over authenticated HTTP", async () => {
    const requested: Array<{ id: string; command: string; prefix: string }> = [];
    const listener = await httpListener({
      listCommandCompletions: async (id, command, prefix) => {
        requested.push({ id, command, prefix });
        return [{ value: "login", label: "login", description: "Sign in to North" }];
      },
    });

    await expect(
      listCommandCompletions(
        {
          httpOrigin: listener.httpOrigin(),
          serverId: "00000000-0000-4000-8000-000000000001",
          webSocketUrl: listener.address as string,
          token: TOKEN,
        },
        "chat-1",
        "north",
        "lo",
      ),
    ).resolves.toEqual([
      { value: "login", label: "login", description: "Sign in to North" },
    ]);
    expect(requested).toEqual([{ id: "chat-1", command: "north", prefix: "lo" }]);
  });

  it("loads one compaction summary for the active session", async () => {
    const requested: Array<{ id: string; markerId: string }> = [];
    const listener = await httpListener({
      getCompactionSummary: (id, markerId) => {
        requested.push({ id, markerId });
        return { id: markerId, timestamp: 123, summary: "## Remembered\n\nA decision." };
      },
    });

    await expect(fetchCompactionSummary(
      {
        httpOrigin: listener.httpOrigin(),
        serverId: "00000000-0000-4000-8000-000000000001",
        webSocketUrl: listener.address as string,
        token: TOKEN,
      },
      "chat-1",
      "compact-1",
    )).resolves.toEqual({
      id: "compact-1",
      timestamp: 123,
      summary: "## Remembered\n\nA decision.",
    });
    expect(requested).toEqual([{ id: "chat-1", markerId: "compact-1" }]);
  });

  it("loads bounded chat details without acquiring the live session", async () => {
    const listener = await httpListener({
      getChatDetails: (id) => ({
        id,
        title: "Current title",
        description: "Full description",
        kind: "chat",
        tags: [],
        archived: false,
        trustedDirectories: [],
        createdAt: 10,
        updatedAt: 30,
        lastMessageAt: 20,
        messageCount: 4,
        needsAttention: false,
        infoHistory: [
          { title: "Old title", description: "Old description", createdAt: 12 },
          { title: "Current title", description: "Full description", createdAt: 30 },
        ],
        infoHistoryTruncated: false,
      }),
    });

    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };
    await expect(fetchChatDetails(connection, "chat-1")).resolves.toMatchObject({
      id: "chat-1",
      title: "Current title",
      infoHistory: [{ title: "Old title" }, { title: "Current title" }],
    });
  });

  it("loads a trajectory without acquiring the live session", async () => {
    const requested: string[] = [];
    const listener = await httpListener({
      getSessionTrajectory: (id) => {
        requested.push(id);
        return {
          sessionId: id,
          title: "Launch plan",
          revision: "42-100",
          updatedAt: 100,
          items: [{
            id: "m-0",
            role: "user",
            timestamp: 10,
            content: [{ type: "text", text: "Open quickly" }],
          }],
        };
      },
    });

    const connection = {
      httpOrigin: listener.httpOrigin(),
      serverId: "00000000-0000-4000-8000-000000000001",
      webSocketUrl: listener.address as string,
      token: TOKEN,
    };
    await expect(fetchSessionTrajectory(connection, "chat-1")).resolves.toMatchObject({
      sessionId: "chat-1",
      title: "Launch plan",
      items: [{ role: "user" }],
    });
    expect(requested).toEqual(["chat-1"]);
  });

  it("pages compacted-away history for the active session", async () => {
    let requested: { id: string; before?: string; limit?: number } | undefined;
    const listener = await httpListener({
      listSessionHistory: (id, before, limit) => {
        requested = { id, before, limit };
        return {
          items: [
            { id: "h-u2", role: "user", timestamp: 2 },
            { id: "h-a2", role: "assistant", timestamp: 3 },
          ],
          nextBefore: "h-u2",
        };
      },
    });

    const response = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/history?before=h-u4&limit=1&token=${encodeURIComponent(TOKEN)}`,
    );
    const invalid = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/history?before=../secret&token=${encodeURIComponent(TOKEN)}`,
    );

    expect(response.status).toBe(200);
    expect(invalid.status).toBe(409);
    expect(requested).toEqual({ id: "chat-1", before: "h-u4", limit: 1 });
    await expect(response.json()).resolves.toEqual({
      items: [
        { id: "h-u2", role: "user", timestamp: 2 },
        { id: "h-a2", role: "assistant", timestamp: 3 },
      ],
      nextBefore: "h-u2",
    });
  });

  it("loads one transcript image through the authenticated client", async () => {
    const bytes = Buffer.from("iVBORw0KGgo=", "base64");
    const read = vi.fn(async () => ({ bytes, contentType: "image/png" as const }));
    const { connection } = await wireListener(undefined, serviceStub({ readTranscriptImage: read }));
    const { httpOrigin } = connection;
    const anonymous = await fetch(`${httpOrigin}/app/sessions/chat-1/history/d-12-0/images/1`);
    expect(anonymous.status).toBe(401);
    expect(read).not.toHaveBeenCalled();
    const image = await fetchTranscriptImage(connection, "chat-1", "d-12-0", 1, new AbortController().signal);
    expect(read).toHaveBeenCalledWith("chat-1", "d-12-0", 1);
    expect(image.type).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes);
  });

  it("validates and forwards image messages over authenticated HTTP", async () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
    let received: { id: string; text: string; imageCount: number } | undefined;
    const listener = await httpListener({
      submitSessionMessage: async (id, message) => {
        received = { id, text: message.text, imageCount: message.images.length };
      },
    });

    const url = `${listener.httpOrigin()}/app/sessions/chat-1/messages?token=${encodeURIComponent(TOKEN)}`;
    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ text: "", images: [{ data, mimeType: "image/png" }] }),
    });
    const invalid = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ text: "", images: [{ data: "not base64", mimeType: "image/png" }] }),
    });

    expect(response.status).toBe(200);
    expect(invalid.status).toBe(409);
    expect(received).toEqual({ id: "chat-1", text: "", imageCount: 1 });
  });

  it("validates and forwards messages that interrupt active operations", async () => {
    let received: { id: string; text: string } | undefined;
    const listener = await httpListener({
      interruptSession: async (id, text) => {
        received = { id, text };
      },
    });

    const url = `${listener.httpOrigin()}/app/sessions/chat-1/interrupt?token=${encodeURIComponent(TOKEN)}`;
    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ text: "Actually, do this instead" }),
    });
    const invalid = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ text: "  " }),
    });

    expect(response.status).toBe(200);
    expect(invalid.status).toBe(409);
    expect(received).toEqual({ id: "chat-1", text: "Actually, do this instead" });
  });

  it("keeps scheduled-return method, id and size guards ahead of cancellation", async () => {
    const cancel = vi.fn((_chat: string, id: string) => ({ id, cancelled: true }));
    const listener = await httpListener({
      cancelDeferredWait: cancel,
    });
    const request = async (path: string, method: string, body?: string) => {
      const response = await fetch(authenticatedUrl(listener.httpOrigin() + path, TOKEN), { method, body });
      await response.text();
      return response.status;
    };
    const waits = "/app/sessions/chat-1/deferred-waits";
    expect(await request(waits, "POST")).toBe(405);
    expect(await request(waits + "/cancel", "GET")).toBe(405);
    expect(await request(waits.replace("chat-1", "chat%2F1"), "GET")).toBe(400);
    const body = JSON.stringify({ id: "job" });
    expect(await request(waits + "/cancel", "POST", body.padEnd(1025))).toBe(400);
    expect(cancel).not.toHaveBeenCalled();
    expect(await request(waits + "/cancel", "POST", body)).toBe(200);
    expect(cancel).toHaveBeenCalledExactlyOnceWith("chat-1", "job");
  });

  it("checks the chat before reporting an invalid policy update", async () => {
    const listener = await httpListener({
      updateChatSecurity: () => { throw new AppError("not_found", "Unknown chat"); },
    });
    const url = authenticatedUrl(listener.httpOrigin() + "/app/chats/missing/security", TOKEN);
    const response = await fetch(url, { method: "PUT", body: "{}" });
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Unknown chat" });
  });

  it("validates and forwards conversation rewind and replay actions", async () => {
    const replayed: Array<{
      id: string;
      messageId: string;
      model: { provider: string; id: string };
    }> = [];
    const listener = await httpListener({
      rewindSession: async (id, messageId) => `${id}:${messageId}`,
      replaySession: async (id, messageId, model) => {
        replayed.push({ id, messageId, model });
      },
    });

    const rewind = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/rewind?token=${encodeURIComponent(TOKEN)}`,
      { method: "POST", body: JSON.stringify({ messageId: "m-4" }) },
    );
    const replay = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/replay?token=${encodeURIComponent(TOKEN)}`,
      {
        method: "POST",
        body: JSON.stringify({
          messageId: "m-4",
          model: { provider: "example-provider", id: "command-r" },
        }),
      },
    );
    const invalid = await fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1/rewind?token=${encodeURIComponent(TOKEN)}`,
      { method: "POST", body: JSON.stringify({ messageId: "../m-4" }) },
    );

    expect(rewind.status).toBe(200);
    await expect(rewind.json()).resolves.toEqual({ text: "chat-1:m-4" });
    expect(replay.status).toBe(200);
    expect(invalid.status).toBe(409);
    expect(replayed).toEqual([
      {
        id: "chat-1",
        messageId: "m-4",
        model: { provider: "example-provider", id: "command-r" },
      },
    ]);
  });

  it("waits for session disposal before acknowledging deletion", async () => {
    let release: (() => void) | undefined;
    let deletedId: string | undefined;
    const disposal = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listener = await httpListener({
      deleteSession: async (id) => {
        deletedId = id;
        await disposal;
      },
    });

    const response = fetch(
      `${listener.httpOrigin()}/app/sessions/chat-1?token=${encodeURIComponent(TOKEN)}`,
      { method: "DELETE" },
    );
    await vi.waitFor(() => expect(deletedId).toBe("chat-1"));
    release?.();

    await expect(response.then((result) => result.json())).resolves.toEqual({ id: "chat-1" });
  });

  it("validates and returns chat search results", async () => {
    let query: string | undefined;
    const listener = await httpListener({
      searchChats: (input) => {
        query = input;
        return [{
          chatId: "chat-1",
          title: "Launch notes",
          snippet: "The launch checklist",
          archived: false,
          updatedAt: 2,
        }];
      },
    });

    const found = await fetch(
      `${listener.httpOrigin()}/app/chats/search?query=checklist&token=${encodeURIComponent(TOKEN)}`,
    );
    const missing = await fetch(
      `${listener.httpOrigin()}/app/chats/search?query=%20&token=${encodeURIComponent(TOKEN)}`,
    );

    expect(found.status).toBe(200);
    await expect(found.json()).resolves.toEqual({
      results: [{
        chatId: "chat-1",
        title: "Launch notes",
        snippet: "The launch checklist",
        archived: false,
        updatedAt: 2,
      }],
    });
    expect(query).toBe("checklist");
    expect(missing.status).toBe(400);
  });

  it("imports normal Pi chats", async () => {
    const imported = vi.fn(async () => ({ imported: 2, skipped: 1 }));
    const listener = new PromiWebSocketListener({
      token: TOKEN,
      appState: idleState,
      interactions: { respond: () => {} },
      service: serviceStub({ importPiSessions: imported }),
    });
    await listener.start();
    close.push(() => listener.close());

    const response = await fetch(
      `${listener.httpOrigin()}/app/sessions/import/pi?token=${encodeURIComponent(TOKEN)}`,
      { method: "POST" },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ imported: 2, skipped: 1 });
    expect(imported).toHaveBeenCalledOnce();
  });
});

function serviceStub(
  overrides: Partial<WebSocketListenerOptions["service"]> = {},
): WebSocketListenerOptions["service"] {
  return {
    refreshModelCatalog: async () => { throw new Error("Not configured in this transport unit"); },
    resetUnreadableSettingsFile: async () => { throw new Error("Not configured in this transport unit"); },
    sendQueuedMessages: async () => { throw new Error("Not configured in this transport unit"); },
    runPluginLifecycle: async () => { throw new Error("Not configured in this transport unit"); },
    listPluginContributions: () => ({ contributions: [] }),
    listPluginStylesheets: () => ({ stylesheets: [] }),
    readPluginStylesheet: () => { throw new Error("Not configured in this transport unit"); },
    readPluginContributionEntry: () => { throw new Error("Not configured in this transport unit"); },
    resolvePluginPanelFile: () => { throw new Error("Not configured in this transport unit"); },
    closeMcpApp: () => ({ closed: false }),
    markCanvasPresentationOpened: () => ({ opened: false }),
    editQueuedMessage: () => { throw new Error("Not configured in this transport unit"); },
    removeQueuedMessage: () => { throw new Error("Not configured in this transport unit"); },
    reorderPendingWork: () => { throw new Error("Not configured in this transport unit"); },
    securitySettings: () => { throw new Error("Not configured in this transport unit"); },
    updateSecurityPolicies: () => { throw new Error("Not configured in this transport unit"); },
    testSecurity: async () => { throw new Error("Not configured in this transport unit"); },
    securityClassifiers: () => [],
    chatSecurity: () => { throw new Error("Not configured in this transport unit"); },
    updateChatSecurity: () => { throw new Error("Not configured in this transport unit"); },
    reloadExtensions: async () => 0,
    searchChats: () => [],
    listPiSessionImports: async () => [],
    importPiSessions: async () => ({ imported: 0, skipped: 0 }),
    listCommands: () => [],
    listCommandCompletions: async () => [],
    composerAutocomplete: () => ({ triggerCharacters: ["@"], generation: 1 }),
    composerSuggestions: async () => ({ items: [], prefix: "", generation: 1 }),
    completeComposer: (_id, input) => ({ text: input.text, cursor: input.cursor }),
    listDeferredWaits: () => ({ waits: [] }),
    cancelDeferredWait: (_sessionId, id) => ({ id, cancelled: false }),
    getChatDetails: (id) => ({
      id,
      title: "Chat",
      kind: "chat",
      tags: [],
      archived: false,
      trustedDirectories: [],
      createdAt: 0,
      updatedAt: 0,
      lastMessageAt: 0,
      messageCount: 0,
      needsAttention: false,
      infoHistory: [],
      infoHistoryTruncated: false,
    }),
    getSessionTrajectory: (id) => ({
      sessionId: id,
      title: "Chat",
      revision: "empty-0",
      updatedAt: 0,
      items: [],
    }),
    listSessionHistory: () => ({ items: [], nextBefore: null }),
    readTranscriptImage: async () => { throw new Error("Image not found"); },
    getCompactionSummary: (_id, markerId) => ({ id: markerId, timestamp: 0, summary: "" }),
    resolveSessionImage: () => {
      throw new Error("No image configured for this test");
    },
    resolveSessionFileImage: () => {
      throw new Error("No file image configured for this test");
    },
    listSessionFiles: () => ({ path: null, entries: [], truncated: false }),
    readSessionFile: (_id, path) => ({
      kind: "text",
      name: "file.txt",
      path,
      content: "",
      size: 0,
      truncated: false,
      writable: true,
      editable: true,
      revision: "0".repeat(64),
    }),
    resolveSessionFile: (_id, path) => ({ name: "file.txt", path, kind: "file" }),
    getReviewComparison: async (_id, input) => ({
      repoPath: input.repoPath,
      branch: "feature/review",
      mode: input.mode,
      baseRef: input.baseRef ?? null,
      resolvedBaseRef: null,
      head: "0".repeat(40),
      revision: "0".repeat(64),
      files: [],
    }),
    getReviewPullRequest: async () => ({ pullRequest: null }),
    getReviewFileDiff: async (_id, input) => ({
      repoPath: input.repoPath,
      branch: "feature/review",
      mode: input.mode,
      baseRef: input.baseRef ?? null,
      resolvedBaseRef: null,
      head: "0".repeat(40),
      comparisonRevision: input.comparisonRevision,
      file: {
        id: input.fileId,
        path: "file.txt",
        oldPath: null,
        status: "modified",
        untracked: false,
      },
      revision: "1".repeat(64),
      patch: "",
    }),
    designComments: () => ({ commentsFile: "/scratch/Design.comments.json", threads: [] }),
    listReviewComments: () => [],
    createReviewComment: (id, input) => {
      const commentId = "00000000-0000-4000-8000-000000000001";
      return {
        ...input,
        id: commentId,
        sessionId: id,
        status: "draft",
        createdAt: 1,
        updatedAt: 1,
        messages: [{
          id: "00000000-0000-4000-8000-000000000002",
          threadId: commentId,
          authorKind: "user",
          authorLabel: "You",
          modelProvider: null,
          modelId: null,
          body: input.body,
          createdAt: 1,
          updatedAt: 1,
        }],
      };
    },
    createReviewReply: () => undefined,
    sendReviewComments: async (_id, input) => ({
      id: "00000000-0000-4000-8000-000000000003",
      databasePath: "/tmp/profile/state/reviews.sqlite",
      threadIds: input.ids,
      createdAt: 1,
    }),
    exportReviewComments: async () => ({ artifactPath: "/tmp/review.md" }),
    updateReviewComment: () => undefined,
    updateReviewCommentStatuses: () => [],
    deleteReviewComment: () => false,
    renameSessionFile: (_id, path, name) => ({ name, path, kind: "file" }),
    deleteSessionFile: () => {},
    writeSessionFile: (_id, path, content) => ({
      kind: "text",
      name: "file.txt",
      path,
      content,
      size: Buffer.byteLength(content),
      truncated: false,
      writable: true,
      editable: true,
      revision: "1".repeat(64),
    }),
    patchSessionFile: (_id, path) => ({
      name: "file.txt",
      path,
      size: 1,
      writable: true,
      revision: "1".repeat(64),
    }),
    submitSessionMessage: async () => {},
    interruptSession: async () => {},
    rewindSession: async () => "",
    replaySession: async () => {},
    addTrustedDirectory: () => FILESYSTEM,
    removeTrustedDirectory: () => FILESYSTEM,
    modifyChatTrustedDirectories: () => ({
      id: "chat-1",
      title: "Chat",
      kind: "chat",
      tags: [],
      archived: false,
      trustedDirectories: [],
      createdAt: 1,
      updatedAt: 1,
      lastMessageAt: 1, messageCount: 0, needsAttention: false,
    }),
    updateConfig: () => productConfigStateSchema.parse(CONFIG),
    getUserInfo: () => ({ content: "", revision: "0".repeat(64) }),
    updateUserInfo: (update) => ({ content: update.content, revision: "1".repeat(64) }),
    markSessionViewed: () => {},
    markSessionUnread: () => {},
    clearChatDisplayModes: () => ({ cleared: 0 }),
    markSessionTemporary: () => {},
    updateSkill: async (id, update) => ({
      id,
      name: id,
      title: id,
      description: "Test skill",
      enabled: update.enabled,
      core: false,
      source: "built-in",
    }),
    updatePlugin: async () => ({
      id: "test-plugin",
      name: "Test plugin",
      description: "Test plugin",
      category: "Tests",
      source: "Other plugins",
      activation: "disabled",
      preference: "enabled",
      status: "enabled",
      installed: true,
      enabled: true,
      canDisable: true,
      configuration: {},
    }),
    updateModelProvider: async (id) => ({
      id,
      name: "Test provider",
      enabled: true,
      configured: true,
      supportsApiKey: true,
      models: [],
    }),
    selectModelProvider: async (id, modelId) => ({
      id,
      name: "Test provider",
      enabled: true,
      configured: true,
      selectedModelId: modelId,
      supportsApiKey: true,
      models: [],
    }),
    respondToModelProviderOAuth: (id) => ({
      id,
      name: "Test provider",
      enabled: true,
      configured: true,
      supportsApiKey: false,
      supportsOAuth: true,
      models: [],
    }),
    cancelModelProviderOAuth: (id) => ({
      id,
      name: "Test provider",
      enabled: false,
      configured: false,
      supportsApiKey: false,
      supportsOAuth: true,
      models: [],
    }),
    updateChat: () => {},
    removeChatResource: () => {},
    deleteSession: async () => {},
    ...overrides,
  };
}
