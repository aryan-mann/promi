import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { guardComputerRequests } from "../../scripts/computer-wire.mjs";

it("refuses unsafe public computer requests before proxy origin rewriting", async () => {
  let origin = "";
  const server = createServer((request, response) => {
    if (guardComputerRequests(request, response, origin)) return;
    response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  origin = `http://127.0.0.1:${address.port}`;
  const path = "/app/sessions/chat/computers/open?computerProtocol=1";
  try {
    expect((await fetch(`${origin}/app/plugins/computer-providers`)).status).toBe(200);
    expect((await fetch(`${origin}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
    expect((await fetch(`${origin}${path}`, { method: "POST", headers: { Origin: "https://other.example", "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
    expect((await fetch(`${origin}${path}`, { method: "POST", headers: { Origin: origin, "Content-Type": "text/plain" }, body: "{}" })).status).toBe(403);
    expect((await fetch(`${origin}${path}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}" })).status).toBe(200);
    expect((await fetch(`${origin}${path}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" }, body: "{}" })).status).toBe(403);
  } finally { server.closeAllConnections(); await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done())); }
});
