import { createServer, get, type Agent, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

// Resolve the actual transitive agents used by Pi's Bedrock NodeHttpHandler,
// rather than accidentally testing a different workspace dependency version.
const piRequire = createRequire(import.meta.resolve("@earendil-works/pi-ai"));
const { HttpProxyAgent } = piRequire("http-proxy-agent") as { HttpProxyAgent: new (url: string) => Agent };
const { HttpsProxyAgent } = piRequire("https-proxy-agent") as { HttpsProxyAgent: new (url: string) => Agent };
const servers: Server[] = [];
const sockets = new Set<Socket>();
const agents: Agent[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function request(agent: Agent): Promise<{ status: number | undefined; body: string }> {
  agents.push(agent);
  return new Promise((resolve, reject) => {
    // The proxy answers locally; no DNS lookup or provider request is made.
    const req = get("http://destination.invalid/fixture", { agent }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
      res.on("error", reject);
    });
    req.setTimeout(2_000, () => req.destroy(new Error("fixture request timed out")));
    req.on("error", reject);
  });
}

afterEach(async () => {
  for (const agent of agents.splice(0)) agent.destroy();
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
});

describe("notice-supported provider proxy agents", () => {
  it("resolves the reviewed agent versions from Pi", () => {
    expect(piRequire("http-proxy-agent/package.json").version).toBe("7.0.2");
    expect(piRequire("https-proxy-agent/package.json").version).toBe("7.0.6");
  });

  it("retains ordinary forward proxying and explicit Basic proxy authentication", async () => {
    let observedUrl: string | undefined;
    let observedAuth: string | undefined;
    const url = await listen(createServer((req, res) => {
      observedUrl = req.url;
      observedAuth = req.headers["proxy-authorization"];
      res.end("local proxy fixture");
    }));
    const agent = new HttpProxyAgent(url.replace("http://", "http://fixture-user:fixture-password@"));
    expect(await request(agent)).toEqual({ status: 200, body: "local proxy fixture" });
    expect(observedUrl).toBe("http://destination.invalid/fixture");
    expect(observedAuth).toBe(`Basic ${Buffer.from("fixture-user:fixture-password").toString("base64")}`);
  });

  it("retains CONNECT tunneling and explicit proxy authentication", async () => {
    const proxy = createServer();
    let authority: string | undefined;
    let auth: string | undefined;
    proxy.on("connect", (req, socket) => {
      authority = req.url;
      auth = req.headers["proxy-authorization"];
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\ntunneled"));
    });
    const url = await listen(proxy);
    const agent = new HttpsProxyAgent(url.replace("http://", "http://fixture-user:fixture-password@"));
    expect(await request(agent)).toEqual({ status: 200, body: "tunneled" });
    expect(authority).toBe("destination.invalid:80");
    expect(auth).toBe(`Basic ${Buffer.from("fixture-user:fixture-password").toString("base64")}`);
  });

  it("does not bypass a proxy's authentication refusal", async () => {
    const proxy = createServer();
    proxy.on("connect", (_req, socket) => {
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Negotiate\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
    const result = await request(new HttpsProxyAgent(await listen(proxy)));
    expect(result.status).toBe(407);
    expect(result.body).toBe("");
  });
});
