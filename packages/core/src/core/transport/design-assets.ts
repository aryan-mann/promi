import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { z } from "zod";

// These are reviewed build outputs, never paths supplied by a chat or a document.
const script = "text/javascript; charset=utf-8";
const assets = new Map([
  ["editor.mjs", script], ["editor.css", "text/css; charset=utf-8"], ["parent.mjs", script],
  ["runner.html", "text/html; charset=utf-8"], ["runner.mjs", script], ["runtime.mjs", script], ["compiler.js", script],
]);
export const designBuildFiles = [...assets.keys(), "headers.json", "LICENSES.txt"];

// Fail closed if the generated policy is missing or changed. The inline script hash
// belongs to the opaque inner document and changes with the reviewed runtime.
const runnerHeaders = z.object({
  "Content-Security-Policy": z.string().regex(/^default-src 'none'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; style-src-elem 'self' 'unsafe-inline'; script-src 'self' 'sha256-[A-Za-z0-9+/]{43}='; worker-src 'self' blob:; frame-src 'self'; frame-ancestors 'self'$/),
  "X-Frame-Options": z.literal("SAMEORIGIN"),
  "Cache-Control": z.literal("no-store"),
  "X-Content-Type-Options": z.literal("nosniff"),
  "Referrer-Policy": z.literal("no-referrer"),
}).strict();

export async function serveDesignAsset(name: string, response: ServerResponse, root: URL): Promise<void> {
  const type = assets.get(name);
  const defaults = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (!type) { response.writeHead(404, defaults).end(); return; }
  try {
    const headers = name === "runner.html"
      ? runnerHeaders.parse(JSON.parse(await readFile(new URL("headers.json", root), "utf8")))
      : defaults;
    const bytes = await readFile(new URL(name, root));
    response.writeHead(200, { ...headers, "Content-Type": type, "Content-Length": bytes.length }).end(bytes);
  } catch {
    response.writeHead(503, defaults).end();
  }
}
