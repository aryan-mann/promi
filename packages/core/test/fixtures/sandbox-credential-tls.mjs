// Separate Node process: the upstream CA must be installed via NODE_EXTRA_CA_CERTS at startup.
// Import the built worker, never a surrogate callback or a private sandbox-runtime module.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup, setDefaultResultOrder } from "node:dns";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { createServer as httpServer, request } from "node:http";
import { createServer as httpsServer } from "node:https";
import { connect, checkServerIdentity } from "node:tls";
import { join } from "node:path";
import { SandboxManager, SandboxRuntimeConfigSchema } from "@anthropic-ai/sandbox-runtime";
import { withCredentialRoutes } from "../../dist/bash-worker.mjs";

const root = process.argv[2];
assert(root && root === process.env.HOME);
setDefaultResultOrder("ipv4first");
const secret = `synthetic-${randomUUID()}`;
const header = "x-promi-test-credential";
const servers = [];
const sockets = new Set();
let stage = "setup";

function track(socket) {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
  return socket;
}

async function destination(name) {
  const observations = [];
  let connections = 0;
  const handler = (req, res) => {
    observations.push({
      path: req.url,
      credential: req.headers[header] === secret,
      headerPresent: req.headers[header] !== undefined,
      secretAnywhere: req.rawHeaders.some((value) => value.includes(secret)),
    });
    res.writeHead(200, { "content-length": "2", connection: "close" });
    res.end("ok");
  };
  const server = name === "plain" ? httpServer(handler) : httpsServer({
    key: readFileSync(join(root, `${name}.key`)),
    cert: readFileSync(join(root, `${name}.pem`)),
  }, handler);
  servers.push(server);
  server.on("connection", (socket) => { connections++; track(socket); });
  server.on("tlsClientError", () => {}); // Expected bad upstream certificate handshakes.
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  return { port: address.port, observations, connections: () => connections };
}

// Ordinary HTTP proxy client. CONNECT + TLS uses only Node's public APIs.
// Timers destroy both sides; no retries or infinite keepalive pools.
async function throughProxy(port, host, target, { tls = true, hostHeader = `${host}:${port}` } = {}) {
  const proxyPort = SandboxManager.getProxyPort();
  assert(proxyPort);
  const token = SandboxManager.getProxyAuthToken();
  const auth = token ? { "Proxy-Authorization": `Basic ${Buffer.from(`tls-test:${token}`).toString("base64")}` } : {};
  if (!tls) {
    return new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port: proxyPort, method: "GET", path: target,
        headers: { ...auth, Host: hostHeader, Connection: "close" }, agent: false,
      }, (res) => {
        res.resume();
        res.once("end", () => { clearTimeout(timer); resolve(res.statusCode); });
        res.once("error", reject);
      });
      const timer = setTimeout(() => req.destroy(new Error("plaintext request timeout")), 4_000);
      req.once("error", (error) => { clearTimeout(timer); reject(error); });
      req.end();
    });
  }
  return new Promise((resolve, reject) => {
    let socket;
    let secure;
    let settled = false;
    const finish = (error, status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      secure?.destroy();
      socket?.destroy();
      req.destroy();
      if (error) reject(error);
      else resolve(status);
    };
    const req = request({
      host: "127.0.0.1", port: proxyPort, method: "CONNECT", path: `${host}:${port}`,
      headers: { ...auth, Host: `${host}:${port}` }, agent: false,
    });
    const timer = setTimeout(() => finish(new Error("TLS request timeout")), 4_000);
    req.once("error", (error) => finish(error));
    req.once("connect", (res, tunnel, head) => {
      socket = track(tunnel);
      if (res.statusCode !== 200 || head.length) return finish(new Error("CONNECT refused"));
      const ca = SandboxManager.getMitmCA();
      assert(ca);
      secure = track(connect({
        socket, ca: ca.certPem,
        ...(host === "localhost" ? { servername: host } : {}),
        checkServerIdentity: (_name, cert) => checkServerIdentity(host, cert),
        rejectUnauthorized: true,
      }));
      secure.once("error", (error) => finish(error));
      secure.once("secureConnect", () => {
        secure.write(`GET ${target} HTTP/1.1\r\nHost: ${hostHeader}\r\nConnection: close\r\n\r\n`);
      });
      let response = "";
      secure.on("data", (data) => {
        response += data.toString("latin1");
        if (response.length > 16_384) return finish(new Error("oversize response"));
        if (response.includes("\r\n\r\n")) {
          const match = /^HTTP\/1\.[01] (\d{3}) /.exec(response);
          if (!match) return finish(new Error("invalid response"));
          finish(undefined, Number(match[1]));
        }
      });
      secure.once("end", () => finish(new Error("response ended before headers")));
    });
    req.end();
  });
}

try {
  // Refuse unusual host-file configurations rather than dial any non-loopback address.
  const local = await promisify(lookup)("localhost", { all: true, family: 4 });
  assert(local.length && local.every(({ address }) => address === "127.0.0.1"));
  const valid = await destination("valid");
  const wrong = await destination("wrong");
  const untrusted = await destination("untrusted");
  const plain = await destination("plain");
  stage = "initialize public SandboxManager (requires installed sandbox dependencies)";
  await SandboxManager.initialize(SandboxRuntimeConfigSchema.parse(withCredentialRoutes({
    network: {
      allowedDomains: ["127.0.0.1", "localhost"], deniedDomains: [], strictAllowlist: true,
      tlsTerminate: { handshakeTimeoutMs: 3_000 },
    },
    filesystem: { denyRead: [], allowWrite: [root], denyWrite: [] },
  }, [{
    id: randomUUID(), enabled: true, sourceEnvs: ["SYNTHETIC_TEST_TOKEN"], exposeAs: [],
    host: "127.0.0.1", pathPrefix: "/scoped", injection: { kind: "header", name: header }, value: secret,
  }])), undefined, false);

  stage = "trusted TLS exact path and slash boundary";
  for (const path of ["/scoped", "/scoped/child?ok=1"]) {
    assert.equal(await throughProxy(valid.port, "127.0.0.1", path), 200);
    assert.equal(valid.observations.at(-1)?.credential, true);
  }
  for (const path of ["/other", "/scoped-sibling"]) {
    assert.equal(await throughProxy(valid.port, "127.0.0.1", path), 200);
    assert.equal(valid.observations.at(-1)?.headerPresent, false);
    assert.equal(valid.observations.at(-1)?.secretAnywhere, false);
  }

  stage = "trusted TLS nonmatching CONNECT host despite spoofed Host";
  assert.equal(await throughProxy(valid.port, "localhost", "/scoped", {
    hostHeader: `127.0.0.1:${valid.port}`,
  }), 200);
  assert.equal(valid.observations.at(-1)?.headerPresent, false);
  assert.equal(valid.observations.at(-1)?.secretAnywhere, false);

  stage = "wrong identity and untrusted issuer fail before HTTP delivery";
  for (const endpoint of [wrong, untrusted]) {
    const status = await throughProxy(endpoint.port, "127.0.0.1", "/scoped");
    assert.equal(status, 502);
    assert(endpoint.connections() > 0, "must actually attempt the upstream TLS connection");
    assert.equal(endpoint.observations.length, 0, "no HTTP request may reach the invalid TLS peer");
  }

  stage = "plaintext HTTPS-looking absolute URI cannot acquire a credential";
  const before = valid.observations.length;
  assert.equal(await throughProxy(valid.port, "127.0.0.1", `https://127.0.0.1:${valid.port}/scoped`, { tls: false }), 200);
  assert.equal(valid.observations.length, before + 1);
  assert.equal(valid.observations.at(-1)?.headerPresent, false);
  assert.equal(valid.observations.at(-1)?.secretAnywhere, false);

  stage = "plaintext Host spoof cannot acquire a credential";
  assert.equal(await throughProxy(plain.port, "localhost", `http://localhost:${plain.port}/scoped`, {
    tls: false, hostHeader: `127.0.0.1:${plain.port}`,
  }), 200);
  assert.equal(plain.observations.length, 1);
  assert.equal(plain.observations[0].headerPresent, false);
  assert.equal(plain.observations[0].secretAnywhere, false);
  assert.equal(wrong.observations.length + untrusted.observations.length, 0);
  stage = "complete";
} catch {
  // Do not serialize assertion actual/expected values, raw headers, or SDK error details.
  process.stdout.write(`credential TLS regression failed at: ${stage}\n`);
  process.exitCode = 1;
} finally {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await SandboxManager.reset();
}
if (stage === "complete") process.stdout.write("credential TLS regression passed\n");
