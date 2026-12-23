// Controlled real local MCP fixture. Tests only; no application authority substitutes.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
const control = process.argv[2], version = process.argv[3] ?? 'one';
const port = Number(process.env.PROMI_MCP_PORT), callersFile = process.env.PROMI_CALLERS_FILE;
if (!control || !port || !callersFile) throw new Error('Missing controlled fixture paths');
const ledger = value => fs.appendFileSync(path.join(control, 'events.jsonl'), `${JSON.stringify({ ...value, version })}\n`);
ledger({ event: 'start' });
const callers = () => JSON.parse(fs.readFileSync(callersFile, 'utf8'));
const sessions = new Map();
const uri = 'promi://temporary-tool/config', meta = 'com.promi/temporary-tool-config';
function makeServer(caller) {
  const server = new McpServer({ name: 'temporary-physical-guards', version: '1.0.0' });
  server.registerResource('config', uri, { mimeType: 'application/json' }, async (_uri, extra) => {
    const config = z.object({ root: z.string() }).strict().parse(extra._meta?.[meta]);
    ledger({ event: 'config', caller });
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(config) }] };
  });
  server.registerTool('whoami', { inputSchema: {} }, async (_args, extra) => {
    ledger({ event: 'dispatch', caller });
    const value = { caller, version, config: extra._meta?.[meta] ?? {} };
    return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
  });
  return server;
}
async function body(request) {
  const chunks = []; for await (const part of request) chunks.push(part);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
}
const listener = http.createServer(async (request, response) => {
  try {
    const token = String(request.headers['x-promi-token'] ?? ''), who = callers()[token];
    if (!who) { response.writeHead(401).end(); return; }
    const input = request.method === 'POST' ? await body(request) : undefined;
    const id = request.headers['mcp-session-id'];
    let session = typeof id === 'string' ? sessions.get(id) : undefined;
    if (session && session.token !== token) { response.writeHead(403).end(); return; }
    if (!session) {
      if (!isInitializeRequest(input)) { response.writeHead(400).end(); return; }
      const block = path.join(control, `block-${who.caller_id}`);
      if (fs.existsSync(block)) {
        fs.writeFileSync(path.join(control, `waiting-${who.caller_id}`), 'waiting');
        while (fs.existsSync(block) && !response.destroyed) await new Promise(resolve => setTimeout(resolve, 10));
        if (response.destroyed) return;
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: next => sessions.set(next, session) });
      const server = makeServer(who.caller_id);
      session = { token, transport, server };
      transport.onclose = () => { if (transport.sessionId) sessions.delete(transport.sessionId); };
      await server.connect(transport);
    }
    await session.transport.handleRequest(request, response, input);
  } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
listener.listen(port, '127.0.0.1');
process.on('SIGTERM', () => {
  listener.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 100).unref();
});
