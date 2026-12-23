#!/usr/bin/env node
/** HUMAN HOST INVOCATION ONLY. No build/install/app startup or existing-process control.
 * Argument is a mode-0600 host configuration file, never a password/token/URL query.
 * This standalone command intentionally does not use the ordinary browser launcher. */
import { constants, openSync, closeSync, fstatSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { openHumanPrivateStage, humanPrivatePaths } from "../../../packages/core/dist/human-private-stage.mjs";

let stage;
let server;
try {
  if (process.argv.length !== 3) throw new Error();
  const path = process.argv[2];
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let config;
  try {
    const stat = fstatSync(fd);
    if (!process.getuid || !stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size > 8192) throw new Error();
    config = JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
  if (!config || Array.isArray(config) || Object.keys(config).sort().join() !== "home,port,protectedRoots,recover,root"
    || typeof config.root !== "string" || typeof config.home !== "string"
    || !Array.isArray(config.protectedRoots) || config.protectedRoots.length < 2 || config.protectedRoots.some(x => typeof x !== "string")
    || typeof config.recover !== "boolean" || !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error();
  const origin = `http://127.0.0.1:${config.port}`;
  stage = openHumanPrivateStage({ paths: humanPrivatePaths(config.root, config.home), requestedRoot: config.root,
    protectedRoots: config.protectedRoots, origin, recover: config.recover });
  server = createServer((request, response) => {
    void stage.handle(request, response).catch(() => {
      // No raw exceptions/request URLs/body/header values in host logs or response.
      if (!response.headersSent) response.writeHead(503, { "Cache-Control": "no-store", "Content-Type": "application/json" });
      response.end();
      void stage.close().catch(() => undefined);
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 32;
  server.on("upgrade", (_request, socket) => socket.destroy());
  server.on("error", () => { process.stderr.write("Private stage could not listen; no app was started.\n"); void stage.close().catch(() => undefined); process.exitCode = 1; });
  void stage.whenClosed.then(() => { server.close(); server.closeIdleConnections(); });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    void stage.close().catch(() => { process.exitCode = 1; });
  });
  server.listen(config.port, "127.0.0.1", () => {
    // Non-secret host-local link. Never route through a model/tool/chat or open a browser automatically.
    process.stderr.write(`Human host only: ${origin}/__humanprivate/\n`);
  });
} catch {
  try { await stage?.close(); } catch {}
  server?.close();
  process.stderr.write("Private stage refused. A stopped disjoint copied profile and authorized private login verifier are required. Complete human host setup; no secret channel or automatic login is available.\n");
  process.exitCode = 1;
}
