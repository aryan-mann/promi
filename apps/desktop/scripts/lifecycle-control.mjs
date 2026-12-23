import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { prepareSchema, confirmSchema, cancelSchema, statusSchema, prepareResultSchema } from "./lifecycle-wire.mjs";

/** Private loopback bridge for the core's human-confirmed maintenance tool, not a browser route. */
export async function createLifecycleControl(supervisor, key) {
  let closing;
  const reply = (response, status, value) => {
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
  };
  const server = createServer((request, response) => {
    request.on("error", () => response.destroy());
    response.on("error", () => response.destroy());
    void (async () => {
      const supplied = request.headers["x-promi-lifecycle-key"];
      if (request.socket.remoteAddress !== "127.0.0.1" || typeof supplied !== "string" || Buffer.byteLength(supplied) !== Buffer.byteLength(key) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(key))) {
        reply(response, 403, { error: "forbidden" }); return;
      }
      if (request.method === "GET" && (request.url === "/status" || request.url === "/status?boundedDrain=1")) {
        const status = statusSchema.parse(supervisor.status());
        const available = request.url !== "/status" && supervisor.inspect().boundedDrainAvailable;
        reply(response, 200, { ...status, ...(available ? { boundedDrainAvailable: true } : {}) }); return;
      }
      if (request.method !== "POST" || !["/prepare", "/confirm", "/cancel"].includes(request.url) || request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") { reply(response, 404, { error: "not_found" }); return; }
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 8192) throw new Error("Request too large");
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const result = request.url === "/prepare"
        ? prepareResultSchema.parse(supervisor.prepare(prepareSchema.parse(input), { privateControl: true }))
        : statusSchema.parse(request.url === "/confirm"
          ? supervisor.confirm(confirmSchema.parse(input), { privateControl: true })
          : supervisor.cancel(cancelSchema.parse(input)));
      reply(response, 200, result);
    })().catch(() => reply(response, 409, { error: "lifecycle_request_rejected" }));
  });
  // Clients can disappear before a denial or body-validation response is written.
  server.on("connection", (socket) => socket.on("error", () => socket.destroy()));
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => { server.off("error", fail); done(); });
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close() { return closing ??= new Promise((done) => { server.close(done); server.closeAllConnections(); }); },
  };
}
