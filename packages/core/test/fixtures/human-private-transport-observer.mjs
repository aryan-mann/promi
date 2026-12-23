/** ALL UNRUN. Test instrumentation only; no authority, crypto or worker replacement.
 * Expiry delivery is accelerated ONLY on an explicit parent IPC message. This is
 * not evidence of the production fifteen-minute wall-clock interval. */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { installDefaultAudit } from './human-private-default-audit.mjs';
const append = fs.appendFileSync.bind(fs);
const log = process.env.PROMI_TEST_TRANSPORT_LOG;
installDefaultAudit(process.env.PROMI_TEST_DEFAULT_ROOT, (operation, rootOnly) =>
  append(log, JSON.stringify({ event: 'default-io', operation, rootOnly }) + '\n'));
const original = globalThis.setTimeout;
let expiry;
globalThis.setTimeout = function(callback, delay, ...args) {
  const timer = original(callback, delay, ...args);
  if (delay === 900000) {
    if (expiry) throw new Error('ambiguous expiry instrumentation');
    expiry = { timer, callback, args };
    append(log, '{"event":"expiry-armed"}\n');
  }
  return timer;
};
// Observe actual request dispatch/body consumption; never substitute handle/body.
const { default: http } = await import('node:http');
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function(event, ...args) {
  if (event === 'request') {
    const request = args[0];
    const iterate = request[Symbol.asyncIterator];
    request[Symbol.asyncIterator] = async function*() {
      let first = true;
      for await (const chunk of Reflect.apply(iterate, this, [])) {
        if (first) {
          first = false;
          append(log, JSON.stringify({ event: 'body-data', path: request.url }) + '\n');
        }
        yield chunk;
      }
    };
  }
  return Reflect.apply(emit, this, [event, ...args]);
};
syncBuiltinESMExports();
process.on('message', message => {
  if (message !== 'deliver-expiry' || !expiry) return;
  const saved = expiry; expiry = undefined;
  clearTimeout(saved.timer);
  append(log, '{"event":"expiry-delivered"}\n');
  original(saved.callback, 1, ...saved.args).unref();
});
// IPC must not itself keep the launcher alive.
process.channel?.unref();
