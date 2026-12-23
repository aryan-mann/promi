import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createProductionBrowser } from "../../../apps/desktop/scripts/lifecycle-browser.mjs";
// Exercise the actual typed shared launcher authentication module.
import { PasswordGate, preparePasswordVerifier, createBrowserPasswordMiddleware, sessionCookie } from "../../../apps/desktop/scripts/password-auth.mjs";

// Host transport units with real cookies and sockets; the upstream echoes frames,
// so these do not claim to exercise the core, Pi or the application protocol.
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "promi-browser-auth-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "renderer"));
  const gate = new PasswordGate(preparePasswordVerifier({ PROMI_PROFILE_HOME: root, PROMI_PASSWORD: "scratch-password" }));
  const peer = createServer((_request, response) => response.end("upstream"));
  const echoes = new WebSocketServer({ server: peer });
  const received: string[] = [];
  echoes.on("connection", socket => socket.on("message", bytes => {
    received.push(bytes.toString());
    socket.send("accepted");
  }));
  await new Promise<void>(done => peer.listen(0, "127.0.0.1", done));
  const address = peer.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  const upstream = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    for (const socket of echoes.clients) socket.terminate();
    await new Promise<void>(done => echoes.close(() => done()));
    await new Promise<void>(done => peer.close(() => done()));
  });
  let origin = "http://127.0.0.1";
  const authorized = (request: IncomingMessage) => gate.authorized(sessionCookie(request, false, origin));
  const connection = { httpOrigin: upstream, webSocketUrl: `${upstream.replace("http", "ws")}/pi`, token: "scratch-token", serverId: "scratch-server" };
  const host = createProductionBrowser({
    origin: () => origin, rendererOutput: join(root, "renderer"),
    getConnection: () => connection,
    authorize: async () => true, passwordAuthorized: authorized,
    passwordMiddleware: createBrowserPasswordMiddleware(gate, { secure: false, origin: () => origin }),
    guardWebSocket: (request, socket, disconnect) => gate.protectSocket(sessionCookie(request, false, origin), socket, disconnect),
    unsupportedReason: "Transport unit",
  });
  origin += `:${await host.listen({ host: "127.0.0.1", port: 0 })}`;
  cleanups.push(() => host.close());
  const login = async () => {
    const response = await fetch(`${origin}/__promi/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ password: "scratch-password" }) });
    expect(response.status).toBe(204);
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const connect = async (cookie: string) => {
    const socket = new WebSocket(`${origin.replace("http", "ws")}/pi`, { origin, headers: { Cookie: cookie } });
    await once(socket, "open");
    return socket;
  };
  return { origin, login, connect, received };
}

it.each(["idle", "message"])("expires an existing %s socket and accepts only a new signed-in connection", async kind => {
  if (kind === "idle") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const host = await fixture();
  const cookie = await host.login();
  const socket = await host.connect(cookie);
  const first = once(socket, "message");
  socket.send("before expiry");
  await first;
  const closed = once(socket, "close");
  now += 24 * 60 * 60 * 1000 + 1;
  if (kind === "idle") vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
  else socket.send("after expiry");
  await closed;
  vi.useRealTimers();
  expect(host.received).toEqual(["before expiry"]);
  expect((await fetch(`${host.origin}/health`, { headers: { Cookie: cookie } })).status).toBe(401);
  const signedIn = await host.connect(await host.login());
  const reply = once(signedIn, "message");
  signedIn.send("after sign-in");
  await reply;
  expect(host.received).toEqual(["before expiry", "after sign-in"]);
  signedIn.terminate();
}, 10_000);
